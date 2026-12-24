import { existsSync, readFileSync, rmSync } from "node:fs";
import { type Env, readPhase, runPaths, type RunPaths } from "../layout";
import { reaperStillRunning, settleAbandonedTurn } from "../reap";
import { appendLog, identityOf, projectOf, readMeta, str } from "../run-log";
import { pidAlive, readStatus } from "../status";
import { git } from "../worktree";
import type { VerbResult } from "./status";

function refuse(stderr: string): VerbResult {
  return { exitCode: 1, stdout: "", stderr: `${stderr}\n` };
}

type Settled = {
  fate: string;
  // The branch tip in the repository; landed is true when the branch was deleted because every commit is in the checked-out
  // branch, false when commits are missing, null when that was not determined.
  tip: string;
  landed: boolean | null;
};

function readCleanMeta(metaPath: string): { baseSha: string; repoRoot: string } | undefined {
  try {
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { baseSha?: unknown; repoRoot?: unknown } | null;
    if (typeof meta?.repoRoot !== "string") return undefined;
    return { baseSha: typeof meta.baseSha === "string" ? meta.baseSha : "unknown", repoRoot: meta.repoRoot };
  } catch {
    return undefined;
  }
}

export function cleanVerb(name: string, env: Env, repo?: string): VerbResult {
  const p = runPaths(name, env);
  if (!existsSync(p.runDir)) return repo === undefined ? refuse(`no such run: ${name}`) : settleCleanedRun(name, repo, env);
  const phase = readPhase(p);
  if (phase === undefined) {
    return refuse(`run ${name}: phase.json is missing or unreadable, so it cannot be confirmed that the turn has ended; check ${p.runDir} and remove it by hand if the turn is over`);
  }
  const exited = phase?.phase === "exited";
  const dead = typeof phase.pid === "number" && !pidAlive(phase.pid);
  if ((!exited && !dead) || reaperStillRunning(phase)) {
    return refuse(`run ${name}: a turn is still running; wait for the turn to end, or stop it, before clean`);
  }
  // phase.json, which names what outlived the turn's reap, goes with the run directory; clean says it first.
  settleAbandonedTurn(p);
  const left = leftovers(readPhase(p));
  const meta = readCleanMeta(p.meta);
  if (!meta) return refuse(`run ${name} has an unreadable meta.json, so the repository is unknown; nothing removed`);

  const branch = `refs/heads/muster/${name}`;
  const clone = existsSync(p.worktree)
    ? git(p.worktree, ["rev-parse", "--verify", "--quiet", `${branch}^{commit}`])
    : undefined;
  const head = clone?.ok ? clone.stdout : undefined;
  if (head !== undefined) {
    const inRepo = git(meta.repoRoot, ["merge-base", "--is-ancestor", head, branch]);
    if (!inRepo.ok) {
      return refuse(
        `run ${name}: the repository lacks the clone's commit ${head} on muster/${name}; fetch the branch by hand with the command in the skill's Collect section, then run clean again`,
      );
    }
  }
  // What the line says of the run is read before the directory goes.
  const raw = readMeta(p);
  const known = { ...identityOf(raw, phase), state: readStatus(p.runDir).state, base: str(raw.baseSha) };
  rmSync(p.runDir, { recursive: true, force: true });
  const removed = `removed ${p.runDir} base=${meta.baseSha} head=${head ?? "unknown"}\n${left}`;
  const settled = settleBranch(meta.repoRoot, name);
  logClean(p, meta.repoRoot, known, settled);
  return { exitCode: 0, stdout: settled ? `${removed}${settled.fate}\n` : removed, stderr: "" };
}

// What the last turn's reap could not end and is still alive, or why it could not look, as lines for the output.
function leftovers(phase: Record<string, unknown> | undefined): string {
  if (typeof phase?.reapError === "string") return `the last turn's processes were not reaped: ${phase.reapError}\n`;
  const orphans = Array.isArray(phase?.orphans) ? (phase.orphans as { pid: number; command: string }[]) : [];
  return orphans.filter((o) => pidAlive(o.pid)).map((o) => `still running from the last turn: ${o.pid} ${o.command}\n`).join("");
}

// A run cleaned before its work landed leaves its branch behind; --repo names the repository, since meta.json went with the run directory.
function settleCleanedRun(name: string, repo: string, env: Env): VerbResult {
  const top = git(repo, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return refuse(`--repo ${repo} is not a git work tree`);
  const settled = settleBranch(top.stdout, name);
  if (!settled) return refuse(`no such run or branch: ${name}`);
  // With the run directory gone, nothing of the run is known but its name and the repository.
  const unknown = { started: null, session: null, coordinatorSession: null, project: projectOf(top.stdout), state: null, base: null };
  logClean(runPaths(name, env), top.stdout, unknown, settled);
  return { exitCode: 0, stdout: `${settled.fate}\n`, stderr: "" };
}

type Known = { started: string | null; session: string | null; coordinatorSession: string | null; project: string | null; state: string | null; base: string | null };

function logClean(p: RunPaths, repo: string, known: Known, settled: Settled | undefined): void {
  appendLog(p, "clean", () => ({
    started: known.started,
    session: known.session,
    coordinatorSession: known.coordinatorSession,
    project: known.project,
    state: known.state,
    repo,
    base: known.base,
    head: settled?.tip ?? null,
    // A run that made no commits has its head at its base: nothing was there to land.
    landed: settled === undefined || settled.tip === known.base ? null : settled.landed,
  }));
}

// git branch -d judges ancestry, which a rebase or cherry-pick breaks; git cherry judges patches, so landed work reads as landed.
function settleBranch(repoRoot: string, name: string): Settled | undefined {
  const branch = `refs/heads/muster/${name}`;
  const tip = git(repoRoot, ["rev-parse", "--verify", "--quiet", `${branch}^{commit}`]);
  if (!tip.ok) return undefined;
  const short = `muster/${name}`;
  // update-ref -d, unlike git branch -d, would delete a branch some worktree has checked out.
  const worktrees = git(repoRoot, ["worktree", "list", "--porcelain"]);
  if (!worktrees.ok || worktrees.stdout.split("\n").includes(`branch ${branch}`)) {
    return { tip: tip.stdout, landed: null, fate: `kept branch ${short}: it is checked out in a worktree of ${repoRoot}` };
  }
  const upstream = git(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const into = upstream.ok ? upstream.stdout : "HEAD";
  const cherry = git(repoRoot, ["cherry", "-v", "HEAD", tip.stdout]);
  if (!cherry.ok) {
    return { tip: tip.stdout, landed: null, fate: `kept branch ${short}: git cherry HEAD ${short} failed: ${cherry.stderr}` };
  }
  const missing = cherry.stdout.split("\n").filter((l) => l.startsWith("+ ")).map((l) => l.slice(2));
  if (missing.length > 0) {
    const fate = [`kept branch ${short}: ${missing.length} commit(s) not in ${into}:`, ...missing.map((c) => `  ${c}`)].join("\n");
    return { tip: tip.stdout, landed: false, fate };
  }
  const deleted = git(repoRoot, ["update-ref", "-d", branch, tip.stdout]);
  if (!deleted.ok) return { tip: tip.stdout, landed: null, fate: `kept branch ${short}: deleting it failed: ${deleted.stderr}` };
  const fate = `deleted branch ${short} (was ${tip.stdout}): every commit is in ${into}`;
  return { tip: tip.stdout, landed: true, fate };
}
