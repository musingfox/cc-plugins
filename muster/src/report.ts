import { readFileSync, rmSync } from "node:fs";
import { writeAtomic } from "./layout";

export type ReportResult =
  | { kind: "none" }
  | { kind: "done" | "blocked"; body: string }
  | { kind: "malformed"; firstLine: string };

export function readReport(reportPath: string): ReportResult {
  let text: string;
  try {
    text = readFileSync(reportPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "none" };
    return { kind: "malformed", firstLine: "" };
  }

  const newline = text.indexOf("\n");
  const rawFirst = newline === -1 ? text : text.slice(0, newline);
  const firstLine = rawFirst.replace(/[\r ]+$/, "");
  const body = newline === -1 ? "" : text.slice(newline + 1);

  if (firstLine === "DONE") return { kind: "done", body };
  if (firstLine === "BLOCKED") return { kind: "blocked", body };
  return { kind: "malformed", firstLine };
}

// C0 controls except newline and tab, DEL, and C1 controls (ESC among them): status prints the report.
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

// A worker often writes the reason on the BLOCKED line itself ("BLOCKED — x", "BLOCKED（x）", "BLOCKED:x"). A dash, colon,
// comma or full stop (ASCII or CJK), or an opening parenthesis, right after BLOCKED, with more text on that line, is split
// so BLOCKED stands alone and the text follows on the next line; a bare space ("BLOCKED by x") is not a separator.
const BLOCKED_WITH_REASON = /^BLOCKED[ \t]*(?:[—–\-:：,，.。][ \t]*|(?=[（(]))(\S[^\n]*)/;

// Each turn replaces the report with the worker's final message, untrusted text stripped of its controls;
// a turn that ended with no agent text leaves no report. Blank lines before the first are dropped: agy opens its
// final message with them, and the first line decides the verdict.
export function writeTurnReport(reportPath: string, message: string): void {
  const text = message
    .replace(CONTROL, "")
    .replace(/^(?:[ \t\r]*\n)+/, "")
    .replace(BLOCKED_WITH_REASON, "BLOCKED\n$1");
  if (text === "") rmSync(reportPath, { force: true });
  else writeAtomic(reportPath, text);
}
