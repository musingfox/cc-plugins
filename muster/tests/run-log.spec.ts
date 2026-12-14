import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { readPhase, runPaths, type RunPaths } from "../src/layout";
import { runWorker, type DispatchRequest } from "../src/session";
import { readStatus } from "../src/status";
import { projectOf } from "../src/run-log";
import { cleanVerb } from "../src/verbs/clean";
import { followupVerb } from "../src/verbs/followup";
import { commitFile, git } from "./support/repo";

const FAKE = join(import.meta.dir, "support", "fake-agent.ts");
const SCRIPT = join(import.meta.dir, "support", "scenarios", "permission-turn.ts");
const OFFERED = ["claude-haiku-5-5", "claude-sonnet-5-5"];

// Repositories and run directories live under the temp directory: runWorker, unlike `muster run`, does not refuse it.
let home: string;
let repo: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "muster-run-log-"));
  home = realpathSync(home);
  repo = join(home, "repo");
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "core.hooksPath", "/dev/null"]);
  git(repo, ["config", "commit.gpgsign", "false"]);
  git(repo, ["commit", "-q", "--allow-empty", "-m", "first"]);
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await sleep(10);
  return check();
}

function scenario(extra: object = {}) {
  return {
    results: {
      initialize: { agentInfo: { name: "claude-agent-acp", version: "0.93.0" } },
      "session/new": {
        sessionId: "sess-1",
        configOptions: [
          { id: "model", category: "model", currentValue: OFFERED[0], options: OFFERED.map((value) => ({ value, name: value })) },
          { id: "effort", category: "thought_level", currentValue: "low", options: [{ value: "low", name: "low" }, { value: "high", name: "high" }] },
          { id: "mode", category: "mode", currentValue: "auto", options: [{ value: "default" }, { value: "auto" }] },
        ],
      },
    },
    ...extra,
  };
}

function agentEnv(sc: object, extra: Record<string, string> = {}): Record<string, string> {
  const cmd = JSON.stringify(["env", `FAKE_AGENT_SCENARIO=${JSON.stringify(sc)}`, `FAKE_AGENT_SCRIPT=${SCRIPT}`, process.execPath, FAKE]);
  return { HOME: home, MUSTER_HOME: home, MUSTER_AGENT_CMD: cmd, MUSTER_POLL_MS: "20", MUSTER_KILL_GRACE_MS: "200", ...extra };
}

const env = () => ({ MUSTER_HOME: home, HOME: home });
const logPath = () => join(home, "log.jsonl");

type Line = Record<string, any>;

function readLog(): Line[] {
  if (!existsSync(logPath())) return [];
  return readFileSync(logPath(), "utf8")
    .split("\n")
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l));
}

const events = (...names: string[]) => readLog().filter((l) => names.includes(l.event));

function request(ticket = "Write the hello file\nsecond line  "): DispatchRequest {
  return { ticket, model: "claude-haiku-5-5", effort: "high", issue: "https://example.test/issues/7", repoRoot: repo, baseRef: "HEAD", fenced: true };
}

const BASE_KEYS = ["t", "event", "run", "started", "session", "coordinatorSession", "project"];

// Runs fn with process.stderr.write captured.
async function captureStderr<T>(fn: () => Promise<T> | T): Promise<{ value: T; stderr: string }> {
  const real = process.stderr.write.bind(process.stderr);
  let stderr = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += chunk.toString();
    return true;
  }) as typeof process.stderr.write;
  try {
    const value = await fn();
    return { value, stderr };
  } finally {
    process.stderr.write = real;
  }
}

async function firstTurn(name = "a1", sc: object = scenario({ replies: ["DONE\nfirst"] }), req = request()): Promise<RunPaths> {
  const layout = runPaths(name, env());
  await runWorker(req, layout, { env: { ...agentEnv(sc), CLAUDE_CODE_SESSION_ID: "coord-9" }, exit: () => {} });
  expect(readPhase(layout)?.phase).toBe("exited");
  return layout;
}

describe("RunLog", () => {
  test("L1: a run, a follow-up and a clean leave their lines after the run directory is gone", async () => {
    const layout = await firstTurn("a1", scenario({ replies: ["DONE\nfirst"], updates: [{ sessionUpdate: "tool_call", toolCallId: "t1" }, { sessionUpdate: "usage_update", cost: { amount: 0.5, currency: "USD" } }], modelUsage: [{ model: "claude-haiku-5-5" }] }));
    commitFile(layout.worktree, "work.txt", "x\n", "feat: work");
    const exits: number[] = [];
    await followupVerb("a1", "do the second part\n", env(), { env: agentEnv(scenario({ replies: ["DONE\nsecond"] })), exit: (c) => exits.push(c) });
    expect(exits).toEqual([0]);
    const meta = JSON.parse(readFileSync(layout.meta, "utf8"));
    const head = git(repo, ["rev-parse", "refs/heads/muster/a1"]);
    git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", "muster/a1"]);
    const cleaned = cleanVerb("a1", env());
    expect(cleaned.exitCode).toBe(0);
    expect(existsSync(layout.runDir)).toBe(false);

    const lines = readLog();
    expect(lines.map((l) => l.event)).toEqual(["turn-start", "turn-end", "turn-start", "turn-end", "clean"]);
    for (const l of lines) {
      for (const key of BASE_KEYS) expect(l).toHaveProperty(key);
      expect(Number.isNaN(Date.parse(l.t))).toBe(false);
      expect(l.run).toBe("a1");
    }

    const [start1, end1, start2, end2, clean] = lines;
    expect(start1).toMatchObject({
      kind: "run",
      text: "Write the hello file\nsecond line  ",
      repo: meta.repoRoot,
      base: meta.baseSha,
      model: "claude-haiku-5-5",
      effort: "high",
      issue: "https://example.test/issues/7",
      fenced: true,
      agent: "claude",
      started: meta.started,
      coordinatorSession: "coord-9",
      session: null,
    });
    expect(end1).toMatchObject({
      state: "done",
      reason: "turn-ended",
      detail: null,
      report: "DONE\nfirst",
      cost: 0.5,
      tools: 1,
      models: ["claude-haiku-5-5"],
      head: expect.any(String),
      session: "sess-1",
      started: meta.started,
    });
    expect(end1.durationMs).toBeGreaterThanOrEqual(0);
    expect(start2).toMatchObject({ kind: "followup", text: "do the second part\n", session: "sess-1", base: meta.baseSha, started: meta.started });
    expect(end2).toMatchObject({ state: "done", report: "DONE\nsecond", head, session: "sess-1" });
    expect(end2.durationMs).toBeLessThan(Date.parse(end2.t) - Date.parse(start2.t) + 1000);
    expect(Date.parse(start2.t)).toBeGreaterThanOrEqual(Date.parse(end1.t));
    expect(clean).toMatchObject({
      state: "done",
      repo: meta.repoRoot,
      base: meta.baseSha,
      head,
      landed: true,
      started: meta.started,
      session: "sess-1",
      coordinatorSession: "coord-9",
    });
  });

  test("L2: a turn the terminator ends writes turn-end with its reason after the BLOCKED report", async () => {
    const layout = runPaths("a1", env());
    const exits: number[] = [];
    const sc = scenario({ replies: ["DONE\npartial"], promptDelayMs: 600 });
    void runWorker(request(), layout, { env: agentEnv(sc, { MUSTER_KILL_GRACE_MS: "1500" }), exit: (c) => exits.push(c) });
    expect(await waitFor(() => existsSync(layout.events) && readFileSync(layout.events, "utf8").includes("agent_message_chunk"))).toBe(true);
    writeFileSync(layout.stop, "");
    expect(await waitFor(() => exits.length > 0, 5000)).toBe(true);
    const lines = readLog();
    expect(lines.map((l) => l.event)).toEqual(["turn-start", "turn-end"]);
    expect(lines[1]).toMatchObject({ state: "blocked", reason: "stopped", detail: null, report: "BLOCKED\nreason: stopped\n", session: "sess-1" });
    expect(lines[1].durationMs).toBeGreaterThan(0);
  });

  test("L3: a handshake that fails ends the turn with its reason and detail, session null", async () => {
    const layout = runPaths("a1", env());
    const sc = scenario({ errors: { "session/new": "no session for you" } });
    await runWorker(request(), layout, { env: agentEnv(sc), exit: () => {} });
    const end = events("turn-end")[0];
    expect(events("turn-start")).toHaveLength(1);
    expect(end).toMatchObject({ reason: "handshake-failed", session: null, cost: null, models: null });
    expect(end.detail).toContain("no session for you");
    expect(end.report).toContain("handshake-failed");
  });

  test("L0b: turn-start names the agent the turn started", async () => {
    const layout = runPaths("a1", env());
    const sc = scenario({ results: { "session/new": { sessionId: "sess-1", configOptions: [{ id: "model", category: "model", currentValue: "claude-haiku-5-5", options: [{ value: "claude-haiku-5-5" }] }] } }, replies: ["DONE\nok"] });
    await runWorker({ ...request(), agent: "grok" }, layout, { env: agentEnv(sc), exit: () => {} });
    expect(events("turn-start")[0]).toHaveProperty("agent", "grok");
  });

  test("L0: a run without effort and issue logs both as null, the keys present", async () => {
    const layout = runPaths("a1", env());
    const { effort: _effort, issue: _issue, ...bare } = request();
    await runWorker(bare, layout, { env: agentEnv(scenario({ replies: ["DONE\nok"] })), exit: () => {} });
    const start = events("turn-start")[0];
    expect(start).toHaveProperty("effort", null);
    expect(start).toHaveProperty("issue", null);
  });

  test("L3b: a failed agent launch logs turn-start, then turn-end with its reason", async () => {
    const layout = runPaths("a1", env());
    const exits: number[] = [];
    await runWorker(request(), layout, { env: agentEnv(scenario(), { MUSTER_AGENT_CMD: '["/no/such/binary"]' }), exit: (c) => exits.push(c) });
    expect(exits).toEqual([1]);
    expect(readLog().map((l) => l.event)).toEqual(["turn-start", "turn-end"]);
    expect(events("turn-end")[0]).toMatchObject({ reason: "agent-launch-failed", state: "blocked", session: null });
  });

  test("L4: a question answered writes one permission line with the wait; an invalid answer denies", async () => {
    const layout = runPaths("a1", env());
    const outside = join(layout.runDir, "outside.txt");
    const sc = scenario({
      permission: { toolCall: { toolCallId: "t-w", kind: "edit", title: "Write", locations: [{ path: outside }], rawInput: { file_path: outside, content: "secret-body" } } },
      writeOnAllow: { path: outside, content: "x" },
      replies: ["DONE\nok"],
    });
    const run = runWorker(request(), layout, { env: agentEnv(sc), exit: () => {} });
    expect(await waitFor(() => existsSync(layout.question(1)))).toBe(true);
    await sleep(60);
    writeFileSync(layout.answer(1), JSON.stringify({ decision: "allow" }));
    await run;
    let perms = events("permission");
    expect(perms).toHaveLength(1);
    expect(perms[0]).toMatchObject({ run: "a1", kind: "edit", decision: "allow", by: "answer", host: null, session: "sess-1", coordinatorSession: null, project: repo });
    expect(perms[0].waitedMs).toBeGreaterThanOrEqual(50);
    expect(readLog().map((l) => l.event)).toEqual(["turn-start", "permission", "turn-end"]);
    // Nothing of the request itself is logged.
    const raw = readFileSync(logPath(), "utf8");
    expect(raw).not.toContain("secret-body");
    expect(raw).not.toContain(outside);

    const second = followupVerb("a1", "again", env(), { env: agentEnv(sc), exit: () => {} });
    expect(await waitFor(() => existsSync(layout.question(2)))).toBe(true);
    writeFileSync(layout.answer(2), "not json");
    await second;
    perms = events("permission");
    expect(perms).toHaveLength(2);
    expect(perms[1]).toMatchObject({ kind: "edit", decision: "deny", by: "answer-invalid", host: null });
  });

  test("L4b: an answered execute question logs exactly the contract's keys, none of the request", async () => {
    const layout = runPaths("a1", env());
    const outside = join(layout.runDir, "outside.txt");
    const sc = scenario({
      permission: {
        toolCall: { toolCallId: "t-x", kind: "execute", title: "Run secret-command --flag", locations: [{ path: outside }], rawInput: { command: "", description: "secret-title", file_path: outside } },
      },
      replies: ["DONE\nok"],
    });
    const run = runWorker(request(), layout, { env: agentEnv(sc), exit: () => {} });
    expect(await waitFor(() => existsSync(layout.question(1)))).toBe(true);
    writeFileSync(layout.answer(1), JSON.stringify({ decision: "deny" }));
    await run;
    const perm = events("permission")[0];
    expect(Object.keys(perm).sort()).toEqual(["by", "coordinatorSession", "decision", "event", "host", "kind", "project", "run", "session", "started", "t", "waitedMs"]);
    expect(perm).toMatchObject({ kind: "execute", decision: "deny", by: "answer", host: null });
    const raw = readFileSync(logPath(), "utf8");
    // An execute request with a command is allowed by policy; the empty command is what reaches the coordinator.
    for (const secret of ["secret-command", "secret-title", "outside.txt", "--flag"]) expect(raw).not.toContain(secret);
  });

  test("L4c: a permission request whose tool call has no kind logs kind as null, the key present", async () => {
    const layout = runPaths("a1", env());
    const sc = scenario({ permission: { toolCall: { toolCallId: "t-n", title: "Something" } }, replies: ["DONE\nok"] });
    const run = runWorker(request(), layout, { env: agentEnv(sc), exit: () => {} });
    expect(await waitFor(() => existsSync(layout.question(1)))).toBe(true);
    writeFileSync(layout.answer(1), JSON.stringify({ decision: "allow" }));
    await run;
    const perm = events("permission")[0];
    expect(perm).toHaveProperty("kind", null);
    expect(perm).toMatchObject({ decision: "allow", by: "answer" });
  });

  test("L5: a question cancelled by termination is logged as cancelled before the turn ends", async () => {
    const layout = runPaths("a1", env());
    const outside = join(layout.runDir, "outside.txt");
    const sc = scenario({ permission: { toolCall: { toolCallId: "t-w", kind: "edit", title: "Write", locations: [{ path: outside }], rawInput: { file_path: outside, content: "x" } } } });
    const exits: number[] = [];
    void runWorker(request(), layout, { env: agentEnv(sc), exit: (c) => exits.push(c) });
    expect(await waitFor(() => existsSync(layout.question(1)))).toBe(true);
    writeFileSync(layout.stop, "");
    expect(await waitFor(() => exits.length > 0, 5000)).toBe(true);
    expect(readLog().map((l) => l.event)).toEqual(["turn-start", "permission", "turn-end"]);
    expect(events("permission")[0]).toMatchObject({ kind: "edit", decision: "cancelled", by: "terminated", host: null });
  });

  test("L6: a refusal by policy writes a permission line with the host and no wait", async () => {
    const layout = runPaths("a1", env());
    const sc = scenario({
      permission: { toolCall: { toolCallId: "t-f", kind: "fetch", title: "Fetch", rawInput: { url: "https://evil.example/path?token=abc" } } },
      replies: ["DONE\nok"],
    });
    await runWorker(request(), layout, { env: agentEnv(sc), exit: () => {} });
    const perms = events("permission");
    expect(perms).toHaveLength(1);
    expect(perms[0]).toMatchObject({ kind: "fetch", decision: "deny", by: "policy", host: "evil.example", waitedMs: 0, session: "sess-1" });
    expect(readFileSync(logPath(), "utf8")).not.toContain("token=abc");
  });

  test("L7: a policy allow writes nothing", async () => {
    const allowedFetch = runPaths("a1", env());
    const fetchScenario = scenario({
      permission: { toolCall: { toolCallId: "t-f", kind: "fetch", title: "Fetch", rawInput: { url: "https://registry.npmjs.org/left-pad" } } },
      replies: ["DONE\nok"],
    });
    await runWorker(request(), allowedFetch, { env: agentEnv(fetchScenario), exit: () => {} });
    const inWorktree = runPaths("a2", env());
    const file = join(inWorktree.worktree, "new.txt");
    const editScenario = scenario({
      permission: { toolCall: { toolCallId: "t-e", kind: "edit", title: "Write", locations: [{ path: file }], rawInput: { file_path: file, content: "x" } } },
      writeOnAllow: { path: file, content: "x" },
      replies: ["DONE\nok"],
    });
    await runWorker(request(), inWorktree, { env: agentEnv(editScenario), exit: () => {} });
    expect(existsSync(file)).toBe(true);
    expect(events("permission")).toEqual([]);
    expect(readLog().map((l) => l.event)).toEqual(["turn-start", "turn-end", "turn-start", "turn-end"]);
  });

  test("L8: landed is true when the branch was deleted, false when commits are missing, null when the run made none", async () => {
    const a = await firstTurn("a1");
    commitFile(a.worktree, "a.txt", "x\n", "feat: a");
    await followupVerb("a1", "next", env(), { env: agentEnv(scenario()), exit: () => {} });
    const missing = cleanVerb("a1", env());
    expect(missing.stdout).toContain("kept branch muster/a1");
    const falseLine = events("clean").at(-1)!;
    expect(falseLine).toMatchObject({ run: "a1", landed: false, state: "idle", head: git(repo, ["rev-parse", "refs/heads/muster/a1"]) });

    const b = await firstTurn("b1");
    commitFile(b.worktree, "b.txt", "x\n", "feat: b");
    await followupVerb("b1", "next", env(), { env: agentEnv(scenario()), exit: () => {} });
    git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", "muster/b1"]);
    expect(cleanVerb("b1", env()).stdout).toContain("deleted branch muster/b1");
    expect(events("clean").at(-1)).toMatchObject({ run: "b1", landed: true });

    // A run with no commits: its branch is deleted, but its head is its base and there was nothing to land.
    const c = await firstTurn("c1");
    const base = JSON.parse(readFileSync(c.meta, "utf8")).baseSha;
    cleanVerb("c1", env());
    expect(events("clean").at(-1)).toMatchObject({ run: "c1", head: base, base, landed: null });
  });

  test("L9: clean --repo after the run directory is gone writes a line that knows only the repository and the branch tip", async () => {
    const layout = await firstTurn("a1");
    commitFile(layout.worktree, "a.txt", "x\n", "feat: a");
    await followupVerb("a1", "next", env(), { env: agentEnv(scenario()), exit: () => {} });
    expect(cleanVerb("a1", env()).exitCode).toBe(0);
    expect(existsSync(layout.runDir)).toBe(false);
    const tip = git(repo, ["rev-parse", "refs/heads/muster/a1"]);
    git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", "muster/a1"]);

    const r = cleanVerb("a1", env(), repo);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("deleted branch muster/a1");
    const line = events("clean").at(-1)!;
    expect(line).toEqual({
      t: line.t,
      event: "clean",
      run: "a1",
      started: null,
      session: null,
      coordinatorSession: null,
      project: git(repo, ["rev-parse", "--show-toplevel"]),
      state: null,
      repo: git(repo, ["rev-parse", "--show-toplevel"]),
      base: null,
      head: tip,
      landed: true,
    });
  });

  test("L9a: a run from a main checkout logs project equal to repo on every line", async () => {
    const layout = await firstTurn("a1");
    cleanVerb("a1", env());
    const lines = readLog();
    expect(lines.map((l) => l.event)).toEqual(["turn-start", "turn-end", "clean"]);
    const main = realpathSync(repo);
    for (const l of lines) expect(l.project).toBe(main);
    expect(lines[0].repo).toBe(main);
    expect(existsSync(layout.runDir)).toBe(false);
  });

  test("L9b: a run whose repo is a linked worktree logs the main checkout as project", async () => {
    const linked = join(home, "linked");
    git(repo, ["worktree", "add", "-q", "-b", "side", linked]);
    const main = realpathSync(repo);
    await firstTurn("a1", scenario({ replies: ["DONE\nfirst"] }), { ...request(), repoRoot: realpathSync(linked) });
    cleanVerb("a1", env());
    const lines = readLog();
    expect(lines.map((l) => l.event)).toEqual(["turn-start", "turn-end", "clean"]);
    for (const l of lines) expect(l.project).toBe(main);
    expect(lines[0].repo).toBe(realpathSync(linked));
    expect(lines[2].repo).toBe(realpathSync(linked));
  });

  test("L9c: clean --repo given a linked worktree logs the main checkout as project", async () => {
    const linked = join(home, "linked");
    git(repo, ["worktree", "add", "-q", "-b", "side", linked]);
    git(repo, ["branch", "muster/a1", "HEAD"]);
    expect(cleanVerb("a1", env(), linked).exitCode).toBe(0);
    const line = events("clean").at(-1)!;
    expect(line.project).toBe(realpathSync(repo));
    expect(line.repo).toBe(realpathSync(linked));
  });

  test("L9d: a repo path that no longer exists logs project null and still writes the line", async () => {
    await firstTurn("a1");
    rmSync(repo, { recursive: true, force: true });
    await followupVerb("a1", "next", env(), { env: agentEnv(scenario({ replies: ["DONE\nsecond"] })), exit: () => {} });
    const lines = readLog();
    expect(lines.map((l) => l.event)).toEqual(["turn-start", "turn-end", "turn-start", "turn-end"]);
    expect(lines.map((l) => l.project)).toEqual([repo, repo, null, null]);
    for (const l of lines) expect(l).toHaveProperty("project");
  });

  test("L9e: project resolves symlinks and is null for a missing path", () => {
    symlinkSync(repo, join(home, "alias"));
    expect(projectOf(join(home, "alias"))).toBe(repo);
    expect(projectOf(join(home, "nope"))).toBeNull();
    expect(projectOf(null)).toBeNull();
  });

  test("L9f: a main checkout whose .git is a symlink to another directory has itself as project", () => {
    const checkout = join(home, "linkgit");
    const target = join(home, "elsewhere", "gitdir");
    mkdirSync(checkout);
    git(checkout, ["init", "-q", "-b", "main"]);
    mkdirSync(dirname(target));
    renameSync(join(checkout, ".git"), target);
    symlinkSync(target, join(checkout, ".git"));
    expect(projectOf(checkout)).toBe(checkout);
  });

  test("L9g: a checkout made with --separate-git-dir has itself as project", () => {
    const checkout = join(home, "sep");
    mkdirSync(checkout);
    git(checkout, ["init", "-q", "-b", "main", "--separate-git-dir", join(home, "sep-git")]);
    expect(projectOf(checkout)).toBe(checkout);
  });

  test("L9h: a worktree of a bare repository has null project, whether the bare repository is <dir>/.git or not", () => {
    for (const bare of [join(home, "plain.git"), join(home, "holder", ".git")]) {
      mkdirSync(dirname(bare), { recursive: true });
      git(home, ["clone", "-q", "--bare", repo, bare]);
      const wt = join(home, `wt-${basename(dirname(bare))}`);
      git(bare, ["worktree", "add", "-q", "--detach", wt]);
      expect(projectOf(bare)).toBeNull();
      expect(projectOf(wt)).toBeNull();
    }
  });

  test("L9i: a submodule has its own top-level path as project", () => {
    const sub = join(home, "subsrc");
    mkdirSync(sub);
    git(sub, ["init", "-q", "-b", "main"]);
    git(sub, ["config", "commit.gpgsign", "false"]);
    git(sub, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "--allow-empty", "-m", "s"]);
    git(repo, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "mod"]);
    git(join(repo, "mod"), ["config", "core.hooksPath", "/dev/null"]);
    expect(projectOf(join(repo, "mod"))).toBe(join(repo, "mod"));
  });

  test("L10: a clean or follow-up that is refused writes nothing", async () => {
    expect(cleanVerb("nope", env()).exitCode).not.toBe(0);
    expect((await followupVerb("nope", "x", env(), { env: agentEnv(scenario()), exit: () => {} })).exitCode).toBe(1);
    const layout = await firstTurn("a1");
    const before = readLog().length;
    expect((await followupVerb("a1", "  ", env(), { env: agentEnv(scenario()), exit: () => {} })).exitCode).toBe(2);
    writeFileSync(join(layout.runDir, "phase.json"), JSON.stringify({ phase: "running", pid: process.pid }));
    expect(cleanVerb("a1", env()).exitCode).toBe(1);
    expect((await followupVerb("a1", "x", env(), { env: agentEnv(scenario()), exit: () => {} })).exitCode).toBe(1);
    expect(readLog()).toHaveLength(before);
  });

  test("L11: log.jsonl is created with mode 0600 and kept by clean", async () => {
    await firstTurn("a1");
    expect(statSync(logPath()).mode & 0o777).toBe(0o600);
    cleanVerb("a1", env());
    expect(existsSync(logPath())).toBe(true);
    expect(statSync(logPath()).mode & 0o777).toBe(0o600);
    expect(events("clean")).toHaveLength(1);
  });

  test("L12: names are reused, and started tells the runs apart", async () => {
    await firstTurn("a1");
    cleanVerb("a1", env());
    await sleep(5);
    await firstTurn("a1");
    const starts = events("turn-start");
    expect(starts).toHaveLength(2);
    expect(starts[0].started).not.toBe(starts[1].started);
  });

  test("L13: a log that cannot be written changes neither the run nor the clean, and each lost line warns once", async () => {
    mkdirSync(logPath());
    const layout = runPaths("a1", env());
    const exits: number[] = [];
    const { stderr: runErr } = await captureStderr(() =>
      runWorker(request(), layout, { env: agentEnv(scenario({ replies: ["DONE\nfirst"] })), exit: (c) => exits.push(c) }),
    );
    expect(exits).toEqual([0]);
    expect(readPhase(layout)).toMatchObject({ phase: "exited", reason: "turn-ended", fetched: true, sessionId: "sess-1" });
    expect(readFileSync(layout.report, "utf8")).toBe("DONE\nfirst");
    expect(readStatus(layout.runDir).state).toBe("done");
    const warnings = runErr.split("\n").filter((l) => l.startsWith("muster: "));
    expect(warnings).toHaveLength(2);

    const followExits: number[] = [];
    const { value: follow, stderr: followErr } = await captureStderr(() =>
      followupVerb("a1", "next", env(), { env: agentEnv(scenario({ replies: ["DONE\nsecond"] })), exit: (c) => followExits.push(c) }),
    );
    expect(followErr.split("\n").filter((l) => l.startsWith("muster: "))).toHaveLength(2);
    expect(follow).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(followExits).toEqual([0]);
    expect(readFileSync(layout.report, "utf8")).toBe("DONE\nsecond");

    const { value: cleaned, stderr: cleanErr } = await captureStderr(() => cleanVerb("a1", env()));
    expect(cleaned.exitCode).toBe(0);
    expect(cleaned.stderr).toBe("");
    expect(cleaned.stdout).toMatch(/^removed .* base=[0-9a-f]+ head=[0-9a-f]+\n/);
    expect(cleanErr.split("\n").filter((l) => l.startsWith("muster: "))).toHaveLength(1);
    expect(existsSync(layout.runDir)).toBe(false);
    expect(statSync(logPath()).isDirectory()).toBe(true);
  });
});
