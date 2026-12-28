import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { readReport } from "./report";

export type RunState =
  | "starting"
  | "running"
  | "question"
  | "idle"
  | "done"
  | "blocked"
  | "malformed"
  | "dead";

export interface StatusLine {
  name: string;
  state: RunState;
  question?: number;
  paths?: string[];
  report?: string;
  stop?: string;
  fetchError?: string;
  // Entries of git status --porcelain left uncommitted in the clone when the branch was fetched back.
  uncommitted?: number;
  head?: string;
  models?: string[];
  deps?: { copied: number; total: number };
  reason?: string;
  exitReason?: string;
  exitDetail?: string;
  session?: string;
  // Processes the turn started that outlived muster's kill, which phase.json names; unknown when nothing could look.
  orphans?: number | "unknown";
}

type Json = Record<string, unknown>;

function readObject(file: string): Json | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Json)
      : undefined;
  } catch {
    return undefined;
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function depCounts(value: unknown): { copied: number; total: number } | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries = value.filter(
    (v): v is Json => typeof v === "object" && v !== null && !Array.isArray(v),
  );
  return { copied: entries.filter((e) => e.outcome === "copied").length, total: entries.length };
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function pendingQuestion(runDir: string): { n: number; paths: string[] } | undefined {
  const unanswered = readdirSync(runDir)
    .map((file) => /^QUESTION-(\d+)\.json$/.exec(file))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
    .filter((n) => !existsSync(join(runDir, `ANSWER-${n}.json`)))
    .sort((a, b) => a - b);
  if (unanswered.length === 0) return undefined;
  const n = unanswered[0];
  const question = readObject(join(runDir, `QUESTION-${n}.json`));
  return { n, paths: strings(question?.paths) };
}

function classify(runDir: string, name: string): StatusLine {
  const reportPath = resolve(runDir, "REPORT.md");
  const report = readReport(reportPath);
  const phase = readObject(join(runDir, "phase.json"));

  // A stopped or blocked run no longer waits on its question, so the question must not mask the stop.
  // Likewise a client that died while waiting cannot resume after an answer; let the pid check below say dead.
  const clientGone = typeof phase?.pid === "number" && !pidAlive(phase.pid);
  if (report.kind !== "blocked" && phase?.phase !== "exited" && !clientGone) {
    const question = pendingQuestion(runDir);
    if (question) {
      return { name, state: "question", question: question.n, paths: question.paths };
    }
  }

  // The report can land before the turn ends; the branch is in the user's repo only once the fetch-back is recorded.
  if (report.kind !== "none" && phase?.fetched === true) {
    const fetchError = typeof phase.fetchError === "string" ? phase.fetchError : undefined;
    const head = typeof phase.head === "string" ? phase.head : undefined;
    const uncommitted = typeof phase.uncommitted === "number" && phase.uncommitted > 0 ? phase.uncommitted : undefined;
    if (report.kind === "done") return { name, state: "done", report: reportPath, head, uncommitted, fetchError };
    if (report.kind === "blocked") {
      const reason = report.body.trim().replace(/\s*\n\s*/g, " ");
      return { name, state: "blocked", report: reportPath, reason, uncommitted, fetchError };
    }
    return { name, state: "malformed", uncommitted, fetchError };
  }

  if (!phase) return { name, state: "dead", reason: "phase-unreadable" };

  const phaseName = phase.phase;
  if (phaseName !== "exited" && typeof phase.pid === "number" && !pidAlive(phase.pid)) {
    return { name, state: "dead" };
  }
  // "question" is the window between a worker asking and resuming after ANSWER-n.json.
  if (phaseName === "question") return { name, state: "running" };
  if (phaseName === "starting" || phaseName === "running") return { name, state: phaseName };
  // A client that exited with no report to show leaves the run waiting for a follow-up.
  if (phaseName === "exited") {
    const stop = typeof phase.stopReason === "string" ? phase.stopReason : undefined;
    return { name, state: "idle", stop };
  }
  return { name, state: "dead", reason: "phase-unreadable" };
}

export function readStatus(runDir: string): StatusLine {
  const name = basename(runDir);
  const phase = readObject(join(runDir, "phase.json"));
  const models = strings(phase?.models);
  const deps = depCounts(phase?.deps);
  const line = classify(runDir, name);
  const withModels = models.length > 0 ? { ...line, models } : line;
  const withDeps = deps ? { ...withModels, deps } : withModels;
  const withSession = typeof phase?.sessionId === "string" ? { ...withDeps, session: phase.sessionId } : withDeps;
  const orphans = typeof phase?.reapError === "string" ? "unknown" : Array.isArray(phase?.orphans) ? phase.orphans.length : 0;
  const withOrphans = orphans !== 0 ? { ...withSession, orphans } : withSession;
  if (phase?.phase === "exited" && typeof phase.reason === "string") {
    const exitDetail = typeof phase.detail === "string" ? phase.detail : undefined;
    return { ...withOrphans, exitReason: phase.reason, ...(exitDetail !== undefined ? { exitDetail } : {}) };
  }
  return withOrphans;
}

export function renderStatus(s: StatusLine): string {
  const parts = [s.name, `state=${s.state}`];
  if (s.question !== undefined) parts.push(`question=${s.question}`);
  if (s.paths?.length) parts.push(`paths=${s.paths.join(",")}`);
  if (s.report) parts.push(`report=${s.report}`);
  if (s.head) parts.push(`head=${s.head}`);
  if (s.stop) parts.push(`stop=${s.stop}`);
  if (s.models?.length) parts.push(`models=${s.models.join(",")}`);
  if (s.deps) parts.push(`deps=${s.deps.copied}/${s.deps.total}`);
  if (s.reason) parts.push(`reason=${s.reason}`);
  if (s.uncommitted) parts.push(`uncommitted=${s.uncommitted}`);
  if (s.fetchError) parts.push(`fetch-error=${s.fetchError.replace(/\s*\n\s*/g, " ")}`);
  if (s.session) parts.push(`session=${s.session}`);
  if (s.orphans) parts.push(`orphans=${s.orphans}`);
  if (s.exitReason) {
    parts.push(`exit-reason=${s.exitReason}`);
    if (s.exitDetail !== undefined) parts.push(`exit-detail=${JSON.stringify(s.exitDetail)}`);
  }
  return parts.join(" ");
}
