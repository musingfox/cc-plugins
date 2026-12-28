import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../src/worktree";
import { createRunDir, runPaths, writeAtomic, writePhase } from "../src/layout";
import { cleanVerb } from "../src/verbs/clean";
import { runWorker } from "../src/session";
import { readStatus } from "../src/status";

const CLI = join(import.meta.dir, "..", "src", "muster.ts");
const FAKE = join(import.meta.dir, "support", "fake-agent.ts");
const SCRIPT = join(import.meta.dir, "support", "scenarios", "permission-turn.ts");

let home: string;
let repo: string;
let env: { MUSTER_HOME: string; HOME: string };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "muster-clean-"));
  env = { MUSTER_HOME: home, HOME: home };
  repo = join(home, "repo");
  mkdirSync(repo);
  gitIn(repo, ["init", "-q", "-b", "main"]);
  commit(repo, "base");
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function gitIn(dir: string, args: string[]): string {
  const r = git(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args]);
  if (!r.ok) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function commit(dir: string, msg: string): string {
  gitIn(dir, ["commit", "-q", "--allow-empty", "-m", msg]);
  return gitIn(dir, ["rev-parse", "HEAD"]);
}

function fileCommit(dir: string, path: string, msg: string): string {
  writeFileSync(join(dir, path), `${msg}\n`);
  gitIn(dir, ["add", path]);
  gitIn(dir, ["commit", "-q", "-m", msg]);
  return gitIn(dir, ["rev-parse", "HEAD"]);
}

function branchExists(short: string): boolean {
  return git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${short}`]).ok;
}

function deadPid(): number {
  const proc = Bun.spawnSync(["true"]);
  return proc.pid;
}

// A real clone at <RUNDIR>/worktree on branch muster/NAME; the repo gets the branch when fetched is true.
function makeBranchRun(name: string, phase: Record<string, unknown>, fetched: boolean) {
  const p = runPaths(name, env);
  createRunDir(p);
  const baseSha = gitIn(repo, ["rev-parse", "HEAD"]);
  writeAtomic(p.meta, JSON.stringify({ baseSha, repoRoot: repo }));
  gitIn(home, ["clone", "-q", repo, p.worktree]);
  gitIn(p.worktree, ["switch", "-q", "-c", `muster/${name}`]);
  const head = commit(p.worktree, "work");
  if (fetched) gitIn(repo, ["fetch", "-q", p.worktree, `+refs/heads/muster/${name}:refs/heads/muster/${name}`]);
  writePhase(p, phase);
  return { p, head, baseSha };
}

function makeRun(name: string, phase: Record<string, unknown>) {
  const p = runPaths(name, env);
  createRunDir(p);
  writeAtomic(p.meta, JSON.stringify({ baseSha: "abc123", repoRoot: repo }));
  mkdirSync(join(p.worktree, "sub"), { recursive: true });
  writeFileSync(join(p.worktree, "sub", "f.txt"), "x");
  writePhase(p, phase);
  return p;
}

describe("CleanCommand", () => {
  test("K1: an exited run is removed with everything under it; one stdout line names RUNDIR, base and head", () => {
    const { p, head, baseSha } = makeBranchRun("a1", { phase: "exited", fetched: true }, true);
    writeFileSync(p.report, "DONE\nok\n");
    const r = cleanVerb("a1", env);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout.split("\n")[0]).toBe(`removed ${p.runDir} base=${baseSha} head=${head}`);
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("K1: an exited run with no head prints head=unknown", () => {
    const p = makeRun("a1", { phase: "exited" });
    const r = cleanVerb("a1", env);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe(`removed ${p.runDir} base=abc123 head=unknown\n`);
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("K1: a run that has just reached done is removed with no stop", async () => {
    const models = [{ value: "claude-haiku-5-5", name: "claude-haiku-5-5" }];
    const sc = {
      replies: ["DONE\nok"],
      results: {
        initialize: { agentInfo: { name: "claude-agent-acp", version: "0.93.0" } },
        "session/new": {
          sessionId: "sess-1",
          configOptions: [
            { id: "model", category: "model", currentValue: "claude-haiku-5-5", options: models },
            { id: "mode", category: "mode", currentValue: "auto", options: [{ value: "default" }] },
          ],
        },
      },
    };
    const agentCmd = JSON.stringify(["env", `FAKE_AGENT_SCENARIO=${JSON.stringify(sc)}`, `FAKE_AGENT_SCRIPT=${SCRIPT}`, process.execPath, FAKE]);
    const p = runPaths("a1", env);
    await runWorker(
      { ticket: "t", model: "claude-haiku-5-5", repoRoot: repo, baseRef: "HEAD", fenced: true },
      p,
      { env: { ...env, MUSTER_AGENT_CMD: agentCmd, MUSTER_POLL_MS: "20", MUSTER_KILL_GRACE_MS: "200" }, exit: () => {} },
    );
    expect(readStatus(p.runDir).state).toBe("done");
    const r = cleanVerb("a1", env);
    expect(r.stderr).toBe("");
    expect(r.exitCode).toBe(0);
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("K2: a missing run is refused with one stderr line and a non-zero exit", () => {
    const r = cleanVerb("nope", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("no such run");
    expect(r.stderr.trimEnd().split("\n")).toHaveLength(1);
  });

  for (const phase of ["starting", "running", "question"]) {
    test(`K2: a run in phase ${phase} is refused and nothing is removed`, () => {
      const p = makeRun("a1", { phase, pid: process.pid });
      const r = cleanVerb("a1", env);
      expect(r.exitCode).not.toBe(0);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("still running");
      // The client ends with its turn: there is no process left to wait out once the turn is over.
      expect(r.stderr).toContain("wait for the turn to end, or stop it");
      expect(r.stderr).not.toContain("exit");
      expect(r.stderr.trimEnd().split("\n")).toHaveLength(1);
      expect(existsSync(p.worktree)).toBe(true);
    });
  }

  test("K2: a run whose phase.json is missing is refused and nothing is removed", () => {
    const p = makeRun("a1", { phase: "exited" });
    rmSync(p.phase);
    const r = cleanVerb("a1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain("phase.json is missing or unreadable, so it cannot be confirmed that the turn has ended");
    expect(r.stderr).toContain(p.runDir);
    expect(existsSync(p.worktree)).toBe(true);
  });

  test("K2: a run whose phase.json is unreadable is refused and nothing is removed", () => {
    const p = makeRun("a1", { phase: "exited" });
    writeFileSync(p.phase, "{not json");
    const r = cleanVerb("a1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain("phase.json is missing or unreadable, so it cannot be confirmed that the turn has ended");
    expect(r.stderr).toContain(p.runDir);
    expect(existsSync(p.worktree)).toBe(true);
  });

  for (const content of ["null", "[]", '"x"', "7"]) {
    test(`K2: a run whose phase.json holds ${content} is refused without throwing and nothing is removed`, () => {
      const p = makeRun("a1", { phase: "exited" });
      writeFileSync(p.phase, content);
      const r = cleanVerb("a1", env);
      expect(r.exitCode).not.toBe(0);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("phase.json is missing or unreadable, so it cannot be confirmed that the turn has ended");
      expect(r.stderr).toContain(p.runDir);
      expect(existsSync(p.worktree)).toBe(true);
    });
  }

  test("K1: an exited run with no fetch recorded but the branch already in the repo is removed", () => {
    const { p, head, baseSha } = makeBranchRun("a1", { phase: "exited" }, true);
    const r = cleanVerb("a1", env);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.split("\n")[0]).toBe(`removed ${p.runDir} base=${baseSha} head=${head}`);
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("K1: the repo branch being ahead of the clone's still counts as fetched", () => {
    const { p } = makeBranchRun("a1", { phase: "exited" }, true);
    gitIn(repo, ["switch", "-q", "muster/a1"]);
    commit(repo, "more");
    expect(cleanVerb("a1", env).exitCode).toBe(0);
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("K2: an exited run whose clone is one commit ahead of the repo is refused and nothing is removed", () => {
    const { p } = makeBranchRun("a1", { phase: "exited", fetched: true }, true);
    commit(p.worktree, "late");
    const r = cleanVerb("a1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("by hand");
    expect(r.stderr.trimEnd().split("\n")).toHaveLength(1);
    expect(existsSync(p.worktree)).toBe(true);
  });

  test("K2: an exited run whose branch is absent from the repo is refused and nothing is removed", () => {
    const { p } = makeBranchRun("a1", { phase: "exited", fetched: true }, false);
    const r = cleanVerb("a1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain("by hand");
    expect(existsSync(p.worktree)).toBe(true);
  });

  test("K1: a fetchError run whose branch was then fetched by hand is removed", () => {
    const { p } = makeBranchRun("a1", { phase: "exited", fetched: true, fetchError: "fetch failed" }, true);
    expect(cleanVerb("a1", env).exitCode).toBe(0);
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("K2: a fetchError run whose branch is not in the repo is refused", () => {
    const { p } = makeBranchRun("a1", { phase: "exited", fetched: true, fetchError: "fetch failed" }, false);
    expect(cleanVerb("a1", env).exitCode).not.toBe(0);
    expect(existsSync(p.worktree)).toBe(true);
  });

  test("K1: a dead run (recorded pid gone) whose branch is fetched is removed", () => {
    const { p } = makeBranchRun("a1", { phase: "running", pid: deadPid() }, true);
    expect(cleanVerb("a1", env).exitCode).toBe(0);
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("K2: a dead run whose clone is ahead of the repo is refused", () => {
    const { p } = makeBranchRun("a1", { phase: "running", pid: deadPid() }, false);
    const r = cleanVerb("a1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain("by hand");
    expect(existsSync(p.worktree)).toBe(true);
  });

  test("K2: a run with a live pid and a non-exited phase is refused", () => {
    const { p } = makeBranchRun("a1", { phase: "running", pid: process.pid }, true);
    const r = cleanVerb("a1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain("still running");
    expect(existsSync(p.worktree)).toBe(true);
  });

  test("K2: unreadable meta.json refuses because the repository is unknown", () => {
    const p = makeRun("a1", { phase: "exited" });
    writeFileSync(p.meta, "{not json");
    const r = cleanVerb("a1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("meta.json");
    expect(existsSync(p.worktree)).toBe(true);
  });

  test("K1: a missing worktree directory satisfies the branch check", () => {
    const p = makeRun("a1", { phase: "exited" });
    rmSync(p.worktree, { recursive: true });
    const r = cleanVerb("a1", env);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("head=unknown");
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("K1: a fetchError in phase.json plays no part when the clone has no branch", () => {
    const p = makeRun("a1", { phase: "exited", fetchError: "fetch failed" });
    expect(cleanVerb("a1", env).exitCode).toBe(0);
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("K1: a non-string fetchError does not block removal", () => {
    const p = makeRun("a1", { phase: "exited", fetchError: null });
    expect(cleanVerb("a1", env).exitCode).toBe(0);
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("K5: a run whose commits were cherry-picked onto the base gets its branch deleted, and clean says so", () => {
    const { p, baseSha } = makeBranchRun("a1", { phase: "exited" }, true);
    gitIn(p.worktree, ["reset", "-q", "--hard", baseSha]);
    const first = fileCommit(p.worktree, "a.txt", "work a");
    const second = fileCommit(p.worktree, "b.txt", "work b");
    gitIn(repo, ["fetch", "-q", p.worktree, "+refs/heads/muster/a1:refs/heads/muster/a1"]);
    fileCommit(repo, "main.txt", "main moved on");
    gitIn(repo, ["cherry-pick", first, second]);
    const r = cleanVerb("a1", env);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.split("\n")[1]).toBe(`deleted branch muster/a1 (was ${second}): every commit is in main`);
    expect(branchExists("muster/a1")).toBe(false);
  });

  test("K5: a run rebased onto the base gets its branch deleted", () => {
    const { p, baseSha } = makeBranchRun("a1", { phase: "exited" }, true);
    gitIn(p.worktree, ["reset", "-q", "--hard", baseSha]);
    fileCommit(p.worktree, "a.txt", "work a");
    gitIn(repo, ["fetch", "-q", p.worktree, "+refs/heads/muster/a1:refs/heads/muster/a1"]);
    fileCommit(repo, "main.txt", "main moved on");
    gitIn(repo, ["switch", "-q", "-c", "landing", "muster/a1"]);
    gitIn(repo, ["rebase", "-q", "main"]);
    gitIn(repo, ["switch", "-q", "main"]);
    gitIn(repo, ["merge", "-q", "--ff-only", "landing"]);
    const r = cleanVerb("a1", env);
    expect(r.stdout).toContain("deleted branch muster/a1");
    expect(branchExists("muster/a1")).toBe(false);
  });

  test("K5: a run with a commit not in the base keeps its branch and names that commit", () => {
    const { p, baseSha } = makeBranchRun("a1", { phase: "exited" }, true);
    gitIn(p.worktree, ["reset", "-q", "--hard", baseSha]);
    const landed = fileCommit(p.worktree, "a.txt", "work a");
    const left = fileCommit(p.worktree, "b.txt", "work b");
    gitIn(repo, ["fetch", "-q", p.worktree, "+refs/heads/muster/a1:refs/heads/muster/a1"]);
    gitIn(repo, ["cherry-pick", landed]);
    const r = cleanVerb("a1", env);
    expect(r.exitCode).toBe(0);
    expect(existsSync(p.runDir)).toBe(false);
    const lines = r.stdout.trimEnd().split("\n");
    expect(lines[1]).toBe("kept branch muster/a1: 1 commit(s) not in main:");
    expect(lines.slice(2)).toEqual([`  ${left} work b`]);
    expect(gitIn(repo, ["rev-parse", "refs/heads/muster/a1"])).toBe(left);
  });

  // muster/NAME holds x, then merges a side line (y) with an extra file added in the merge commit; returns x, y.
  function branchWithMergeCommit(name: string) {
    const { p, baseSha } = makeBranchRun(name, { phase: "exited" }, true);
    gitIn(p.worktree, ["reset", "-q", "--hard", baseSha]);
    const x = fileCommit(p.worktree, "x.txt", "work x");
    gitIn(p.worktree, ["switch", "-q", "-c", "side", baseSha]);
    const y = fileCommit(p.worktree, "y.txt", "work y");
    gitIn(p.worktree, ["switch", "-q", `muster/${name}`]);
    gitIn(p.worktree, ["merge", "-q", "--no-ff", "--no-commit", "side"]);
    writeFileSync(join(p.worktree, "resolved.txt"), "added in the merge\n");
    gitIn(p.worktree, ["add", "resolved.txt"]);
    gitIn(p.worktree, ["commit", "-q", "-m", "merge side"]);
    gitIn(repo, ["fetch", "-q", p.worktree, `+refs/heads/muster/${name}:refs/heads/muster/${name}`]);
    return { x, y };
  }

  test("K5: a branch whose merge commit is not in the base is kept even when git cherry finds every other commit landed", () => {
    const { x, y } = branchWithMergeCommit("a1");
    gitIn(repo, ["cherry-pick", x, y]);
    const tip = gitIn(repo, ["rev-parse", "refs/heads/muster/a1"]);
    const r = cleanVerb("a1", env);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("kept branch muster/a1: 1 merge commit(s) not in main; git cherry cannot compare them");
    expect(r.stdout).not.toContain("every commit is in main");
    expect(gitIn(repo, ["rev-parse", "refs/heads/muster/a1"])).toBe(tip);
  });

  test("K5: a branch with a merge commit that landed by fast-forward is still deleted", () => {
    branchWithMergeCommit("a1");
    gitIn(repo, ["merge", "-q", "--ff-only", "muster/a1"]);
    const r = cleanVerb("a1", env);
    expect(r.stdout).toContain("deleted branch muster/a1");
    expect(branchExists("muster/a1")).toBe(false);
  });

  test("K5: a branch checked out in the repository is kept even when it has nothing to land", () => {
    makeBranchRun("a1", { phase: "exited" }, true);
    gitIn(repo, ["switch", "-q", "muster/a1"]);
    const r = cleanVerb("a1", env);
    expect(r.stdout).toContain("kept branch muster/a1: it is checked out");
    expect(branchExists("muster/a1")).toBe(true);
  });

  test("K5: a branch checked out in a linked worktree is kept", () => {
    makeBranchRun("a1", { phase: "exited" }, true);
    gitIn(repo, ["worktree", "add", "-q", join(home, "linked"), "muster/a1"]);
    const r = cleanVerb("a1", env);
    expect(r.stdout).toContain("kept branch muster/a1: it is checked out");
    expect(branchExists("muster/a1")).toBe(true);
  });

  test("K5: clean NAME --repo after the run directory is gone deletes a branch that has since landed", () => {
    const { p, baseSha } = makeBranchRun("a1", { phase: "exited" }, true);
    gitIn(p.worktree, ["reset", "-q", "--hard", baseSha]);
    const work = fileCommit(p.worktree, "a.txt", "work a");
    gitIn(repo, ["fetch", "-q", p.worktree, "+refs/heads/muster/a1:refs/heads/muster/a1"]);
    expect(cleanVerb("a1", env).stdout).toContain("kept branch muster/a1: 1 commit(s) not in main:");
    expect(cleanVerb("a1", env).stderr).toContain("no such run");
    gitIn(repo, ["cherry-pick", work]);
    const r = cleanVerb("a1", env, join(repo, "."));
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe(`deleted branch muster/a1 (was ${work}): every commit is in main\n`);
    expect(branchExists("muster/a1")).toBe(false);
    const again = cleanVerb("a1", env, repo);
    expect(again.exitCode).not.toBe(0);
    expect(again.stderr).toContain("no such run or branch");
  });

  test("K5: the CLI passes clean NAME --repo PATH through", () => {
    gitIn(repo, ["branch", "muster/a1"]);
    const r = Bun.spawnSync(["bun", CLI, "clean", "a1", "--repo", repo], { env: { ...process.env, MUSTER_HOME: home }, stdout: "pipe", stderr: "pipe" });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString()).toStartWith("deleted branch muster/a1 ");
    expect(branchExists("muster/a1")).toBe(false);
  });

  test("K3: `muster clean` with no NAME prints usage and exits 2", () => {
    const r = Bun.spawnSync(["bun", CLI, "clean"], { env: { ...process.env, MUSTER_HOME: home }, stdout: "pipe", stderr: "pipe" });
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toContain("usage");
    expect(r.stderr.toString()).toContain("clean");
    expect(r.stdout.toString()).toBe("");
  });

  test("K1: the CLI dispatches clean NAME", () => {
    const p = makeRun("a1", { phase: "exited" });
    const r = Bun.spawnSync(["bun", CLI, "clean", "a1"], { env: { ...process.env, MUSTER_HOME: home }, stdout: "pipe", stderr: "pipe" });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString()).toStartWith("removed ");
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("K4: SKILL.md Cleanup uses the clean verb, not rm -rf, and names the refusals", () => {
    const skill = require("node:fs").readFileSync(join(import.meta.dir, "..", "skills", "muster", "SKILL.md"), "utf8") as string;
    const section = skill.slice(skill.indexOf("## Cleanup"), skill.indexOf("## Confinement"));
    expect(section).toContain("bun ${CLAUDE_PLUGIN_ROOT}/src/muster.ts clean NAME");
    expect(section).not.toContain("rm -rf");
    expect(section).toContain("refuses");
    expect(section).toContain("fetch");
    expect(section).not.toContain("remove the run directory yourself");
  });
});

describe("CleanKeepsUnsavedWork", () => {
  function fetchedRun(name: string) {
    return makeBranchRun(name, { phase: "exited" }, true);
  }

  test("a modified tracked file in the clone is refused, named, and nothing is removed", () => {
    const { p } = fetchedRun("u1");
    fileCommit(p.worktree, "tracked.txt", "t");
    gitIn(repo, ["fetch", "-q", p.worktree, "+refs/heads/muster/u1:refs/heads/muster/u1"]);
    writeFileSync(join(p.worktree, "tracked.txt"), "changed\n");
    const r = cleanVerb("u1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("tracked.txt");
    expect(r.stderr).toContain("Collect");
    expect(existsSync(p.runDir)).toBe(true);
  });

  test("a new untracked file in the clone is refused, named, and nothing is removed", () => {
    const { p } = fetchedRun("u1");
    writeFileSync(join(p.worktree, "brand-new.txt"), "x\n");
    const r = cleanVerb("u1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain("brand-new.txt");
    expect(existsSync(p.runDir)).toBe(true);
  });

  test("more than 10 changed files are listed up to 10, the rest by count", () => {
    const { p } = fetchedRun("u1");
    for (let i = 0; i < 13; i++) writeFileSync(join(p.worktree, `f${String(i).padStart(2, "0")}.txt`), "x\n");
    const r = cleanVerb("u1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain("f09.txt");
    expect(r.stderr).not.toContain("f10.txt");
    expect(r.stderr).toContain("3 more");
    expect(existsSync(p.runDir)).toBe(true);
  });

  test("a commit on another branch that is still checked out is refused with the sha", () => {
    const { p } = fetchedRun("u1");
    gitIn(p.worktree, ["switch", "-q", "-c", "side"]);
    const sha = commit(p.worktree, "only in the clone");
    const r = cleanVerb("u1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain(sha);
    expect(r.stderr).toContain("side");
    expect(existsSync(p.runDir)).toBe(true);
  });

  test("a commit on another branch after switching back to muster/NAME is refused with the sha", () => {
    const { p } = fetchedRun("u1");
    gitIn(p.worktree, ["switch", "-q", "-c", "side"]);
    const sha = commit(p.worktree, "only in the clone");
    gitIn(p.worktree, ["switch", "-q", "muster/u1"]);
    const r = cleanVerb("u1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain(sha);
    expect(r.stderr).toContain("side");
    expect(r.stderr).toContain("fetch");
    expect(existsSync(p.runDir)).toBe(true);
  });

  test("a detached HEAD on a commit only the clone has is refused with the sha", () => {
    const { p } = fetchedRun("u1");
    gitIn(p.worktree, ["switch", "-q", "--detach"]);
    const sha = commit(p.worktree, "detached work");
    const r = cleanVerb("u1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain(sha);
    expect(existsSync(p.runDir)).toBe(true);
  });

  test("a git command that fails is a refusal naming the command, not a clean read", () => {
    const { p } = fetchedRun("u1");
    writeFileSync(join(p.worktree, ".git", "index"), "garbage");
    const r = cleanVerb("u1", env);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain("git status");
    expect(existsSync(p.runDir)).toBe(true);
  });

  test("a clean, fetched run is still removed", () => {
    const { p } = fetchedRun("u1");
    const r = cleanVerb("u1", env);
    expect(r.exitCode).toBe(0);
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("a clean run with a copied node_modules (excluded in the clone) is still removed", () => {
    const { p } = fetchedRun("u1");
    mkdirSync(join(p.worktree, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(p.worktree, "node_modules", "pkg", "index.js"), "x");
    const exclude = git(p.worktree, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"]).stdout;
    writeFileSync(exclude, "node_modules/\n");
    expect(cleanVerb("u1", env).exitCode).toBe(0);
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("a clone made from --base of another ref, clean and fetched, is still removed", () => {
    gitIn(repo, ["switch", "-q", "-c", "other"]);
    const otherTip = commit(repo, "other work");
    gitIn(repo, ["switch", "-q", "main"]);
    const p = runPaths("u1", env);
    createRunDir(p);
    writeAtomic(p.meta, JSON.stringify({ baseSha: otherTip, repoRoot: repo }));
    gitIn(home, ["clone", "-q", "-b", "other", repo, p.worktree]);
    gitIn(p.worktree, ["switch", "-q", "-c", "muster/u1"]);
    commit(p.worktree, "work");
    gitIn(repo, ["fetch", "-q", p.worktree, "+refs/heads/muster/u1:refs/heads/muster/u1"]);
    writePhase(p, { phase: "exited" });
    const r = cleanVerb("u1", env);
    expect(r.stderr).toBe("");
    expect(r.exitCode).toBe(0);
    expect(existsSync(p.runDir)).toBe(false);
  });

  test("a detached HEAD on a commit the repo already has is still removed", () => {
    const { p, baseSha } = fetchedRun("u1");
    gitIn(p.worktree, ["switch", "-q", "--detach", baseSha]);
    const r = cleanVerb("u1", env);
    expect(r.stderr).toBe("");
    expect(r.exitCode).toBe(0);
    expect(existsSync(p.runDir)).toBe(false);
  });
});
