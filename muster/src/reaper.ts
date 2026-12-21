// The process every turn's agent runs under, the one muster spawns and signals. It first execs itself with the
// disclaim attribute, keeping its pid, so it becomes its own responsible process and every process the turn starts
// (the agent, its tools, a background job, a nohup, a double fork that called setsid) has it as theirs. It stays
// alive until the agent has ended, then ends every process still responsible to it and writes what outlived that.
// It also ends the agent when muster's client is gone, so a crashed client leaves nothing running.
//
// argv: --disclaim|--held GRACE_MS CLIENT_PID RESULT_PATH AGENT_CWD AGENT_ARGV...
// muster starts it outside the worktree, so a bunfig.toml or .env the worker wrote there does not configure it.
import { openSync } from "node:fs";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { writeAtomic } from "./layout";
import { reapResponsibleTo, responsibleFor, type ReapResult } from "./reap";

const [mode, grace, clientArg, result, cwd, ...agentArgv] = process.argv.slice(2);
const graceMs = Number(grace);
const clientPid = Number(clientArg);
const PARENT_POLL_MS = 500;

const POSIX_SPAWN_SETSIGDEF = 0x04;
const POSIX_SPAWN_SETSIGMASK = 0x08;
const POSIX_SPAWN_SETEXEC = 0x40;
const POSIX_SPAWN_CLOEXEC_DEFAULT = 0x4000;

const libc = () =>
  dlopen("/usr/lib/libSystem.B.dylib", {
    posix_spawnattr_init: { args: [FFIType.ptr], returns: FFIType.i32 },
    posix_spawnattr_setflags: { args: [FFIType.ptr, FFIType.i16], returns: FFIType.i32 },
    posix_spawnattr_setsigdefault: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    posix_spawnattr_setsigmask: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    posix_spawn_file_actions_init: { args: [FFIType.ptr], returns: FFIType.i32 },
    posix_spawn_file_actions_addinherit_np: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    responsibility_spawnattrs_setdisclaim: { args: [FFIType.ptr, FFIType.bool], returns: FFIType.i32 },
    posix_spawn: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    dup2: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  }).symbols;

function fail(message: string): never {
  process.stderr.write(`muster reaper: ${message}\n`);
  try {
    writeAtomic(result, JSON.stringify({ orphans: [], error: message } satisfies ReapResult));
  } catch {
    // muster records that the reaper did not report
  }
  process.exit(127);
}

// Replaces this process with argv, keeping its pid and its stdin, stdout and stderr, and disclaiming responsibility.
function execDisclaimed(argv: string[]): never {
  let s: ReturnType<typeof libc>;
  try {
    s = libc();
  } catch (e) {
    fail(`cannot load posix_spawn and the disclaim attribute: ${(e as Error).message}`);
  }
  // ptr() hands C a bare address, which keeps nothing alive: every buffer whose address C reads is held here until
  // posix_spawn has returned, so the collector cannot free one while a later allocation runs.
  const keep: ArrayBufferView[] = [];
  const pin = <T extends ArrayBufferView>(b: T): T => {
    keep.push(b);
    return b;
  };
  const cString = (text: string) => pin(Buffer.from(`${text}\0`));
  const cArray = (items: string[]) => {
    const out = pin(new BigUint64Array(items.length + 1));
    items.forEach((item, i) => {
      out[i] = BigInt(ptr(cString(item)));
    });
    return out;
  };
  const attr = pin(new BigUint64Array(1));
  const actions = pin(new BigUint64Array(1));
  const check = (what: string, rc: number) => {
    if (rc !== 0) fail(`${what} failed: errno ${rc}`);
  };
  check("posix_spawnattr_init", s.posix_spawnattr_init(ptr(attr)));
  check("posix_spawn_file_actions_init", s.posix_spawn_file_actions_init(ptr(actions)));
  for (const fd of [0, 1, 2]) check("addinherit", s.posix_spawn_file_actions_addinherit_np(ptr(actions), fd));
  check("setsigdefault", s.posix_spawnattr_setsigdefault(ptr(attr), ptr(pin(new Uint32Array([0xffffffff])))));
  check("setsigmask", s.posix_spawnattr_setsigmask(ptr(attr), ptr(pin(new Uint32Array([0])))));
  const flags = POSIX_SPAWN_SETEXEC | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_CLOEXEC_DEFAULT;
  check("setflags", s.posix_spawnattr_setflags(ptr(attr), flags));
  check("setdisclaim", s.responsibility_spawnattrs_setdisclaim(ptr(attr), true));
  const path = cString(argv[0]);
  const argvArray = cArray(argv);
  const envArray = cArray(Object.entries(process.env).map(([k, v]) => `${k}=${v}`));
  const pid = pin(new Int32Array(1));
  const rc = s.posix_spawn(ptr(pid), ptr(path), ptr(actions), ptr(attr), ptr(argvArray), ptr(envArray));
  fail(`exec of ${argv[0]} failed: errno ${rc} (${keep.length} buffers held)`);
}

if (mode === "--disclaim") {
  execDisclaimed([process.execPath, process.argv[1], "--held", grace, clientArg, result, cwd, ...agentArgv]);
}
if (mode !== "--held" || !(graceMs > 0) || !(clientPid > 0) || agentArgv.length === 0) fail(`usage: reaper.ts --disclaim GRACE_MS CLIENT_PID RESULT CWD ARGV...`);
// The handlers are installed before the agent exists: a stop that lands while the agent starts ends it as soon as
// it does, instead of killing the reaper and leaving the agent running.
let agent: ReturnType<typeof Bun.spawn> | undefined;
let ending = false;
let killTimer: ReturnType<typeof setTimeout> | undefined;
const endAgent = () => {
  if (ending) return;
  ending = true;
  if (!agent) return;
  agent.kill("SIGTERM");
  killTimer = setTimeout(() => agent?.kill("SIGKILL"), graceMs);
};
const SIGNALS: NodeJS.Signals[] = ["SIGTERM", "SIGINT", "SIGHUP"];
for (const signal of SIGNALS) process.on(signal, endAgent);

// Reaping by a responsible process that is not this one would end the person's processes.
try {
  if (responsibleFor(process.pid) !== process.pid) fail("the reaper is not its own responsible process");
} catch (e) {
  fail(`cannot read the responsible process: ${(e as Error).message}`);
}

try {
  agent = Bun.spawn(agentArgv, { cwd, env: process.env, stdio: ["inherit", "inherit", "inherit"] });
} catch (e) {
  fail(`failed to launch ${agentArgv[0]}: ${(e as Error).message}`);
}
// A signal that came before the spawn ends the agent now that there is one.
if (ending) {
  ending = false;
  endAgent();
}
// muster's pipes are the agent's alone: its stdout reaches end of file when the agent exits.
const devNull = openSync("/dev/null", "r+");
libc().dup2(devNull, 0);
libc().dup2(devNull, 1);

// The client is the reaper's parent while it lives; a reaper whose parent is anyone else was orphaned, perhaps
// before it got here, and the first check says so.
const clientGone = () => process.ppid !== clientPid;
if (clientGone()) endAgent();
const parentWatch = setInterval(() => {
  if (clientGone()) endAgent();
}, PARENT_POLL_MS);

await agent.exited;
clearTimeout(killTimer);
clearInterval(parentWatch);

let outcome: ReapResult;
try {
  outcome = { orphans: reapResponsibleTo(process.pid, graceMs) };
} catch (e) {
  outcome = { orphans: [], error: (e as Error).message };
}
try {
  // A verb that settles a crashed turn may read the file at any moment: it sees no file or a whole one.
  writeAtomic(result, JSON.stringify(outcome));
} catch (e) {
  process.stderr.write(`muster reaper: cannot write ${result}: ${(e as Error).message}\n`);
}

// muster reads the agent's end from this process's: the same exit code, or the same signal.
for (const signal of SIGNALS) process.removeAllListeners(signal);
if (agent.signalCode) process.kill(process.pid, agent.signalCode);
process.exit(agent.exitCode ?? 1);
