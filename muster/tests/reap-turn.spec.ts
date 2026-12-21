import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPhase, runPaths, writePhase, type RunPaths } from "../src/layout";
import { missingReapSymbol } from "../src/reap";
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
// Every process a test started or learnt of: it ends them in a finally, whether or not muster ended them, so a
// test that fails, or runs on code that reaps nothing, leaves nothing running.
const started = new Set<number>();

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
  endAll();
  rmSync(home, { recursive: true, force: true });
});

// Kills every process the test started or whose pid a file names: the children, the fake agent, the shell that
// waits on the setsid child, the client and the reaper.
function endAll(): void {
  for (const pid of [...pidFiles(PID_FILES), ...reaperPid()]) started.add(pid);
  for (const pid of started) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  started.clear();
}

function reaperPid(): number[] {
  const reaper = existsSync(home) ? readPhase(runPaths("a1", env()))?.reaper : undefined;
  return typeof reaper === "number" ? [reaper] : [];
}

// Runs a test's body and ends what it started even when it fails or outlives the test's timeout.
function owning(body: () => Promise<void>): () => Promise<void> {
  return async () => {
    try {
      await body();
    } finally {
      endAll();
    }
  };
}

// Above every wait inside a test, so a test fails on its own check rather than by timing out mid-body.
const TEST_MS = 30000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await sleep(10);
  return check();
}

const KINDS = ["background", "nohup", "setsid"] as const;
const PID_FILES = [...KINDS, "agent", "wait"];

// The kinds whose process is still alive once it had time to end.
async function survivors(): Promise<string[]> {
  const pidOf = (k: string) => Number(readFileSync(join(pids, `${k}.pid`), "utf8").trim());
  await waitFor(() => KINDS.every((k) => !pidAlive(pidOf(k))));
  return KINDS.filter((k) => pidAlive(pidOf(k)));
}

function pidFiles(names: readonly string[] = KINDS): number[] {
  if (!existsSync(home)) return [];
  return names.map((k) => join(pids, `${k}.pid`))
    .filter((f) => existsSync(f))
    .map((f) => Number(readFileSync(f, "utf8").trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

// The three ways a worker's shell leaves a process behind: a plain background job, one that ignores the hangup,
// and one that leaves the process group and session (fork, then setsid), as a daemonizing dev server does.
// Each command waits for its pid file, so the prompt is answered only once all three run; the wait gives up after
// 10 s. The first command names the fake agent (its shell's parent), so the test can end it too.
function children(): string[] {
  const file = (name: string) => join(pids, `${name}.pid`);
  const wait = (f: string) => `i=0; while [ ! -s ${f} ] && [ $i -lt 500 ]; do sleep 0.02; i=$((i+1)); done`;
  return [
    `echo $PPID > ${file("agent")}`,
    `sleep 600 & echo $! > ${file("background")}`,
    `nohup sleep 600 >/dev/null 2>&1 & echo $! > ${file("nohup")}`,
    `echo $$ > ${file("wait")}; perl -MPOSIX -e 'exit if fork; setsid() or die; open(F, ">", $ARGV[0]) or die; print F $$; close F; sleep 600' ${file("setsid")} & ${wait(file("setsid"))}`,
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
  started.add(proc.pid);
  return proc.pid;
}

async function allGone(list: number[]): Promise<boolean> {
  return waitFor(() => list.every((pid) => !pidAlive(pid)));
}

describe("ReapTurn", () => {
  test("R1: a turn that ends normally leaves none of its background, nohup or setsid children alive", owning(async () => {
    const layout = runPaths("a1", env());
    await runWorker(request(), layout, { env: agentEnv(scenario({ spawn: children() })), exit: () => {} });
    const left = pidFiles();
    expect(left.length).toBe(3);
    expect(await allGone(left)).toBe(true);
    expect(readStatus(layout.runDir).state).toBe("done");
    expect(readPhase(layout)).toMatchObject({ reaped: true });
    expect(readPhase(layout)?.orphans).toBeUndefined();
  }), TEST_MS);

  test("R2: a stopped turn leaves none of its background, nohup or setsid children alive", owning(async () => {
    const layout = runPaths("a1", env());
    const run = runWorker(request(), layout, { env: agentEnv(scenario({ spawn: children(), promptDelayMs: 10000 })), exit: () => {} });
    expect(await waitFor(() => pidFiles().length === 3, 5000)).toBe(true);
    writeFileSync(layout.stop, "");
    await run;
    expect(readPhase(layout)?.reason).toBe("stopped");
    expect(await survivors()).toEqual([]);
  }), TEST_MS);

  test("R3: the agent exiting mid-turn still ends the children it started", owning(async () => {
    const layout = runPaths("a1", env());
    // The last command's shell is the agent's child: it kills the agent once the three children run.
    const sc = scenario({ spawn: [...children(), "kill -9 $PPID"], promptDelayMs: 10000 });
    await runWorker(request(), layout, { env: agentEnv(sc), exit: () => {} });
    expect(readPhase(layout)?.reason).toBe("agent-exited");
    expect(pidFiles().length).toBe(3);
    expect(await survivors()).toEqual([]);
  }), TEST_MS);

  test("R6: an agent crash while a child ignores SIGTERM is still agent-exited, not prompt-error", owning(async () => {
    const layout = runPaths("a1", env());
    // The reaper's exit waits out a kill grace for the child that ignores SIGTERM, longer than one grace.
    const stubborn = `perl -e '$SIG{TERM}="IGNORE"; sleep 600' & echo $! > ${join(pids, "background.pid")}`;
    const sc = scenario({ spawn: [stubborn, "kill -9 $PPID"], promptDelayMs: 10000 });
    await runWorker(request(), layout, { env: agentEnv(sc), exit: () => {} });
    expect(readPhase(layout)?.reason).toBe("agent-exited");
    expect(await waitFor(() => pidFiles(["background"]).length === 1)).toBe(true);
    expect(await waitFor(() => !pidAlive(pidFiles(["background"])[0]))).toBe(true);
  }), TEST_MS);

  test("R5: a macOS without the reaper's private symbols still runs the turn, unreaped, and says so", owning(async () => {
    const layout = runPaths("a1", env());
    const reapSupport = () => missingReapSymbol(["responsibility_no_such_symbol"]);
    await runWorker(request(), layout, { env: agentEnv(scenario({ spawn: children() })), exit: () => {}, reapSupport });
    expect(readStatus(layout.runDir).state).toBe("done");
    const phase = readPhase(layout);
    expect(phase).toMatchObject({ reason: "turn-ended", reaped: false });
    expect(phase?.reaper).toBeUndefined();
    expect(String(phase?.reapError)).toContain("responsibility_no_such_symbol is missing from libSystem");
    expect(readStatus(layout.runDir).orphans).toBe("unknown");
  }), TEST_MS);

  test("R4: a process of another run and an unrelated one survive the turn's end", owning(async () => {
    const other = startSleep({ MUSTER_TURN: "other-run.0000" });
    const plain = startSleep();
    const layout = runPaths("a1", env());
    await runWorker(request(), layout, { env: agentEnv(scenario({ spawn: children() })), exit: () => {} });
    expect(await survivors()).toEqual([]);
    expect(pidAlive(other)).toBe(true);
    expect(pidAlive(plain)).toBe(true);
  }), TEST_MS);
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
    started.add(client.pid);
    expect(await waitFor(() => pidFiles().length === 3, 10000)).toBe(true);
    client.kill("SIGKILL");
    await client.exited;
    return layout;
  }

  test("C1: a client killed mid-turn leaves none of the turn's children alive, and status records the reap", owning(async () => {
    const bystander = startSleep();
    const layout = await crashMidTurn();
    expect(await waitFor(() => existsSync(layout.reap), 10000)).toBe(true);
    expect(await survivors()).toEqual([]);
    expect(pidAlive(bystander)).toBe(true);
    expect(statusVerb("a1", env()).stdout).not.toContain("orphans=");
    expect(readPhase(layout)).toMatchObject({ reaped: true });
    expect(readStatus(layout.runDir).state).toBe("dead");
  }), TEST_MS);

  test("C2: a client killed with its reaper shows orphans=unknown, and clean says why", owning(async () => {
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
  }), TEST_MS);
});
