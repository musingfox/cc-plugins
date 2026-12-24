import { existsSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, relative, sep } from "node:path";

export class WorktreeError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
  ) {
    super(message);
    this.name = "WorktreeError";
  }
}

export interface WorkerWorktreeInput {
  repoRoot: string;
  baseRef: string;
  name: string;
  worktreePath: string;
}

export interface WorkerWorktree {
  worktree: string;
  branch: string;
  baseSha: string;
}

export function git(repoRoot: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(["git", "-C", repoRoot, ...args], { stdout: "pipe", stderr: "pipe" });
  return {
    ok: proc.exitCode === 0,
    stdout: proc.stdout.toString().trim(),
    stderr: proc.stderr.toString().trim(),
  };
}

function realpathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

// An absolute hooksPath inside the repository or its main checkout, at a directory baseSha tracks, becomes the path relative to that root,
// so the clone runs the hooks of its own branch rather than whatever the main checkout has now. Any other value is returned as it is.
function cloneHooksPath(repoRoot: string, baseSha: string, value: string): string {
  const expanded = value.startsWith("~/") ? `${process.env.HOME ?? homedir()}${value.slice(1)}` : value;
  if (!isAbsolute(expanded)) return value;
  const real = realpathOrUndefined(expanded);
  if (real === undefined) return value;
  const common = git(repoRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const roots = [repoRoot, ...(common.ok ? [dirname(common.stdout)] : [])];
  for (const root of roots) {
    const realRoot = realpathOrUndefined(root);
    if (realRoot === undefined || !real.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)) continue;
    const rel = relative(realRoot, real);
    if (git(repoRoot, ["cat-file", "-t", `${baseSha}:${rel}`]).stdout === "tree") return rel;
  }
  return value;
}

export function createWorkerWorktree(input: WorkerWorktreeInput): WorkerWorktree {
  const { repoRoot, baseRef, name, worktreePath } = input;
  const branch = `muster/${name}`;

  const base = git(repoRoot, ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`]);
  if (!base.ok) {
    throw new WorktreeError(`base ref not found: ${baseRef}`, base.stderr);
  }
  const baseSha = base.stdout;

  const existed = existsSync(worktreePath);
  const cloned = Bun.spawnSync(["git", "clone", "-q", "--no-hardlinks", "--no-checkout", repoRoot, worktreePath], {
    stdout: "pipe",
    stderr: "pipe",
  });
  // A clone does not copy the source's config; carry core.hooksPath over so the repository's hooks run on the worker's commits.
  // The worktree-level value wins; --worktree exits 128 when there are several worktrees and extensions.worktreeConfig is off, which counts as no value.
  let hooksPath = cloned.exitCode === 0 ? git(repoRoot, ["config", "--worktree", "--get", "core.hooksPath"]) : undefined;
  if (hooksPath && !hooksPath.ok) hooksPath = git(repoRoot, ["config", "--local", "--get", "core.hooksPath"]);
  // An absolute path to tracked hooks would otherwise run the main checkout's current hooks on the worker's commits, not its branch's.
  const hooked = hooksPath?.ok
    ? git(worktreePath, ["config", "--local", "core.hooksPath", cloneHooksPath(repoRoot, baseSha, hooksPath.stdout)])
    : undefined;
  const switched =
    cloned.exitCode === 0 && (hooked === undefined || hooked.ok)
      ? git(worktreePath, ["switch", "-q", "-c", branch, baseSha])
      : hooked;
  if (cloned.exitCode !== 0 || !switched?.ok) {
    if (!existed) rmSync(worktreePath, { recursive: true, force: true });
    const stderr = cloned.exitCode !== 0 ? cloned.stderr.toString().trim() : (switched?.stderr ?? "");
    throw new WorktreeError(`creating the clone for ${branch} failed: ${stderr}`, stderr);
  }

  return { worktree: realpathSync(worktreePath), branch, baseSha };
}

// The leading + is needed because the worker may rewrite its branch (amend, rebase).
// Fully qualified source and --no-tags: a tag the worker makes in the clone must neither be imported nor outrank the branch.
export function fetchBranchBack(input: {
  repoRoot: string;
  clone: string;
  branch: string;
}): { ok: true; sha: string } | { ok: false; error: string } {
  const { repoRoot, clone, branch } = input;
  const fetched = git(repoRoot, [
    "-c",
    "fetch.fsckObjects=true",
    "fetch",
    "-q",
    "--no-tags",
    "--no-recurse-submodules",
    clone,
    `+refs/heads/${branch}:refs/heads/${branch}`,
  ]);
  if (!fetched.ok) return { ok: false, error: fetched.stderr };
  const tip = git(repoRoot, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
  return tip.ok ? { ok: true, sha: tip.stdout } : { ok: false, error: tip.stderr };
}
