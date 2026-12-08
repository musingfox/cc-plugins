import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { readPhase, type RunPaths } from "./layout";

type Json = Record<string, unknown>;

// What every line says of its run; a value that is not known is null, never a missing key.
export type RunIdentity = { started: string | null; session: string | null; coordinatorSession: string | null };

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
  return { started: str(meta.started), session: str(phase?.sessionId), coordinatorSession: str(meta.coordinatorSession) };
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
