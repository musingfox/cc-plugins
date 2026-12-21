// FAKE_AGENT_SCRIPT for a prompt turn. Data keys in FAKE_AGENT_SCENARIO:
//   permission = {toolCall, options?}  sent as session/request_permission after session/prompt
//   writeOnAllow = {path, content}     written only when the client selects an allow_once option
//   stopReason                         answers the prompt (default end_turn)
//   replies                            the final agent message of each prompt turn: turn n sends replies[n-1],
//                                      the last entry repeating, as two agent_message_chunk updates of one messageId
//   modelUsage                         [{model}] answered as _meta.quota.model_usage
//   echoEnv                            writes its own environment to stderr at startup
//   promptDelayMs                      delays the prompt answer
//   updates                            session/update notifications sent before the prompt answer
//   spawn                              shell commands run with sh -c, each to its end, when the prompt arrives
//   initializeDelayMs                  delays the initialize answer
//   termination.exitOnMethod           exits with the given code on that method
//   results["session/new"].configOptions  offered options; set_config_option echoes the value it was given

type Option = { optionId: string; kind: string; name?: string };
type Io = {
  scenario: {
    permission?: { toolCall: unknown; options?: Option[] };
    writeOnAllow?: { path: string; content: string };
    stopReason?: string;
    replies?: string[];
    modelUsage?: { model: string }[];
    echoEnv?: boolean;
    promptDelayMs?: number;
    updates?: unknown[];
    spawn?: string[];
    initializeDelayMs?: number;
    errors?: Record<string, string>;
    termination?: { exitOnMethod?: Record<string, number> };
    results?: Record<string, { configOptions?: { id: string }[] }>;
  };
  out: (msg: string | object) => void;
};

const PERMISSION_ID = "perm-1";
const DEFAULT_OPTIONS: Option[] = [
  { optionId: "allow-once", kind: "allow_once", name: "Allow once" },
  { optionId: "reject-once", kind: "reject_once", name: "Reject once" },
];

let promptId: unknown;
let turns = 0;
const configValues = new Map<string, unknown>();

export function setup(io: Io): void {
  if (io.scenario.echoEnv) process.stderr.write(JSON.stringify(process.env));
}

function replyUpdates(io: Io): unknown[] {
  const replies = io.scenario.replies ?? [];
  if (replies.length === 0) return [];
  const text = replies[Math.min(turns, replies.length) - 1];
  const half = Math.ceil(text.length / 2);
  const chunk = (part: string) => ({ sessionUpdate: "agent_message_chunk", messageId: `reply-${turns}`, content: { type: "text", text: part } });
  return [chunk(text.slice(0, half)), chunk(text.slice(half))];
}

function answerPrompt(io: Io, id: unknown): void {
  for (const update of [...(io.scenario.updates ?? []), ...replyUpdates(io)]) {
    io.out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-1", update } });
  }
  setTimeout(
    () =>
      io.out({
        jsonrpc: "2.0",
        id,
        result: {
          stopReason: io.scenario.stopReason ?? "end_turn",
          ...(io.scenario.modelUsage && { _meta: { quota: { model_usage: io.scenario.modelUsage } } }),
        },
      }),
    io.scenario.promptDelayMs ?? 0,
  );
}

export function handle(msg: { id?: unknown; method?: string; params?: any; result?: any }, io: Io): boolean | void {
  const options = io.scenario.permission?.options ?? DEFAULT_OPTIONS;
  const code = msg.method === undefined ? undefined : io.scenario.termination?.exitOnMethod?.[msg.method];
  if (code !== undefined) process.exit(code);

  if (msg.method === "session/set_config_option" && msg.id !== undefined) {
    configValues.set(msg.params?.configId, msg.params?.value);
    const offered = io.scenario.results?.["session/new"]?.configOptions ?? [];
    const configOptions = offered.map((o) => (configValues.has(o.id) ? { ...o, currentValue: configValues.get(o.id) } : o));
    io.out({ jsonrpc: "2.0", id: msg.id, result: { configOptions } });
    return true;
  }

  if (msg.method === "initialize" && msg.id !== undefined && io.scenario.initializeDelayMs !== undefined) {
    setTimeout(() => io.out({ jsonrpc: "2.0", id: msg.id, result: io.scenario.results?.initialize ?? {} }), io.scenario.initializeDelayMs);
    return true;
  }

  if (msg.method === "session/prompt" && msg.id !== undefined) {
    promptId = msg.id;
    turns++;
    for (const cmd of io.scenario.spawn ?? []) Bun.spawnSync(["sh", "-c", cmd], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    if (io.scenario.permission) {
      io.out({
        jsonrpc: "2.0",
        id: PERMISSION_ID,
        method: "session/request_permission",
        params: { sessionId: msg.params?.sessionId, toolCall: io.scenario.permission.toolCall, options },
      });
      return true;
    }
    if (io.scenario.errors?.["session/prompt"] !== undefined) return undefined;
    answerPrompt(io, msg.id);
    return true;
  }

  if (msg.id === PERMISSION_ID && msg.method === undefined) {
    const outcome = msg.result?.outcome;
    const allowed =
      outcome?.outcome === "selected" &&
      options.some((o) => o.optionId === outcome.optionId && o.kind === "allow_once");
    const write = io.scenario.writeOnAllow;
    if (allowed && write) {
      void Bun.write(write.path, write.content).then(() => answerPrompt(io, promptId));
    } else {
      answerPrompt(io, promptId);
    }
    return true;
  }
  return undefined;
}
