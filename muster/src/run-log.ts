import { appendFileSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { readPhase, type RunPaths } from "./layout";
import { git } from "./worktree";

type Json = Record<string, unknown>;

// What every line says of its run; a value that is not known is null, never a missing key.
export type RunIdentity = { started: string | null; session: string | null; coordinatorSession: string | null; project: string | null };

// The main working tree of the repository `repo` belongs to, symlinks resolved as `repo` is, so a main checkout's project
// equals its repo. In a linked worktree git lists the main working tree first in `worktree list`; in the main working tree
// itself that listing names the git directory when .git is a symlink or lives elsewhere (--separate-git-dir), so there the
// top level is used. Null when it cannot be told: no such path, git failing, or a bare repository (marked bare in the list).
export function projectOf(repo: string | null): string | null {
  if (repo === null) return null;
  try {
    const dirs = git(repo, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]);
    if (!dirs.ok) return null;
    const [gitDir, commonDir] = dirs.stdout.split("\n");
    if (gitDir !== undefined && commonDir !== undefined && realpathSync(gitDir) === realpathSync(commonDir)) {
      const top = git(repo, ["rev-parse", "--show-toplevel"]);
      if (top.ok) return realpathSync(top.stdout);
    }
    const listed = git(repo, ["worktree", "list", "--porcelain"]);
    if (!listed.ok) return null;
    const first = listed.stdout.split("\n\n")[0]!.split("\n");
    const path = first.find((l) => l.startsWith("worktree "));
    if (path === undefined || first.includes("bare")) return null;
    return realpathSync(path.slice("worktree ".length));
  } catch {
    return null;
  }
}

function readObject(file: string): Json {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
  } catch {
    return {};
  }
}

export const str = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function readMeta(layout: RunPaths): Json {
  return readObject(layout.meta);
}

export function identityOf(meta: Json, phase: Json | undefined): RunIdentity {
  return {
    started: str(meta.started),
    session: str(phase?.sessionId), coordinatorSession: str(meta.coordinatorSession),
    project: projectOf(str(meta.repoRoot)),
  };
}

export function runIdentity(layout: RunPaths): RunIdentity {
  return identityOf(readMeta(layout), readPhase(layout));
}

// One O_APPEND write per line, so several muster processes can append at once. A failure costs the line and one
// warning; the verb's result, exit code and stdout are as without the log. build runs inside the guard too: a line
// that cannot be made is as lost as one that cannot be written.
export function appendLog(layout: RunPaths, event: string, build: () => Json): void {
  try {
    const record = { t: new Date().toISOString(), event, run: layout.name, ...build() };
    mkdirSync(dirname(layout.log), { recursive: true, mode: 0o700 });
    appendFileSync(layout.log, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch (e) {
    process.stderr.write(`muster: run log write failed: ${(e as Error).message}\n`);
  }
}
