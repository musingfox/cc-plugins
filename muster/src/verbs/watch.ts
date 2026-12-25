import { existsSync } from "node:fs";
import { type Env, readPhase, runPaths, UsageError } from "../layout";
import { reaperStillRunning, settleAbandonedTurn } from "../reap";
import { readStatus, renderStatus, type RunState } from "../status";
import type { VerbResult } from "./status";

const TERMINAL: ReadonlySet<RunState> = new Set<RunState>([
  "question",
  "idle",
  "done",
  "blocked",
  "malformed",
  "dead",
]);

// WHY: `run` creates the run directory and meta.json only after it clones the repository, so a `watch` started
// in the same message as `run` can look before either exists; it waits this long instead of failing at once.
const META_WAIT_MS = 30_000;

export interface WatchOptions {
  intervalMs?: number;
  metaWaitMs?: number;
  write: (line: string) => void;
}

export async function watchVerb(name: string, env: Env, opts: WatchOptions): Promise<VerbResult> {
  const p = runPaths(name, env);
  const intervalMs = opts.intervalMs ?? 2000;
  const deadline = Date.now() + (opts.metaWaitMs ?? META_WAIT_MS);
  while (!existsSync(p.meta) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(intervalMs, 100)));
  }
  if (!existsSync(p.meta)) {
    return { exitCode: 1, stdout: "", stderr: `no such run: ${name}\n` };
  }
  let last: string | undefined;
  for (;;) {
    settleAbandonedTurn(p);
    const status = readStatus(p.runDir);
    const line = renderStatus(status);
    if (line !== last) {
      opts.write(line);
      last = line;
    }
    // A dead client whose reaper still ends the turn is not done yet: watch waits for the reaper too.
    const ending = status.state === "dead" && reaperStillRunning(readPhase(p));
    if (TERMINAL.has(status.state) && !ending) return { exitCode: 0, stdout: "", stderr: "" };
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

// WHY: setTimeout treats NaN and 0 as no wait, and fires after about 1 ms above this limit, so either would
// turn watch into a busy loop that re-reads the run directory.
const MAX_INTERVAL_MS = 2147483647;

function parseIntervalMs(raw: string | undefined): number {
  const n = raw === undefined ? NaN : Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_INTERVAL_MS) {
    throw new UsageError(`--interval-ms must be a positive number of at most ${MAX_INTERVAL_MS}, got "${raw ?? ""}"`);
  }
  return n;
}

export function watchMain(argv: string[], env: Env, write: (line: string) => void): Promise<VerbResult> {
  const [name = "", ...rest] = argv;
  const flag = rest.indexOf("--interval-ms");
  const intervalMs = flag === -1 ? undefined : parseIntervalMs(rest[flag + 1]);
  return watchVerb(name, env, { intervalMs, write });
}
