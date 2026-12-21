import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Agent } from "./launch";
import { CREDENTIAL_STORES } from "./credential-stores";

// Closed by default: Codex's base policy and macOS platform defaults, vendored unchanged. Starting open and denying
// leaked through every system service that reads for the caller (the clipboard, other processes' arguments and
// environment, keychain, Spotlight, Apple Events); a closed base needs each of those named to reach it.
const BASE = readFileSync(join(import.meta.dir, "seatbelt-base.sbpl"), "utf8");

// Home-relative paths each wrapped agent was seen writing in a turn (2026-12-14, omp 19.6.1, agy 1.5.30): its
// sessions, logs, databases and caches. Its settings sit outside these, except the files in PROTECTED.
const AGENT_WRITES: Partial<Record<Agent, string[]>> = {
  omp: [".omp/agent", ".omp/run", ".omp/logs", ".omp/cache"],
  agy: [".gemini/antigravity-cli"],
};
const PROTECTED: Partial<Record<Agent, string[]>> = {
  omp: [".omp/agent/config.yml", ".omp/agent/extensions"],
  agy: [".gemini/antigravity-cli/settings.json", ".gemini/antigravity-cli/keybindings.json"],
};
// Home-relative paths each wrapped agent reads besides its state: where its login, settings, plugins and models live.
// agy's sits in ~/.gemini beside other Google tools' logins and history, which it does not read.
const AGENT_READS: Partial<Record<Agent, string[]>> = {
  omp: [".omp"],
  agy: [".gemini/antigravity-cli"],
};
// Inside an agent's home, what the agent does not need for an ACP turn: browser profiles with their cookies, and
// connections to other hosts.
const AGENT_HIDDEN: Partial<Record<Agent, string[]>> = {
  omp: [".omp/browser-profiles", ".omp/puppeteer", ".omp/ssh-control", ".omp/remote-host", ".omp/browser-relay"],
};
// Home-relative files and trees any worker reads: git's own config, without which commits have no author; the
// runtimes its commands start from the home (bun, and node through fnm); and ~/.agents, the skills and hook scripts
// agents share, which agy's hooks run from.
const SHARED_READS = [".gitconfig", ".config/git/config", ".config/git/ignore", ".bun", ".local/share/fnm", ".agents"];
// Outside the home, the trees a worker's tools run from beyond the base's system paths: Homebrew's packages and the
// command line tools git and python resolve to, and the OpenSSL configuration directory node reads at startup (it
// exits with "OpenSSL configuration error" when the read is refused).
const SYSTEM_READS = ["/opt/homebrew", "/usr/local", "/Library/Developer/CommandLineTools", "/private/var/select", "/System/Library/OpenSSL"];
// Places a search-path entry may not open: they hold other sessions' scratch files and other volumes.
const NEVER_READ = ["/Volumes", "/private/tmp"];
// Git files that would point the clone's config, hooks or objects elsewhere, beside .git/config itself.
const GIT_REDIRECTS = ["config", "commondir", "config.worktree", "objects/info/alternates", "objects/info/http-alternates"];
// Mach services for outbound HTTPS: DNS and network configuration, and certificate trust. Codex's network fragment
// also names com.apple.SecurityServer, the keychain's front door; TLS works without it.
const NETWORK_SERVICES = [
  "com.apple.bsd.dirhelper",
  "com.apple.system.opendirectoryd.membership",
  "com.apple.networkd",
  "com.apple.ocspd",
  "com.apple.trustd.agent",
  "com.apple.TrustEvaluationAgent",
  "com.apple.SystemConfiguration.DNSConfiguration",
  "com.apple.SystemConfiguration.configd",
];
// The sockets a worker reaches besides its agent's own: DNS lookups and syslog.
const SYSTEM_SOCKETS = ["/private/var/run/mDNSResponder", "/private/var/run/syslog"];

// The directories a worker of this agent writes, so a caller can drop search-path entries inside them before
// resolving symlinks the worker could have planted there.
export function workerWrites(agent: Agent, home: string, userTemp?: string): string[] {
  return [userTemp, ...(AGENT_WRITES[agent] ?? []).map((p) => join(home, p))].filter((p): p is string => typeof p === "string" && p !== "");
}

const quote = (path: string) => JSON.stringify(path.replace(/\/+$/, ""));
const subpaths = (paths: string[]) => paths.map((p) => `(subpath ${quote(p)})`).join(" ");
const literals = (paths: string[]) => paths.map((p) => `(literal ${quote(p)})`).join(" ");
const within = (path: string, dir: string) => `${path.replace(/\/+$/, "")}/`.startsWith(`${dir.replace(/\/+$/, "")}/`);

// A Seatbelt profile for an omp or agy worker, closed by default.
// Reads: the system (BASE and SYSTEM_READS); under the home only the worktree, the run's cache, the agent's home,
// SHARED_READS and the directories in `readable` (the command search path and git's global hooks); nothing in the
// muster base but the run's worktree and cache. Stat stays open everywhere, so paths resolve.
// Writes: the worktree, the run's cache, the per-user temp dir and the agent's state (AGENT_WRITES), but not the
// worktree's git redirects or hooks, the files in PROTECTED, or anything else in the muster base. The worktree, the
// cache and the directories holding protected files are pinned: renaming a directory is checked against its own
// path only, so moving one aside, editing inside and moving it back would get past the rules on what it holds.
// Network: any TCP or UDP host (Seatbelt cannot filter by host); unix sockets only the agent's own, DNS and syslog.
// Process info: only its own sandbox, so not another process's arguments or environment.
// Paths must be canonical: SBPL matches /private/var, not /var.
export function seatbeltProfile(opts: {
  agent: Agent;
  home: string;
  musterBase: string;
  worktree: string;
  cache: string;
  userTemp?: string;
  readable?: string[];
}): string {
  const inHome = (paths: string[] | undefined) => (paths ?? []).map((p) => join(opts.home, p));
  const agentWrites = inHome(AGENT_WRITES[opts.agent]);
  const writable = workerWrites(opts.agent, opts.home, opts.userTemp);
  // A search-path entry that holds the home, the muster base or a never-read root would open it; one inside a
  // writable directory could be swapped for a symlink before the next turn.
  const searchDirs = (opts.readable ?? []).filter(
    (p) =>
      p.startsWith("/") &&
      !within(opts.home, p) &&
      ![opts.musterBase, ...NEVER_READ].some((d) => within(d, p) || within(p, d)) &&
      !writable.some((w) => within(p, w)),
  );
  const git = join(opts.worktree, ".git");
  // Renaming a directory is checked against its own path only: every directory the worker writes, and those that
  // hold what it may not write, are pinned so it cannot be moved aside, edited and moved back, or swapped for a link.
  const pinned = [
    ...writable,
    opts.worktree,
    opts.cache,
    git,
    join(git, "objects"),
    join(git, "objects", "info"),
    ...GIT_REDIRECTS.map((f) => join(git, f)),
    ...inHome([...new Set((PROTECTED[opts.agent] ?? []).map((p) => dirname(p)))]),
  ];
  return [
    BASE,
    "; muster",
    "(allow file-read-metadata)",
    `(allow file-read* ${subpaths([...SYSTEM_READS, ...inHome(AGENT_READS[opts.agent]), ...inHome(SHARED_READS), ...searchDirs, ...writable])})`,
    ...(AGENT_HIDDEN[opts.agent] ? [`(deny file-read* file-write* ${subpaths(inHome(AGENT_HIDDEN[opts.agent]))})`] : []),
    `(deny file-read* (subpath ${quote(opts.musterBase)}))`,
    `(allow file-read* ${subpaths([opts.worktree, opts.cache])})`,
    `(allow file-write* ${subpaths(writable)})`,
    `(deny file-write* (subpath ${quote(opts.musterBase)}) ${subpaths(inHome(PROTECTED[opts.agent]))})`,
    `(allow file-write* ${subpaths([opts.worktree, opts.cache])})`,
    `(deny file-write* ${literals(pinned)} (subpath ${quote(join(git, "hooks"))}))`,
    // git outside the fence follows a symlink in .git, such as one standing in for a ref or the object store.
    `(deny file-write-create (require-all (subpath ${quote(git)}) (vnode-type SYMLINK)))`,
    // The base also opens /dev/tty, the person's own terminal when muster runs from one.
    '(deny file-read* file-write* file-ioctl (literal "/dev/tty"))',
    // The base opens every terminal device; only a pty the worker opened itself carries the extension.
    '(deny file-read* file-write* file-ioctl (regex #"^/dev/ttys[0-9]+$"))',
    '(allow file-read* file-write* file-ioctl (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))',
    // The base opens /private/var/db, which holds every process's unified log.
    '(deny file-read* (subpath "/private/var/db/diagnostics") (subpath "/private/var/db/uuidtext"))',
    `(deny file-read* file-write* ${subpaths(CREDENTIAL_STORES.map((p) => join(opts.home, p)))})`,
    "(allow network-outbound (remote ip))",
    // Services on this machine listen on localhost and act with the person's rights.
    '(deny network-outbound (remote ip "localhost:*"))',
    "(allow network-bind network-inbound (local ip))",
    `(allow network-outbound (remote unix-socket ${[...SYSTEM_SOCKETS.map((p) => `(path-literal ${quote(p)})`), ...agentWrites.map((p) => `(subpath ${quote(p)})`)].join(" ")}))`,
    `(allow network-bind (local unix-socket ${agentWrites.map((p) => `(subpath ${quote(p)})`).join(" ")}))`,
    "(allow system-socket)",
    `(allow mach-lookup ${NETWORK_SERVICES.map((s) => `(global-name ${quote(s)})`).join(" ")})`,
    '(allow sysctl-read (sysctl-name-regex #"^net.routetable"))',
    "(deny process-info*)",
    "(allow process-info* (target self))",
    "(allow process-info* (target same-sandbox))",
    "",
  ].join("\n");
}
