import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPhase, runPaths, writePhase, type RunPaths } from "../src/layout";
import { runWorker, type DispatchRequest } from "../src/session";
import { pidAlive, readStatus } from "../src/status";
import { cleanVerb } from "../src/verbs/clean";
import { statusVerb } from "../src/verbs/status";
import { git } from "./support/repo";

const FAKE = join(import.meta.dir, "support", "fake-agent.ts");
const SCRIPT = join(import.meta.dir, "support", "scenarios", "permission-turn.ts");
const OFFERED = ["claude-haiku-5-5"];

let home: string;
let repo: string;
let pids: string;
// Every process a test starts or reads from a pid file, killed after it whether or not muster ended it.
const started: number[] = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "muster-reap-turn-"));
  repo = join(home, "repo");
  pids = join(home, "pids");
  mkdirSync(repo);
  mkdirSync(pids);
  git(repo, ["init", "-q"]);
  git(repo, ["config", "core.hooksPath", "/dev/null"]);
  git(repo, ["config", "commit.gpgsign", "false"]);
  git(repo, ["commit", "-q", "--allow-empty", "-m", "first"]);
});

afterEach(() => {
  for (const pid of [...started.splice(0), ...pidFiles()]) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  rmSync(home, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await sleep(10);
  return check();
}

const KINDS = ["background", "nohup", "setsid"] as const;

// The kinds whose process is still alive once it had time to end.
async function survivors(): Promise<string[]> {
  const pidOf = (k: string) => Number(readFileSync(join(pids, `${k}.pid`), "utf8").trim());
  await waitFor(() => KINDS.every((k) => !pidAlive(pidOf(k))));
  return KINDS.filter((k) => pidAlive(pidOf(k)));
}

function pidFiles(): number[] {
  return KINDS.map((k) => join(pids, `${k}.pid`))
    .filter((f) => existsSync(f))
    .map((f) => Number(readFileSync(f, "utf8").trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

// The three ways a worker's shell leaves a process behind: a plain background job, one that ignores the hangup,
// and one that leaves the process group and session (fork, then setsid), as a daemonizing dev server does.
// Each command waits for its pid file, so the prompt is answered only once all three run.
function children(): string[] {
  const wait = (f: string) => `while [ ! -s ${f} ]; do sleep 0.02; done`;
  const bg = join(pids, "background.pid");
  const nohup = join(pids, "nohup.pid");
  const setsid = join(pids, "setsid.pid");
  return [
    `sleep 600 & echo $! > ${bg}`,
    `nohup sleep 600 >/dev/null 2>&1 & echo $! > ${nohup}`,
    `perl -MPOSIX -e 'exit if fork; setsid() or die; open(F, ">", $ARGV[0]) or die; print F $$; close F; sleep 600' ${setsid} & ${wait(setsid)}`,
  ];
}

function scenario(extra: object = {}) {
  return {
    results: {
      initialize: { agentInfo: { name: "claude-agent-acp", version: "0.93.0" } },
      "session/new": {
        sessionId: "sess-1",
        configOptions: [
          { id: "model", category: "model", currentValue: OFFERED[0], options: OFFERED.map((value) => ({ value, name: value })) },
          { id: "mode", category: "mode", currentValue: "auto", options: [{ value: "default" }, { value: "auto" }] },
        ],
      },
    },
    replies: ["DONE\nok"],
    ...extra,
  };
}

function agentEnv(sc: object): Record<string, string> {
  const cmd = ["env", `FAKE_AGENT_SCENARIO=${JSON.stringify(sc)}`, `FAKE_AGENT_SCRIPT=${SCRIPT}`, process.execPath, FAKE];
  return { HOME: home, MUSTER_HOME: home, MUSTER_AGENT_CMD: JSON.stringify(cmd), MUSTER_POLL_MS: "20", MUSTER_KILL_GRACE_MS: "300" };
}

const env = () => ({ MUSTER_HOME: home, HOME: home });

function request(): DispatchRequest {
  return { ticket: "Start a dev server", model: OFFERED[0], repoRoot: repo, baseRef: "HEAD", fenced: false };
}

function startSleep(extraEnv: Record<string, string> = {}): number {
  const proc = Bun.spawn(["sleep", "600"], { env: { ...process.env, ...extraEnv }, stdio: ["ignore", "ignore", "ignore"] });
  started.push(proc.pid);
  return proc.pid;
}

async function allGone(list: number[]): Promise<boolean> {
  return waitFor(() => list.every((pid) => !pidAlive(pid)));
}

describe("ReapTurn", () => {
  test("R1: a turn that ends normally leaves none of its background, nohup or setsid children alive", async () => {
    const layout = runPaths("a1", env());
    await runWorker(request(), layout, { env: agentEnv(scenario({ spawn: children() })), exit: () => {} });
    const left = pidFiles();
    expect(left.length).toBe(3);
    expect(await allGone(left)).toBe(true);
    expect(readStatus(layout.runDir).state).toBe("done");
    expect(readPhase(layout)).toMatchObject({ reaped: true });
    expect(readPhase(layout)?.orphans).toBeUndefined();
  });

  test("R2: a stopped turn leaves none of its background, nohup or setsid children alive", async () => {
    const layout = runPaths("a1", env());
    const run = runWorker(request(), layout, { env: agentEnv(scenario({ spawn: children(), promptDelayMs: 10000 })), exit: () => {} });
    expect(await waitFor(() => pidFiles().length === 3, 5000)).toBe(true);
    writeFileSync(layout.stop, "");
    await run;
    expect(readPhase(layout)?.reason).toBe("stopped");
    expect(await survivors()).toEqual([]);
  });

  test("R3: the agent exiting mid-turn still ends the children it started", async () => {
    const layout = runPaths("a1", env());
    // The last command's shell is the agent's child: it kills the agent once the three children run.
    const sc = scenario({ spawn: [...children(), "kill -9 $PPID"], promptDelayMs: 10000 });
    await runWorker(request(), layout, { env: agentEnv(sc), exit: () => {} });
    expect(readPhase(layout)?.reason).toBe("agent-exited");
    expect(pidFiles().length).toBe(3);
    expect(await survivors()).toEqual([]);
  });

  test("R4: a process of another run and an unrelated one survive the turn's end", async () => {
    const other = startSleep({ MUSTER_TURN: "other-run.0000" });
    const plain = startSleep();
    const layout = runPaths("a1", env());
    await runWorker(request(), layout, { env: agentEnv(scenario({ spawn: children() })), exit: () => {} });
    expect(await survivors()).toEqual([]);
    expect(pidAlive(other)).toBe(true);
    expect(pidAlive(plain)).toBe(true);
  });
});

// A client that died mid-turn (muster crashed or was killed) leaves its reaper, which ends the turn on its own;
// the next verb on the run records what it found.
describe("ReapAfterCrash", () => {
  const DRIVER = join(import.meta.dir, "support", "run-worker.ts");

  async function crashMidTurn(): Promise<RunPaths> {
    const layout = runPaths("a1", env());
    const sc = scenario({ spawn: children(), promptDelayMs: 30000 });
    const client = Bun.spawn([process.execPath, DRIVER, JSON.stringify({ request: request(), name: "a1", env: agentEnv(sc) })], {
      stdio: ["ignore", "ignore", "ignore"],
    });
    started.push(client.pid);
    expect(await waitFor(() => pidFiles().length === 3, 10000)).toBe(true);
    client.kill("SIGKILL");
    await client.exited;
    return layout;
  }

  test("C1: a client killed mid-turn leaves none of the turn's children alive, and status records the reap", async () => {
    const bystander = startSleep();
    const layout = await crashMidTurn();
    expect(await waitFor(() => existsSync(layout.reap), 10000)).toBe(true);
    expect(await survivors()).toEqual([]);
    expect(pidAlive(bystander)).toBe(true);
    expect(statusVerb("a1", env()).stdout).not.toContain("orphans=");
    expect(readPhase(layout)).toMatchObject({ reaped: true });
    expect(readStatus(layout.runDir).state).toBe("dead");
  });

  test("C2: a client killed with its reaper shows orphans=unknown, and clean says why", async () => {
    const layout = await crashMidTurn();
    const reaper = Number(readPhase(layout)?.reaper);
    process.kill(reaper, "SIGKILL");
    expect(await waitFor(() => !pidAlive(reaper))).toBe(true);
    expect(statusVerb("a1", env()).stdout).toContain("orphans=unknown");
    expect(readPhase(layout)?.reapError).toContain(`lsof +D ${layout.worktree}`);
    // The client died before its fetch-back; the clone's head is the base, which the branch then holds.
    git(repo, ["branch", "muster/a1"]);
    const cleaned = cleanVerb("a1", env());
    expect(cleaned.exitCode).toBe(0);
    expect(cleaned.stdout).toContain("the last turn's processes were not reaped");
  });
});
