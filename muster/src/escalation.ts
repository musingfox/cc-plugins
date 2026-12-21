import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decideBash } from "./bash-policy";
import { writeAtomic, writePhase, type RunPaths } from "./layout";
import { chooseOutcome, type PermissionOption, type PermissionOutcome } from "./outcome";
import { decideNetwork } from "./network-policy";
import { danglingLinkTargetOutside, decidePath, resolveRequestPath, type Decision, type PathContext, type ToolCall } from "./path-policy";
import { awaitAnswerWithin, questionTimeoutMs } from "./question-timeout";
import { DEFAULT_ALLOWED_HOSTS } from "./sandbox";
import { pollMs, type Reason } from "./termination";

const PATH_KINDS = new Set(["edit", "delete", "move", "read", "search"]);
const PATH_KEYS = ["file_path", "notebook_path", "path"];
const MAX_RAW_STRING = 4000;

type ToolCallRequest = ToolCall & { toolCallId?: string; title?: string };
type PermissionParams = { sessionId?: string; toolCall?: ToolCallRequest; options?: PermissionOption[] };
type Verdict = { decision: "allow" | "deny"; by: "answer" | "answer-invalid" };
export type PermissionRecord = {
  kind: string | null;
  decision: "allow" | "deny" | "cancelled";
  by: "policy" | "answer" | "answer-invalid" | "terminated";
  host: string | null;
  waitedMs: number;
};
type Settled = { kind: "answer"; text: string } | { kind: "terminated" };

export type PermissionHandlerOptions = {
  layout: RunPaths;
  worktreeReal: string;
  // What the worker's Bash may already reach outside the worktree; absent, every file request outside it asks.
  pathContext?: Omit<PathContext, "worktreeReal">;
  fenced?: boolean;
  trackPending: (cancel: () => void) => () => void;
  terminate: (reason: Reason, detail?: string) => Promise<number>;
  logDecision: (msg: object) => Promise<void>;
  // Called when a request is refused by policy, or put as a question and settled; a policy allow is not recorded.
  record?: (entry: PermissionRecord) => void;
  env?: { MUSTER_POLL_MS?: string; MUSTER_QUESTION_TIMEOUT_MS?: string };
  allowedHosts?: readonly string[];
};

// agy names the command CommandLine where the Claude adapter names it command.
function commandOf(rawInput: Record<string, unknown> | undefined): unknown {
  return rawInput?.command ?? rawInput?.CommandLine;
}

function policyDecision(toolCall: ToolCallRequest, ctx: PathContext, fenced?: boolean): Decision {
  const { worktreeReal } = ctx;
  // An unfenced run's Bash already reaches every path, so a file request there asks nothing; only an explicit false counts.
  if (PATH_KINDS.has(toolCall.kind)) return fenced === false ? { allow: true } : decidePath(toolCall, ctx);
  if (toolCall.kind === "execute") return decideBash(commandOf(toolCall.rawInput), { worktreeReal, fenced });
  return { allow: false, reason: `kind ${toolCall.kind} needs an answer` };
}

function displayPath(p: string, worktreeReal: string): string {
  try {
    return resolveRequestPath(p, worktreeReal);
  } catch {
    return danglingLinkTargetOutside(p, worktreeReal) ?? resolve(worktreeReal, p);
  }
}

function requestPaths(toolCall: ToolCallRequest, worktreeReal: string): string[] {
  const out = new Set<string>();
  for (const loc of toolCall.locations ?? []) {
    if (typeof loc.path === "string") out.add(displayPath(loc.path, worktreeReal));
  }
  for (const key of PATH_KEYS) {
    const v = toolCall.rawInput?.[key];
    if (typeof v === "string") out.add(displayPath(v, worktreeReal));
  }
  return [...out];
}

function truncateStrings(v: unknown): unknown {
  if (typeof v === "string") {
    return v.length > MAX_RAW_STRING ? `${v.slice(0, MAX_RAW_STRING)}...[truncated ${v.length - MAX_RAW_STRING} chars]` : v;
  }
  if (Array.isArray(v)) return v.map(truncateStrings);
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, truncateStrings(x)]));
  }
  return v;
}

function parseAnswer(text: string): Verdict {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { decision: "deny", by: "answer-invalid" };
  }
  const decision = (parsed as { decision?: unknown } | null)?.decision;
  if (decision === "allow" || decision === "deny") return { decision, by: "answer" };
  return { decision: "deny", by: "answer-invalid" };
}

// Each turn runs in its own client, so a turn's questions number on from those earlier turns asked.
function lastQuestion(runDir: string): number {
  let names: string[];
  try {
    names = readdirSync(runDir);
  } catch {
    return 0;
  }
  return names.reduce((max, name) => {
    const m = /^QUESTION-(\d+)\.json$/.exec(name);
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
}

export function createPermissionHandler(opts: PermissionHandlerOptions) {
  const { layout, worktreeReal, fenced, trackPending, terminate, logDecision } = opts;
  const record = opts.record ?? (() => {});
  const pathContext: PathContext = { ...opts.pathContext, worktreeReal };
  const env = opts.env ?? process.env;
  const poll = pollMs(env);
  let questions = lastQuestion(layout.runDir);
  const allowedHosts = [...(opts.allowedHosts ?? DEFAULT_ALLOWED_HOSTS)];

  const waitForAnswer = (n: number): Promise<Settled> =>
    new Promise((resolve) => {
      let timer: ReturnType<typeof setInterval> | undefined;
      let unregister: (() => void) | undefined;
      const finish = (settled: Settled) => {
        clearInterval(timer);
        unregister?.();
        resolve(settled);
      };
      unregister = trackPending(() => finish({ kind: "terminated" }));
      timer = setInterval(() => {
        if (existsSync(layout.answer(n))) {
          finish({ kind: "answer", text: readFileSync(layout.answer(n), "utf8") });
        }
      }, poll);
    });

  return async (params: unknown, id: string | number): Promise<{ outcome: PermissionOutcome }> => {
    const req = (params ?? {}) as PermissionParams;
    const toolCall: ToolCallRequest = req.toolCall ?? { kind: "other" };
    const options = Array.isArray(req.options) ? req.options : [];
    const kind = typeof toolCall.kind === "string" ? toolCall.kind : null;
    if (options.length === 0) return { outcome: { outcome: "cancelled" } };

    const network = decideNetwork(toolCall, toolCall.kind === "fetch" ? allowedHosts : []);
    if (network) {
      if (network.decision === "deny") {
        record({ kind, decision: "deny", by: "policy", host: network.host ?? null, waitedMs: 0 });
      }
      await logDecision({ decision: network.decision, by: "policy", ...(network.host ? { host: network.host } : {}) });
      return { outcome: chooseOutcome(options, network.decision) };
    }

    const policy = policyDecision(toolCall, pathContext, fenced);
    if (policy.allow) {
      await logDecision({ decision: "allow", by: "policy" });
      return { outcome: chooseOutcome(options, "allow") };
    }

    const n = ++questions;
    const question = {
      n,
      requestId: id,
      toolCallId: toolCall.toolCallId,
      kind: toolCall.kind,
      title: toolCall.title ?? "",
      paths: requestPaths(toolCall, worktreeReal),
      reason: policy.reason,
      options,
      rawInput: truncateStrings(toolCall.rawInput ?? {}),
    };
    writeAtomic(layout.question(n), JSON.stringify(question, null, 2) + "\n");
    writePhase(layout, { phase: "question" });

    const asked = Date.now();
    const settled = await awaitAnswerWithin(waitForAnswer(n), n, terminate, questionTimeoutMs(env));
    const waitedMs = Date.now() - asked;
    if (settled.kind === "terminated") {
      record({ kind, decision: "cancelled", by: "terminated", host: null, waitedMs });
      await logDecision({ decision: "cancelled", by: "terminated" });
      return { outcome: { outcome: "cancelled" } };
    }
    const verdict = parseAnswer(settled.text);
    record({ kind, decision: verdict.decision, by: verdict.by, host: null, waitedMs });
    await logDecision({ decision: verdict.decision, by: verdict.by });
    return { outcome: chooseOutcome(options, verdict.decision) };
  };
}
