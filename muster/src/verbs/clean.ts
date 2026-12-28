import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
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
  const unsaved = unsavedWork(name, p.worktree, meta.repoRoot);
  if (unsaved) return refuse(unsaved);
  // What the line says of the run is read before the directory goes.
  const raw = readMeta(p);
  const known = { ...identityOf(raw, phase), state: readStatus(p.runDir).state, base: str(raw.baseSha) };
  rmSync(p.runDir, { recursive: true, force: true });
  const removed = `removed ${p.runDir} base=${meta.baseSha} head=${head ?? "unknown"}\n${left}`;
  const settled = settleBranch(meta.repoRoot, name);
  logClean(p, meta.repoRoot, known, settled);
  return { exitCode: 0, stdout: settled ? `${removed}${settled.fate}\n` : removed, stderr: "" };
}

const LISTED_FILES = 10;

// Why the clone holds work the repository does not, or undefined when it holds none. Checked only where the clone has its own .git,
// since git would otherwise search upward into some other repository. A git command that fails refuses: it is never read as clean.
function unsavedWork(name: string, clone: string, repoRoot: string): string | undefined {
  if (!existsSync(join(clone, ".git"))) return undefined;
  const fail = (args: string[], why: string) => `run ${name}: git ${args.join(" ")} failed, so the clone cannot be confirmed saved; nothing removed: ${why}`;

  const statusArgs = ["status", "--porcelain"];
  // git() trims its output, which would eat the first line's leading space, so status is read raw.
  const status = Bun.spawnSync(["git", "-C", clone, ...statusArgs], { stdout: "pipe", stderr: "pipe" });
  if (status.exitCode !== 0) return fail(statusArgs, status.stderr.toString().trim());
  const changed = status.stdout.toString().split("\n").filter((l) => l !== "");
  if (changed.length > 0) {
    const shown = changed.slice(0, LISTED_FILES).map((l) => `  ${l}`);
    if (changed.length > LISTED_FILES) shown.push(`  and ${changed.length - LISTED_FILES} more`);
    return [
      `run ${name}: the clone has ${changed.length} uncommitted change(s) the repository does not hold; nothing removed:`,
      ...shown,
      `commit them in ${clone}, then fetch the branch as in the skill's Collect section and run clean again; or remove ${dirname(clone)} yourself if the work is not wanted`,
    ].join("\n");
  }

  const heads = ["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads"];
  const branches = git(clone, heads);
  if (!branches.ok) return fail(heads, branches.stderr);
  const head = git(clone, ["rev-parse", "--verify", "HEAD^{commit}"]);
  if (!head.ok) return fail(["rev-parse", "--verify", "HEAD^{commit}"], head.stderr);
  const tips = branches.stdout.split("\n").filter((l) => l !== "").map((l) => {
    const space = l.lastIndexOf(" ");
    return { ref: l.slice(0, space), sha: l.slice(space + 1) };
  });
  if (!tips.some((t) => t.sha === head.stdout)) tips.push({ ref: "HEAD", sha: head.stdout });

  const missing: { ref: string; sha: string }[] = [];
  for (const tip of tips) {
    const known = git(repoRoot, ["cat-file", "-e", `${tip.sha}^{commit}`]);
    if (!known.ok) {
      missing.push(tip);
      continue;
    }
    const containing = ["for-each-ref", "--contains", tip.sha, "--count=1", "--format=%(refname)"];
    const found = git(repoRoot, containing);
    if (!found.ok) return fail(containing, found.stderr);
    if (found.stdout === "") missing.push(tip);
  }
  if (missing.length === 0) return undefined;
  return [
    `run ${name}: the clone holds commits no ref in the repository contains; nothing removed:`,
    ...missing.map((t) => `  ${t.ref} ${t.sha}\n    git -C ${repoRoot} fetch ${clone} ${t.ref}:refs/heads/muster/${name}-${t.ref === "HEAD" ? "detached" : t.ref}`),
    `fetch them with the commands above, or remove ${dirname(clone)} yourself once you are sure they are not wanted`,
  ].join("\n");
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
  // git cherry lists no merge commit, so one that is not in HEAD may carry work (a conflict resolution) it never compared.
  const merges = git(repoRoot, ["rev-list", "--merges", `HEAD..${tip.stdout}`]);
  if (!merges.ok) {
    return { tip: tip.stdout, landed: null, fate: `kept branch ${short}: git rev-list --merges HEAD..${short} failed: ${merges.stderr}` };
  }
  const merged = merges.stdout.split("\n").filter((l) => l !== "");
  if (merged.length > 0) {
    const fate = `kept branch ${short}: ${merged.length} merge commit(s) not in ${into}; git cherry cannot compare them`;
    return { tip: tip.stdout, landed: null, fate };
  }
  const deleted = git(repoRoot, ["update-ref", "-d", branch, tip.stdout]);
  if (!deleted.ok) return { tip: tip.stdout, landed: null, fate: `kept branch ${short}: deleting it failed: ${deleted.stderr}` };
  const fate = `deleted branch ${short} (was ${tip.stdout}): every commit is in ${into}`;
  return { tip: tip.stdout, landed: true, fate };
}
