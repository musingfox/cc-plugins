import { join } from "node:path";
import type { Agent } from "./launch";
import { CREDENTIAL_STORES } from "./credential-stores";

// Home-relative paths each wrapped agent was seen writing in a turn (2026-12-14, omp 19.6.1, agy 1.5.30): its
// sessions, logs, databases and caches. Its settings, hooks, plugins and MCP config sit outside these, except the
// files in PROTECTED, so a worker cannot plant what the person's own sessions of that agent would load.
const AGENT_WRITES: Partial<Record<Agent, string[]>> = {
  omp: [".omp/agent", ".omp/run", ".omp/logs", ".omp/cache"],
  agy: [".gemini/antigravity-cli"],
};
const PROTECTED: Partial<Record<Agent, string[]>> = {
  omp: [".omp/agent/config.yml", ".omp/agent/extensions"],
  agy: [".gemini/antigravity-cli/settings.json", ".gemini/antigravity-cli/keybindings.json"],
};
// The sockets a worker reaches besides its agent's own: DNS lookups and syslog.
const SYSTEM_SOCKETS = ["/private/var/run/mDNSResponder", "/private/var/run/syslog"];

const quote = (path: string) => JSON.stringify(path.replace(/\/+$/, ""));
const subpaths = (paths: string[]) => paths.map((p) => `(subpath ${quote(p)})`).join(" ");

// A Seatbelt profile for an omp or agy worker. Writes: the worktree, the run's cache, the per-user temp and cache
// dirs, and the agent's own state (AGENT_WRITES). Nothing under the muster base directory but the worktree and the
// cache, so not another run, the run's own phase or question files, or the launch dir holding this profile.
// Preferences are not writable either: cfprefsd would write them for the worker. Reads: everything but the
// credential stores. Unix sockets: only the agent's own and SYSTEM_SOCKETS, which keeps a worker off a Docker
// daemon's socket. TCP is left open; Seatbelt cannot filter by host. Paths must be canonical: SBPL matches
// /private/var, not /var.
export function seatbeltProfile(opts: {
  agent: Agent;
  home: string;
  musterBase: string;
  worktree: string;
  cache: string;
  userTemp?: string;
  userCache?: string;
}): string {
  const inHome = (paths: string[] | undefined) => (paths ?? []).map((p) => join(opts.home, p));
  const writable = [opts.userTemp, opts.userCache, ...inHome(AGENT_WRITES[opts.agent])].filter(
    (p): p is string => typeof p === "string" && p !== "",
  );
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* (literal "/dev/null") (literal "/dev/ptmx") (regex #"^/dev/tty") (regex #"^/dev/fd/") ${subpaths(writable)})`,
    `(deny file-write* (subpath ${quote(opts.musterBase)}) ${subpaths(inHome(PROTECTED[opts.agent]))})`,
    `(allow file-write* ${subpaths([opts.worktree, opts.cache])})`,
    `(deny file-read* file-write* ${subpaths(CREDENTIAL_STORES.map((p) => join(opts.home, p)))})`,
    "(deny user-preference-write)",
    "(deny network-outbound (remote unix-socket))",
    `(allow network-outbound (remote unix-socket ${[...SYSTEM_SOCKETS.map((p) => `(path-literal ${quote(p)})`), ...inHome(AGENT_WRITES[opts.agent]).map((p) => `(subpath ${quote(p)})`)].join(" ")}))`,
    "",
  ].join("\n");
}
