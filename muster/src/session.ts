import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { LaunchError, openChannel, type Channel } from "./channel";
import { createPermissionHandler } from "./escalation";
import { handshake } from "./handshake";
import { AGENTS, buildAgentLaunch, type Agent } from "./launch";
import { seatbeltProfile, workerWrites } from "./seatbelt";
import { gateEffort, gateModel } from "./model-gate";
import { enforceDefaultMode } from "./mode-gate";
import { buildFollowup, buildPrompt } from "./prompt";
import { createProgressWriter, createReplyReader } from "./progress";
import { missingReapSymbol, REAPER_GRACES, reaperArgv, recordReap } from "./reap";
import { createRunDir, readPhase, writeAtomic, writePhase, type Phase, type RunPaths } from "./layout";
import { copyDeps } from "./deps";
import { writeTurnReport } from "./report";
import { appendLog, identityOf, readMeta, runIdentity, str } from "./run-log";
import { readStatus } from "./status";
import { createTerminator, killGraceMs, type TerminatorState } from "./termination";
import { DEFAULT_ALLOWED_HOSTS, globalHooksPath, resolveAllowedHosts, workerTempDirs } from "./sandbox";
import { createWorkerWorktree, fetchBranchBack } from "./worktree";

export type DispatchRequest = {
  ticket: string;
  model: string;
  effort?: string;
  issue?: string;
  repoRoot: string;
  baseRef: string;
  fenced: boolean;
  agent?: Agent;
};

export type WorkerOptions = {
  env?: Record<string, string | undefined>;
  exit?: (code: number) => void;
  copyDeps?: typeof copyDeps;
  // Why the turn's processes cannot be reaped here, if they cannot.
  reapSupport?: () => string | undefined;
};

// The exit reason of a client whose turn ended normally.
export const TURN_ENDED = "turn-ended";

// What every turn's client starts the agent with; meta.json records it, so a follow-up starts the same client.
export type ClientSpec = {
  repoRoot: string;
  worktree: string;
  branch: string;
  model: string;
  effort?: string;
  fenced: boolean;
  allowedHosts: string[];
  agent?: Agent;
};

type TurnResult = {
  stopReason?: string;
  _meta?: { quota?: { model_usage?: { model: string }[] } };
};

function setPhase(layout: RunPaths, phase: string, extra: Phase = {}): void {
  if (readPhase(layout)?.phase === "exited") return;
  writePhase(layout, { phase, pid: process.pid, ...extra });
}

// head is the sha the coordinator should merge. A later fetch of the same report (stop) may move the branch,
// so it keeps the head recorded by the fetch that made the run collectable. extra lands in the same write.
export function recordFetch(layout: RunPaths, result: ReturnType<typeof fetchBranchBack>, extra: Phase = {}): void {
  const kept = readPhase(layout)?.fetched === true ? readPhase(layout)?.head : undefined;
  const head = kept ?? (result.ok ? result.sha : undefined);
  writePhase(layout, { fetched: true, fetchError: result.ok ? undefined : result.error, head, ...extra });
}

const readText = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

export function readClientSpec(layout: RunPaths): ClientSpec | undefined {
  let meta: Record<string, unknown>;
  try {
    meta = JSON.parse(readFileSync(layout.meta, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const { repoRoot, worktree, branch, model, effort } = meta ?? {};
  if (typeof repoRoot !== "string" || typeof worktree !== "string" || typeof branch !== "string" || typeof model !== "string") {
    return undefined;
  }
  // A run recorded before meta.json carried fenced was fenced unless dispatched --unfenced; assume the fence.
  // One recorded before allowedHosts gets the defaults: its dispatch list is unknown, and the followup's env must not choose.
  return {
    repoRoot,
    worktree,
    branch,
    model,
    ...(typeof effort === "string" ? { effort } : {}),
    fenced: meta.fenced !== false,
    allowedHosts: Array.isArray(meta.allowedHosts) ? strings(meta.allowedHosts) : [...DEFAULT_ALLOWED_HOSTS],
    // A run recorded before meta.json carried agent ran the Claude adapter.
    agent: (AGENTS as readonly unknown[]).includes(meta.agent) ? (meta.agent as Agent) : "claude",
  };
}

export async function runWorker(request: DispatchRequest, layout: RunPaths, opts: WorkerOptions = {}): Promise<void> {
  const env = opts.env ?? process.env;
  const allowedHosts = resolveAllowedHosts(env);
  createRunDir(layout);
  mkdirSync(layout.cache);
  const wt = createWorkerWorktree({
    repoRoot: request.repoRoot,
    baseRef: request.baseRef,
    name: layout.name,
    worktreePath: layout.worktree,
  });
  writeAtomic(
    layout.meta,
    JSON.stringify(
      {
        name: layout.name,
        model: request.model,
        ...(request.effort ? { effort: request.effort } : {}),
        ...(request.issue ? { issue: request.issue } : {}),
        fenced: request.fenced,
        agent: request.agent ?? "claude",
        allowedHosts,
        repoRoot: request.repoRoot,
        // The band and pane of this session show the run; Claude Code sets the variable in the coordinator's Bash.
        ...(env.CLAUDE_CODE_SESSION_ID ? { coordinatorSession: env.CLAUDE_CODE_SESSION_ID } : {}),
        worktree: wt.worktree,
        branch: wt.branch,
        baseSha: wt.baseSha,
        started: new Date().toISOString(),
      },
      null,
      2,
    ) + "\n",
  );
  const prompt = buildPrompt({ worktree: wt.worktree, ticket: request.ticket });
  setPhase(layout, "starting");
  const observe = createProgressWriter(layout, request.ticket);
  try {
    const deps = (opts.copyDeps ?? copyDeps)({ repoRoot: request.repoRoot, baseSha: wt.baseSha, clone: wt.worktree });
    writePhase(layout, { deps });
  } catch (e) {
    writePhase(layout, { deps: [], depsError: e instanceof Error ? e.message : String(e) });
  }
  const spec: ClientSpec = {
    repoRoot: request.repoRoot,
    worktree: wt.worktree,
    branch: wt.branch,
    model: request.model,
    ...(request.effort ? { effort: request.effort } : {}),
    fenced: request.fenced,
    allowedHosts,
    agent: request.agent ?? "claude",
  };
  await runTurn(layout, spec, { prompt, observe, kind: "run", text: request.ticket }, opts);
}

// Runs one follow-up turn in a new client that resumes the run's session. The caller has claimed the run:
// phase.json names this process and the session to resume.
export async function resumeWorker(layout: RunPaths, spec: ClientSpec, text: string, opts: WorkerOptions = {}): Promise<void> {
  const prior = readPhase(layout);
  const observe = createProgressWriter(layout, "", prior);
  await runTurn(
    layout,
    spec,
    { prompt: buildFollowup({ text }), observe, resume: prior?.sessionId as string, kind: "followup", text },
    opts,
  );
}

async function runTurn(
  layout: RunPaths,
  spec: ClientSpec,
  // text is the ticket or follow-up as given; prompt is what the agent is sent.
  turn: { prompt: string; observe: (params: unknown) => void; resume?: string; kind: "run" | "followup"; text: string },
  opts: WorkerOptions,
): Promise<void> {
  const env = opts.env ?? process.env;
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const reply = createReplyReader();
  const fetchBack = (extra: Phase = {}) => {
    const result = fetchBranchBack({ repoRoot: spec.repoRoot, clone: spec.worktree, branch: spec.branch });
    recordFetch(layout, result, extra);
  };

  const startedAt = Date.now();
  appendLog(layout, "turn-start", () => {
    const meta = readMeta(layout);
    return {
      ...identityOf(meta, readPhase(layout)),
      kind: turn.kind,
      text: turn.text,
      repo: spec.repoRoot,
      base: str(meta.baseSha),
      model: spec.model,
      effort: spec.effort ?? null,
      issue: str(meta.issue),
      fenced: spec.fenced,
      agent: spec.agent ?? "claude",
    };
  });
  // Written once per turn, after the report and the exited phase, whether the turn ended normally or the terminator ended it.
  let ended = false;
  const logTurnEnd = () => {
    if (ended) return;
    ended = true;
    appendLog(layout, "turn-end", () => {
      const phase = readPhase(layout);
      const models = strings(phase?.models);
      return {
        ...runIdentity(layout),
        state: readStatus(layout.runDir).state,
        reason: str(phase?.reason),
        detail: str(phase?.detail),
        report: readText(layout.report),
        durationMs: Date.now() - startedAt,
        cost: typeof phase?.cost === "number" ? phase.cost : null,
        tools: typeof phase?.tools === "number" ? phase.tools : null,
        models: Array.isArray(phase?.models) ? models : null,
        head: str(phase?.head),
      };
    });
  };

  // The previous turn's reap does not stand for this one. Without the symbols the reaper needs, the agent starts
  // as it did before muster reaped, and the run says its processes were not reaped.
  rmSync(layout.reap, { force: true });
  const unreapable = (opts.reapSupport ?? missingReapSymbol)();
  const reapError = unreapable === undefined ? undefined : `muster cannot reap on this system: ${unreapable}`;
  writePhase(layout, { reaped: false, orphans: undefined, reapError, reaper: undefined });
  const reaping = reapError === undefined;
  const grace = killGraceMs(env);
  // How long the agent's end can take: with the reaper, its exit waits for the turn's processes to end.
  const exitGraceMs = reaping ? REAPER_GRACES * grace : grace;
  const state: TerminatorState = {};
  const term = createTerminator({
    layout,
    state,
    env,
    exit,
    fetchBack: () => fetchBack(),
    // A launch that failed started nothing to reap.
    reap: () => {
      if (!reaping) return;
      if (state.channel) recordReap(layout);
      else writePhase(layout, { reaped: true });
    },
    exitGraceMs,
    onEnded: logTurnEnd,
  });

  let channel: Channel;
  try {
    // recursive: a run dispatched before the launch cache existed has none on its first followup.
    mkdirSync(layout.launchCache, { recursive: true });
    const agent = spec.agent ?? "claude";
    const launch = buildAgentLaunch(env, layout.launchCache, { agent, fenced: spec.fenced, cache: layout.cache });
    if (launch.profilePath) {
      // The worker can delete and recreate the directories it writes, the directory itself included: one it turned
      // into a symlink to the home must not become the next turn's grant. So each is resolved through its parent,
      // which the worker cannot write, and must still be a directory. A cache the worker removed or replaced is
      // made again; a replaced worktree ends the turn.
      const lstatOf = (p: string) => {
        try {
          return lstatSync(p);
        } catch {
          return undefined;
        }
      };
      // getconf's dirs end in "/", and lstat follows a symlink named with a trailing slash.
      const own = (path: string | undefined) => {
        const p = path?.replace(/\/+$/, "");
        const s = p ? lstatOf(p) : undefined;
        return p && s?.isDirectory() ? join(realpathSync(dirname(p)), basename(p)) : undefined;
      };
      if (!lstatOf(layout.cache)?.isDirectory()) rmSync(layout.cache, { recursive: true, force: true });
      mkdirSync(layout.cache, { recursive: true });
      const home = realpathSync(env.HOME ?? homedir());
      const userTemp = own(workerTempDirs()[0]);
      const writes = [...workerWrites(agent, home, userTemp), ...workerWrites(agent, env.HOME ?? homedir(), workerTempDirs()[0]), spec.worktree, layout.cache];
      const inWritable = (p: string) => writes.some((w) => w && `${p.replace(/\/+$/, "")}/`.startsWith(`${w.replace(/\/+$/, "")}/`));
      const worktree = own(spec.worktree);
      if (!worktree) throw new LaunchError(`the worktree ${spec.worktree} is no longer a directory`);
      // The profile pins each directory the worker writes, so the agent cannot create one that is missing.
      for (const dir of workerWrites(agent, home)) {
        try {
          mkdirSync(dir, { recursive: true });
        } catch (e) {
          throw new LaunchError(`cannot create ${dir}, which the ${agent} worker writes: ${(e as Error).message}`);
        }
      }
      // A missing or relative search-path entry is left out: a relative one would resolve against muster's cwd.
      const canonical = (p: string | undefined) => {
        try {
          return p?.startsWith("/") ? realpathSync(p) : undefined;
        } catch {
          return undefined;
        }
      };
      writeAtomic(
        launch.profilePath,
        seatbeltProfile({
          agent,
          home,
          musterBase: realpathSync(dirname(dirname(layout.runDir))),
          worktree,
          cache: own(layout.cache) as string,
          userTemp,
          // The agent's own program and script: MUSTER_AGENT_CMD, set by the person, may name them by absolute path. An entry inside a directory the
          // worker writes is dropped before it is resolved: the worker could have made it a link to anywhere.
          readable: [...(launch.env.PATH ?? "").split(":"), globalHooksPath(env), ...launch.argv.slice(3).filter((a) => a.startsWith("/")).map((a) => dirname(a))]
            .filter((p) => p === undefined || !inWritable(p))
            .map(canonical)
            .filter((p): p is string => p !== undefined),
        }),
      );
    }
    // The reaper starts the agent, so the agent's program is looked up here, as Bun.spawn would have: on the
    // agent's PATH, else muster's. A missing one still fails the launch.
    const program = Bun.which(launch.argv[0], { PATH: launch.env.PATH ?? process.env.PATH ?? "", cwd: spec.worktree });
    if (!program) throw new LaunchError(`failed to launch ${launch.argv[0]}: not found`);
    // The reaper runs from the launch cache, which the worker cannot write; the agent from the worktree.
    channel = await openChannel({
      argv: reaping ? reaperArgv({ graceMs: grace, result: layout.reap, cwd: spec.worktree }, [program, ...launch.argv.slice(1)]) : launch.argv,
      env: launch.env,
      cwd: reaping ? layout.launchCache : spec.worktree,
      eventsPath: layout.events,
      stderrPath: layout.stderrLog,
    });
    if (reaping) writePhase(layout, { reaper: channel.pid });
  } catch (e) {
    if (e instanceof LaunchError) {
      await term.terminate("agent-launch-failed", e.message);
      return;
    }
    throw e;
  }
  state.channel = channel;
  term.watch();

  let sessionId: string;
  try {
    const hs = await handshake(channel, {
      worktree: spec.worktree,
      cache: layout.cache,
      fenced: spec.fenced,
      resume: turn.resume,
      allowedHosts: spec.allowedHosts,
      agent: spec.agent,
    });
    sessionId = hs.sessionId;
    state.sessionId = sessionId;
    writePhase(layout, { sessionId });
    const afterModel = await gateModel(channel, { sessionId, configOptions: hs.configOptions, requestedModel: spec.model });
    if (spec.effort) {
      await gateEffort(channel, { sessionId, configOptions: afterModel, requestedEffort: spec.effort });
    }
    // grok offers no mode option; its permission mode comes from its own and the user's Claude settings.
    if (spec.agent !== "grok") await enforceDefaultMode(channel, { configOptions: hs.configOptions, sessionId });
  } catch (e) {
    await term.terminate("handshake-failed", (e as Error).message);
    return;
  }

  const logDecision = async (msg: object) => {
    await channel.logDecision(msg);
    if (readPhase(layout)?.phase === "question") setPhase(layout, "running");
  };
  channel.onRequest(
    "session/request_permission",
    createPermissionHandler({
      layout,
      worktreeReal: spec.worktree,
      pathContext: { home: env.HOME ?? homedir(), tempRoots: workerTempDirs(), runsDir: dirname(layout.runDir) },
      fenced: spec.fenced,
      allowedHosts: spec.allowedHosts,
      trackPending: term.trackPending,
      terminate: term.terminate,
      logDecision,
      record: (entry) => appendLog(layout, "permission", () => ({ ...runIdentity(layout), ...entry })),
      env,
    }),
  );
  channel.onNotification("session/update", (params) => {
    turn.observe(params);
    reply.observe(params);
  });

  setPhase(layout, "running");
  const pending = channel.request("session/prompt", { sessionId, prompt: [{ type: "text", text: turn.prompt }] });
  state.turn = pending;
  let result: TurnResult | null;
  try {
    result = (await pending) as TurnResult | null;
  } catch (e) {
    // channel.exited is the reaper's exit, which can take as long as the terminator waits for it.
    const exitWait = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), exitGraceMs));
    const exitCode = await Promise.race([channel.exited, exitWait]);
    if (exitCode !== undefined) await term.terminate("agent-exited", `exit code ${exitCode}`);
    else await term.terminate("prompt-error", (e as Error).message);
    return;
  }
  // A stop or question timeout that cancelled the turn ends the run its own way; this waits for the
  // termination already under way, whose reason stands.
  if (state.terminating) {
    await term.terminate("stopped");
    return;
  }

  // The agent and what the turn started end before the report and the fetch-back: the run reads as done only
  // once the client is exiting, and nothing left running changes the clone after the fetch. The reaper exits
  // only once it has ended the turn's processes.
  term.dispose();
  await channel.close();
  try {
    if (reaping) recordReap(layout);
  } catch (e) {
    process.stderr.write(`muster: reap record failed: ${(e as Error).message}\n`);
  }
  try {
    writeTurnReport(layout.report, reply.take());
  } catch (e) {
    process.stderr.write(`muster: report write failed: ${(e as Error).message}\n`);
  }
  const models = [...new Set([...strings(readPhase(layout)?.models), ...(result?._meta?.quota?.model_usage ?? []).map((u) => u.model)])];
  try {
    fetchBack({ phase: "exited", reason: TURN_ENDED, stopReason: result?.stopReason, models });
  } catch (e) {
    process.stderr.write(`muster: fetch-back failed: ${(e as Error).message}\n`);
    writePhase(layout, { phase: "exited", reason: TURN_ENDED, stopReason: result?.stopReason, models });
  }
  logTurnEnd();
  exit(0);
}
