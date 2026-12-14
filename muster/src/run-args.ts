import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, sep } from "node:path";
import { Env, UsageError, runPaths } from "./layout";
import { AGENTS, type Agent } from "./launch";
import { InvalidAllowHost, darwinUserTempDir, resolveAllowedHosts } from "./sandbox";

export interface DispatchRequest {
  name: string;
  model: string;
  effort?: string;
  issue?: string;
  repoRoot: string;
  baseRef: string;
  ticket: string;
  fenced: boolean;
  agent: Agent;
}

const VALUE_FLAGS = new Set(["--name", "--model", "--effort", "--repo", "--base", "--ticket", "--ticket-file", "--issue", "--agent"]);

function parseFlags(args: string[]): { flags: Map<string, string>; fenced: boolean } {
  const flags = new Map<string, string>();
  let fenced = true;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--unfenced") {
      fenced = false;
      continue;
    }
    if (!VALUE_FLAGS.has(flag)) throw new UsageError(`unknown argument "${flag}"`);
    if (args[i + 1] === undefined) throw new UsageError(`${flag} needs a value`);
    flags.set(flag, args[++i]);
  }
  return { flags, fenced };
}

function gitWorkTree(repo: string): string {
  const refuse = () => new UsageError(`--repo "${repo}" is not a git work tree`);
  let root: string;
  try {
    root = realpathSync(repo);
  } catch {
    throw refuse();
  }
  const inside = spawnSync("git", ["-C", root, "rev-parse", "--is-inside-work-tree"], { encoding: "utf8" });
  if (inside.status !== 0 || inside.stdout.trim() !== "true") throw refuse();
  return root;
}

// A fenced worker's sandbox leaves the system temp directories writable, so a repo or run directory there is not
// fenced; an --unfenced run has no sandbox to leave open and accepts them.
function realpathOfExisting(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : realpathOfExisting(parent);
  }
}

function refuseUnderTemp(label: string, path: string, env: Env): void {
  const real = realpathOfExisting(path);
  // The per-user temp dir is writable by the sandbox even when TMPDIR points elsewhere (sandbox.ts allowWrite).
  for (const root of ["/tmp", "/private/tmp", env.TMPDIR, darwinUserTempDir()]) {
    if (!root) continue;
    const realRoot = realpathOfExisting(root);
    if (real === realRoot || real.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)) {
      throw new UsageError(`${label} "${path}" is under the temp directory ${realRoot}, which the worker's sandbox can write; use a path elsewhere`);
    }
  }
}

function resolvesToCommit(repoRoot: string, ref: string): boolean {
  const r = spawnSync("git", ["-C", repoRoot, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    stdio: "ignore",
  });
  return r.status === 0;
}

function branchExists(repoRoot: string, branch: string): boolean {
  const r = spawnSync("git", ["-C", repoRoot, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`], {
    stdio: "ignore",
  });
  return r.status === 0;
}

function ticketText(flags: Map<string, string>): string {
  const ticket = flags.get("--ticket");
  const file = flags.get("--ticket-file");
  if (ticket !== undefined && file !== undefined) {
    throw new UsageError("give either --ticket or --ticket-file, not both");
  }
  let text: string;
  if (file !== undefined) {
    try {
      text = readFileSync(file, "utf8");
    } catch {
      throw new UsageError(`--ticket-file "${file}" cannot be read`);
    }
  } else if (ticket !== undefined) {
    text = ticket;
  } else {
    throw new UsageError("one of --ticket or --ticket-file is required");
  }
  if (text.trim() === "") throw new UsageError("ticket is empty");
  return text;
}

export type RunEnv = Env & { MUSTER_ALLOW_HOSTS?: string };

export function parseRunArgs(
  argv: string[],
  env: RunEnv = { MUSTER_HOME: process.env.MUSTER_HOME, HOME: process.env.HOME ?? "", TMPDIR: process.env.TMPDIR, MUSTER_ALLOW_HOSTS: process.env.MUSTER_ALLOW_HOSTS },
): DispatchRequest {
  const { flags, fenced } = parseFlags(argv[0] === "run" ? argv.slice(1) : argv);
  try {
    resolveAllowedHosts(env);
  } catch (e) {
    if (e instanceof InvalidAllowHost) throw new UsageError(`MUSTER_ALLOW_HOSTS: ${e.message}`);
    throw e;
  }

  const name = flags.get("--name");
  if (!name) throw new UsageError("--name is required");
  const paths = runPaths(name, env);
  if (fenced) refuseUnderTemp("MUSTER_HOME", paths.runDir, env);
  if (existsSync(paths.runDir)) throw new UsageError(`run "${name}" already exists at ${paths.runDir}`);

  const model = flags.get("--model");
  if (model === undefined || model === "") throw new UsageError("--model is required and must name a specific model");
  if (model === "default") throw new UsageError('--model "default" is not allowed; name a specific model');

  const effort = flags.get("--effort");
  if (effort === "") throw new UsageError("--effort needs a value");

  const repo = flags.get("--repo");
  if (!repo) throw new UsageError("--repo is required");
  const repoRoot = gitWorkTree(repo);
  if (fenced) refuseUnderTemp("--repo", repoRoot, env);

  const baseRef = flags.get("--base") ?? "HEAD";
  if (!resolvesToCommit(repoRoot, baseRef)) throw new UsageError(`unknown base ref "${baseRef}"`);

  if (branchExists(repoRoot, `muster/${name}`)) {
    throw new UsageError(`branch muster/${name} already exists in ${repoRoot}; pick another name`);
  }

  const issue = flags.get("--issue");
  if (issue !== undefined && (issue.trim() === "" || /[\u0000-\u001f\u007f-\u009f]/.test(issue))) {
    throw new UsageError("--issue needs a single-line value without control characters");
  }

  const agent = flags.get("--agent") ?? "claude";
  if (!(AGENTS as readonly string[]).includes(agent)) throw new UsageError(`--agent must be one of ${AGENTS.join(", ")}`);

  const request = { name, model, repoRoot, baseRef, ticket: ticketText(flags), fenced, agent: agent as Agent };
  return { ...request, ...(effort === undefined ? {} : { effort }), ...(issue === undefined ? {} : { issue }) };
}
