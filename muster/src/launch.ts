import { join } from "node:path";

export const ADAPTER_VERSION = "0.93.0";
export const ADAPTER_SPEC = `@agentclientprotocol/claude-agent-acp@${ADAPTER_VERSION}`;

const ENV_ALLOWLIST = new Set(["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TERM", "LANG", "TZ"]);

export const AGENTS = ["claude", "grok", "omp", "agy"] as const;
export type Agent = (typeof AGENTS)[number];

// The grok profile muster's fenced runs name; the user defines it in ~/.grok/sandbox.toml (see the skill's Confinement).
export const GROK_SANDBOX_PROFILE = "muster";

export class UsageError extends Error {
  override name = "UsageError";
}

export function isExactPin(spec: string): boolean {
  return /^(?:@[^/]+\/)?[^@/]+@\d+\.\d+\.\d+$/.test(spec);
}

// Where npm and bun install packages; bunx also keeps the package it runs there and runs it unverified.
export function installCacheEnv(cache: string): { npm_config_cache: string; BUN_INSTALL_CACHE_DIR: string } {
  return { npm_config_cache: join(cache, "npm"), BUN_INSTALL_CACHE_DIR: join(cache, "bun") };
}

// launchCache must be a directory the worker cannot write: the next turn's adapter runs from it outside the sandbox.
const AGENT_ARGV: Record<Agent, string[]> = {
  claude: ["bunx", ADAPTER_SPEC],
  grok: ["grok", "agent", "stdio"],
  omp: ["omp", "acp"],
  agy: ["agy", "acp"],
};

// omp and agy have no sandbox of their own that muster can drive, so a fenced run starts them under sandbox-exec.
export function seatbeltWrapped(agent: Agent): boolean {
  return agent === "omp" || agent === "agy";
}

// profilePath is where the caller writes seatbeltProfile's text before launch; it must lie where the worker cannot write.
export function buildAgentLaunch(
  env: Record<string, string | undefined>,
  launchCache: string,
  worker: { agent: Agent; fenced: boolean; cache?: string } = { agent: "claude", fenced: true },
): {
  argv: string[];
  env: Record<string, string>;
  profilePath?: string;
} {
  const agentArgv = parseAgentCmd(env.MUSTER_AGENT_CMD) ?? AGENT_ARGV[worker.agent];
  const profilePath = worker.fenced && seatbeltWrapped(worker.agent) ? join(launchCache, "sandbox.sb") : undefined;
  const argv = profilePath ? ["/usr/bin/sandbox-exec", "-f", profilePath, ...agentArgv] : agentArgv;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || !(ENV_ALLOWLIST.has(key) || key.startsWith("LC_"))) continue;
    out[key] = value;
  }
  out.CLAUDE_CODE_DISABLE_ADVISOR_TOOL = "1";
  out.CLAUDE_CODE_ENABLE_TODO_TOOLS = "1";
  // Only the Claude adapter is installed by bunx from the launch cache; any other agent is the worker itself, so
  // the tools it runs install into the run's cache, which its fence lets it write.
  const installCache = worker.agent === "claude" || !worker.cache ? launchCache : worker.cache;
  Object.assign(out, installCacheEnv(installCache));
  if (installCache !== launchCache) out.XDG_CACHE_HOME = installCache;
  // grok ignores the Claude adapter's sandbox option; its own profile is its fence.
  if (worker.agent === "grok") out.GROK_SANDBOX = worker.fenced ? GROK_SANDBOX_PROFILE : "off";
  return profilePath ? { argv, env: out, profilePath } : { argv, env: out };
}

function parseAgentCmd(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new UsageError("MUSTER_AGENT_CMD must be a JSON array of strings");
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((v) => typeof v === "string")) {
    throw new UsageError("MUSTER_AGENT_CMD must be a non-empty JSON array of strings");
  }
  return parsed as string[];
}
