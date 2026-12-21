import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dlopen, FFIType, ptr, read } from "bun:ffi";
import { readPhase, writePhase, type RunPaths } from "./layout";
import { pidAlive } from "./status";

// What every turn's agent runs under: see reaper.ts.
export const REAPER = join(import.meta.dir, "reaper.ts");

// The reaper gets this many kill graces after a SIGTERM before muster SIGKILLs it: one for the agent to end,
// then the rounds of its own reap.
export const REAPER_GRACES = 5;

export type Orphan = { pid: number; command: string };

// What the reaper writes once its turn's processes are gone, or with error when it could not look for them.
export type ReapResult = { orphans: Orphan[]; error?: string };

const PROC_PIDTBSDINFO = 3;
// struct proc_bsdinfo: pbi_status at 4, pbi_name at 64 (32 bytes).
const BSDINFO_SIZE = 136;
const SZOMB = 5;
const CTL_KERN = 1;
const KERN_ARGMAX = 8;
const KERN_PROCARGS2 = 49;
const POLL_MS = 20;
// SIGTERM, so a server can let go of its port and files; SIGKILL for what is left; SIGKILL again for what was
// forked while the first two were sent.
const SIGNALS: NodeJS.Signals[] = ["SIGTERM", "SIGKILL", "SIGKILL"];

export type LibProc = {
  listAllPids(buf: Int32Array): number;
  errno(): number;
  bsdInfo(pid: number, buf: Uint8Array): number;
  responsibleFor(pid: number): number;
  sysctl(mib: Int32Array, value: Uint8Array, size: BigUint64Array): number;
};

let libProc: LibProc | undefined;

// The responsible process is macOS's own record of which process a process runs on behalf of. A child inherits
// it from its parent at fork, keeps it through exec, setsid and being reparented, and only a process spawned with
// the disclaim attribute starts a new one. Any user may read it for their own processes, platform binaries too.
function openLibProc(): LibProc {
  const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
    proc_listallpids: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    proc_pidinfo: { args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    responsibility_get_pid_responsible_for_pid: { args: [FFIType.i32], returns: FFIType.i32 },
    sysctl: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
    __error: { args: [], returns: FFIType.ptr },
  });
  return {
    listAllPids: (buf) => symbols.proc_listallpids(ptr(buf), buf.byteLength),
    errno: () => read.i32(symbols.__error()!, 0),
    bsdInfo: (pid, buf) => symbols.proc_pidinfo(pid, PROC_PIDTBSDINFO, 0n, ptr(buf), buf.byteLength),
    responsibleFor: (pid) => symbols.responsibility_get_pid_responsible_for_pid(pid),
    sysctl: (mib, value, size) => symbols.sysctl(ptr(mib), mib.length, ptr(value), ptr(size), null, 0),
  };
}

export function lib(): LibProc {
  libProc ??= openLibProc();
  return libProc;
}

// The private libSystem symbols the reaper needs: one to disclaim, one to read who is responsible.
export const REAP_SYMBOLS = ["responsibility_spawnattrs_setdisclaim", "responsibility_get_pid_responsible_for_pid"];

// Why muster cannot reap here, or undefined when it can. A macOS that drops either private symbol must not fail
// every turn: the turn then runs as it did before muster reaped, and says its processes were not reaped.
export function missingReapSymbol(symbols: readonly string[] = REAP_SYMBOLS): string | undefined {
  if (process.platform !== "darwin") return `reaping needs macOS, not ${process.platform}`;
  for (const name of symbols) {
    try {
      dlopen("/usr/lib/libSystem.B.dylib", { [name]: { args: [], returns: FFIType.i32 } }).close();
    } catch (e) {
      return `${name} is missing from libSystem: ${(e as Error).message}`;
    }
  }
  return undefined;
}

export function responsibleFor(pid: number): number {
  return lib().responsibleFor(pid);
}

// proc_listallpids returns 0, not -1, when it fails (EPERM, say), and no process list is ever empty: either is an
// error, so the reap fails closed rather than finding nothing to end.
function allPids(libp: LibProc): Int32Array {
  for (let cap = 4096; ; cap *= 2) {
    const buf = new Int32Array(cap);
    const n = libp.listAllPids(buf);
    if (n <= 0) throw new Error(`proc_listallpids failed: returned ${n}, errno ${libp.errno()}`);
    if (n < cap) return buf.subarray(0, n);
  }
}

function argMax(libp: LibProc): number {
  const value = new Uint8Array(4);
  if (libp.sysctl(new Int32Array([CTL_KERN, KERN_ARGMAX]), value, new BigUint64Array([4n])) !== 0) return 1 << 20;
  return new DataView(value.buffer).getInt32(0, true);
}

// KERN_PROCARGS2 is argc, the executable path, NUL padding, then the arguments.
function commandOf(libp: LibProc, pid: number, name: string, buf: Uint8Array): string {
  const size = new BigUint64Array([BigInt(buf.byteLength)]);
  if (libp.sysctl(new Int32Array([CTL_KERN, KERN_PROCARGS2, pid]), buf, size) !== 0 || size[0] < 4n) return name;
  const argc = new DataView(buf.buffer, buf.byteOffset).getInt32(0, true);
  const parts = Buffer.from(buf.subarray(4, Number(size[0]))).toString("utf8").split("\0");
  let i = 1;
  while (i < parts.length && parts[i] === "") i++;
  return parts.slice(i, i + argc).join(" ") || name;
}

// The living processes, root aside, whose responsible process is root.
export function processesResponsibleTo(root: number, libp: LibProc = lib()): Orphan[] {
  const info = new Uint8Array(BSDINFO_SIZE);
  const view = new DataView(info.buffer);
  const found: { pid: number; name: string }[] = [];
  for (const pid of allPids(libp)) {
    if (pid <= 0 || pid === root || libp.responsibleFor(pid) !== root) continue;
    if (libp.bsdInfo(pid, info) !== BSDINFO_SIZE || view.getUint32(4, true) === SZOMB) continue;
    found.push({ pid, name: Buffer.from(info.subarray(64, 96)).toString("utf8").replace(/\0.*$/s, "") });
  }
  if (found.length === 0) return [];
  const buf = new Uint8Array(argMax(libp));
  return found.map(({ pid, name }) => ({ pid, command: commandOf(libp, pid, name, buf) }));
}

// Ends every process whose responsible process is root and returns the ones still alive after it. root must be
// its own responsible process: otherwise its responsible process is someone else's, the person's terminal say.
export function reapResponsibleTo(root: number, graceMs: number, libp: LibProc = lib()): Orphan[] {
  if (libp.responsibleFor(root) !== root) throw new Error(`${root} is not its own responsible process`);
  let found = processesResponsibleTo(root, libp);
  for (const signal of SIGNALS) {
    if (found.length === 0) break;
    for (const { pid } of found) {
      try {
        process.kill(pid, signal);
      } catch {
        // already gone
      }
    }
    const end = Date.now() + graceMs;
    do {
      Bun.sleepSync(POLL_MS);
      found = processesResponsibleTo(root, libp);
    } while (found.length > 0 && Date.now() < end);
  }
  return found;
}

export function reaperArgv(opts: { graceMs: number; result: string; cwd: string }, agentArgv: string[]): string[] {
  return [process.execPath, REAPER, "--disclaim", String(opts.graceMs), String(process.pid), opts.result, opts.cwd, ...agentArgv];
}

function readResult(path: string): ReapResult | undefined {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as Partial<ReapResult>;
    return Array.isArray(value.orphans) ? { orphans: value.orphans, ...(value.error ? { error: value.error } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

// Copies the reaper's result into phase.json: reaped once the turn's processes were looked for, orphans for those
// that outlived the kill, reapError when nothing could look for them. The run's state is not touched.
export function recordReap(layout: RunPaths): void {
  const result = readResult(layout.reap);
  const error = result ? result.error : "the reaper ended without reporting";
  writePhase(layout, {
    reaped: !error,
    orphans: result && result.orphans.length > 0 ? result.orphans : undefined,
    reapError: error,
  });
}

// A turn whose client died is still ending while its reaper runs: the reaper ends the agent and then what the
// turn started, which can take some kill graces. Until then the turn's processes may still change the clone.
export function reaperStillRunning(phase: Record<string, unknown> | undefined): boolean {
  return phase?.phase !== "exited" && typeof phase?.reaper === "number" && pidAlive(phase.reaper);
}

// A client that died mid-turn (muster crashed or was killed) never recorded its turn's reap. Its reaper saw it go,
// ended the agent and reaped on its own; the next verb on the run records what it found, or that it found nothing
// because it was killed too.
export function settleAbandonedTurn(layout: RunPaths): void {
  const phase = readPhase(layout);
  if (phase?.reaped !== false || phase.reapError !== undefined) return;
  if (phase.phase !== "exited" && typeof phase.pid === "number" && pidAlive(phase.pid)) return;
  if (existsSync(layout.reap)) {
    recordReap(layout);
    return;
  }
  // A client that died before it started the reaper started nothing.
  if (typeof phase.reaper !== "number") {
    writePhase(layout, { reaped: true });
    return;
  }
  if (pidAlive(phase.reaper)) return;
  // Without its reaper, what the turn started cannot be told from the person's own processes.
  writePhase(layout, { reapError: `the reaper was killed before it reported; look for leftovers with lsof +D ${layout.worktree}` });
}
