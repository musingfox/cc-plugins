import { existsSync, readFileSync, rmSync } from "node:fs";
import { type Env, readPhase, runPaths } from "../layout";
import { pidAlive } from "../status";
import { git } from "../worktree";
import type { VerbResult } from "./status";

function refuse(stderr: string): VerbResult {
  return { exitCode: 1, stdout: "", stderr: `${stderr}\n` };
}

function readMeta(metaPath: string): { baseSha: string; repoRoot: string } | undefined {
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
  if (!existsSync(p.runDir)) return repo === undefined ? refuse(`no such run: ${name}`) : settleCleanedRun(name, repo);
  const phase = readPhase(p);
  const exited = phase?.phase === "exited";
  const dead = phase !== undefined && typeof phase.pid === "number" && !pidAlive(phase.pid);
  if (!exited && !dead) {
    return refuse(`run ${name}: a turn is still running; wait for the turn to end, or stop it, before clean`);
  }
  const meta = readMeta(p.meta);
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
  rmSync(p.runDir, { recursive: true, force: true });
  const removed = `removed ${p.runDir} base=${meta.baseSha} head=${head ?? "unknown"}\n`;
  const fate = settleBranch(meta.repoRoot, name);
  return { exitCode: 0, stdout: fate ? `${removed}${fate}\n` : removed, stderr: "" };
}

// A run cleaned before its work landed leaves its branch behind; --repo names the repository, since meta.json went with the run directory.
function settleCleanedRun(name: string, repo: string): VerbResult {
  const top = git(repo, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return refuse(`--repo ${repo} is not a git work tree`);
  const fate = settleBranch(top.stdout, name);
  if (!fate) return refuse(`no such run or branch: ${name}`);
  return { exitCode: 0, stdout: `${fate}\n`, stderr: "" };
}

// git branch -d judges ancestry, which a rebase or cherry-pick breaks; git cherry judges patches, so landed work reads as landed.
function settleBranch(repoRoot: string, name: string): string | undefined {
  const branch = `refs/heads/muster/${name}`;
  const tip = git(repoRoot, ["rev-parse", "--verify", "--quiet", `${branch}^{commit}`]);
  if (!tip.ok) return undefined;
  const short = `muster/${name}`;
  // update-ref -d, unlike git branch -d, would delete a branch some worktree has checked out.
  const worktrees = git(repoRoot, ["worktree", "list", "--porcelain"]);
  if (!worktrees.ok || worktrees.stdout.split("\n").includes(`branch ${branch}`)) {
    return `kept branch ${short}: it is checked out in a worktree of ${repoRoot}`;
  }
  const upstream = git(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const into = upstream.ok ? upstream.stdout : "HEAD";
  const cherry = git(repoRoot, ["cherry", "-v", "HEAD", tip.stdout]);
  if (!cherry.ok) return `kept branch ${short}: git cherry HEAD ${short} failed: ${cherry.stderr}`;
  const missing = cherry.stdout.split("\n").filter((l) => l.startsWith("+ ")).map((l) => l.slice(2));
  if (missing.length > 0) {
    return [`kept branch ${short}: ${missing.length} commit(s) not in ${into}:`, ...missing.map((c) => `  ${c}`)].join("\n");
  }
  const deleted = git(repoRoot, ["update-ref", "-d", branch, tip.stdout]);
  if (!deleted.ok) return `kept branch ${short}: deleting it failed: ${deleted.stderr}`;
  return `deleted branch ${short} (was ${tip.stdout}): every commit is in ${into}`;
}
