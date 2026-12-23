---
status: accepted
date: 2026-10-19
decision-makers: musingfox
---

# muster drives unattended Claude worker sessions over ACP, fenced by the OS sandbox and per-run clones

## Context and Problem Statement

The coordinator session needed to dispatch worker agent sessions that run unattended, each on a model chosen per ticket, and to read what they did without reading transcripts. pi-dispatch (1573 lines at the time) already ran pi workers, but only one agent kind and with its own fence. The question was how to run Claude workers unattended in a way that is observable, bills against the user's Claude subscription, and cannot act against the user outside the worker's working copy.

The threat model is that the worker may act against the user, not only make mistakes: it reads repo files, packages and fetched pages, and any of them can carry injected instructions. The fence is therefore built from what Claude Code's OS sandbox and git already provide. A container is the next step only if these prove insufficient.

Since 2026-12-21 the owner has narrowed that threat model to accidents: the fence stops damage a worker causes by mistake, not a worker that acts against the user on purpose. Since 2026-12-24 one principle decides each rule: the fence blocks what cannot be undone outside the worker's clone, such as writes elsewhere, use of the user's credentials and the user's Docker daemon, and gives way where a rule only gets in the way of development. The reason is that `--unfenced` is all or nothing: a rule that breaks ordinary test suites pushes the run there and loses every other protection. The cost is that the fence is no defence against injected instructions, so a repository the user does not trust belongs in a VM or container. The rules below written for the injected worker stay until each is reviewed against this principle.

This ADR records the decision as delivered in commit ecb9d8b (muster v1 plus the injected-worker fence, 2026-10-19), with the revisions made to it up to 2026-11-20 folded in.

## Decision Drivers

* Workers must run without a human at the keyboard, so every request outside policy has to be answerable by the coordinator through files.
* The coordinator must be able to tell what a worker did from a durable record, never from a transcript.
* A Claude worker should run on the user's existing Claude Code login with no API key.
* A worker must not be able to move the user's refs, read credentials, or reach the user's cloud account.

## Considered Options

* A new, independent plugin, muster, that drives workers over ACP (Agent Client Protocol) with a client process muster owns.
* Extend pi-dispatch with ACP.
* Replace pi-dispatch with muster now.
* A herdr pane as the control plane.

## Decision Outcome

Chosen option: "a new, independent plugin, muster, that drives workers over ACP", because it is the only option that gives one owned client the three things unattended work needs: enforce the permission policy, record every ACP message, and escalate out-of-policy requests to the coordinator through files. pi-dispatch stays unchanged. Whether muster later replaces it is decided after muster supports a second agent kind.

### The pieces

* **Working copy.** Each worker has its own `git clone --no-hardlinks` of the user's repo under the run directory (the worktree below). Its branch `muster/<name>` is fetched back into the user's repo when the run ends. The clone has its own `.git`, so nothing the worker runs can move the user's refs or write the user's `.git`, provided the repo and `MUSTER_HOME` are outside `/tmp`, `/private/tmp` and `$TMPDIR` (the sandbox leaves those writable, so `muster run` refuses a `--repo` or `MUSTER_HOME` under them).
* **Client process.** One muster client process per turn holds the agent's stdio. A followup starts a new one that resumes the same ACP session (since 2026-11-20).
* **Event log.** `events.jsonl` records both directions of ACP traffic, timestamped.
* **Report file.** muster writes it from the worker's final message of each turn; its first line is `DONE` or `BLOCKED` (since 2026-11-20; before that the worker wrote the file itself, and fenced Bash could not reach it). The coordinator reads report files and the event log. It never reads a transcript.

### Permission policy

* A request whose paths are all inside the worker's worktree is allowed, whether it edits, writes, reads, searches, moves or deletes. One exception: a path inside the worktree's `.git` always asks, and so does a path inside the worktree's `.claude` directory.
* Outside the worktree, a file request gets only what the worker's fenced Bash can already do, judged on realpaths (since 2026-11-20; before that every such request asked).
  * A read passes when it reaches no credential store, inside one or above one, case-folded. A search still asks, because its pattern or glob can reach past its path.
  * An edit passes when every path is inside the per-user temp directory (`getconf DARWIN_USER_TEMP_DIR`) and none is under the muster runs directory. Claude Code's `/tmp/claude-<uid>` is left out because it holds other sessions' files and Claude Code guards paths inside it that muster cannot list.
  * Moves and deletes outside the worktree, and writes under any run's directory, still ask.
  * The credential-store list is the one the sandbox denies, kept in one module both import.
* Since 2026-12-21, in an `--unfenced` run file-tool requests (edit, delete, move, read, search) pass without a question, whatever their path, by the owner's decision: the worker's unconfined Bash can already do all of these, so the question protects nothing, and logged data show 10 of 11 real questions came from unfenced runs, 4 of them holding the turn 30 minutes and ending it BLOCKED. Fenced runs keep the rules above.
* For any other path request, and for any request kind the client does not recognize, the client writes a `QUESTION` file and blocks until the coordinator writes an `ANSWER` file. A prototype ran this round trip end to end with Claude (`git show prototype/acp-fleet-client:verdict.md`, Q2).
* The client sets the session's permission mode itself, to `default`, on every session. The user's `defaultMode: "auto"` is inherited otherwise, and in that mode an out-of-worktree write went through with no permission request (same verdict, Q2 and Surprises).
* Success is never inferred from `stopReason`. omp returned `end_turn` with an HTTP 404 as its message (same verdict, Surprises). Done means the report file exists and its first line is `DONE`, taken from the worker's own final message.
* The model is required at dispatch, and a dispatch without one is refused. Without an explicit model the worker runs on the user's default, and an earlier herdr experiment hit exactly that.

### Bash fence: the OS sandbox, not a parser

Bash is not judged by the client. Claude Code's OS sandbox, sent on `session/new` as `_meta.claudeCode.options.sandbox`, confines Bash writes to the worktree and the system temp directories (denying temp broke Claude Code's own Bash cwd file). Bash reads are not confined except for credential stores, which the sandbox denies: `~/.npmrc`, `~/.config/gh`, `~/.git-credentials`, `~/.config/git/credentials`, `~/.netrc`, `~/.aws`, `~/.docker/config.json`, `~/Library/Keychains`, `~/.ssh`, `~/.pi`, `~/.config/gcloud`, `~/.kube`, `~/.cargo/credentials.toml`, `~/.pypirc`. That list is best-effort and does not follow symlink targets or env overrides such as `XDG_CONFIG_HOME`.

Tool caches are pointed into `<runDir>/cache` (`npm_config_cache`, `BUN_INSTALL_CACHE_DIR`), the only extra writable path, because the sandbox denies `~/.npm` and package installs fail otherwise (`git show prototype/muster-clone-isolation:verdict.md`). The sandbox was verified on claude-agent-acp 0.93.0 with Haiku on macOS Seatbelt (`git show prototype/muster-bash-sandbox:verdict.md`): outside writes by `echo` and by `git log --output=` were blocked; a retry with `dangerouslyDisableSandbox:true` also failed because `allowUnsandboxedCommands` is false; `bun test` and `git status` worked inside.

Network is an allowlist (`registry.npmjs.org` plus `MUSTER_ALLOW_HOSTS`). A host or web fetch outside it, and every web search, is refused without a `QUESTION`, so an unattended run never waits on the network; the prototype showed that per-host approval otherwise became a QUESTION that stalled any `bun install` or `git fetch`. Every WebFetch reaches the client, including Claude Code's preapproved documentation hosts, through an inline `permissions.ask` rule. github.com is not on the default list, because the worker can read the user's git credentials and would otherwise be able to push as the user.

Since 2026-12-24 local ports are open to fenced Bash (`allowLocalBinding`), which a suite that starts its own server needs: on 2026-12-04, 77 of 90 failures in one fenced suite were refused binds. The sandbox cannot open only the ports a worker bound itself (anthropics/sandbox-runtime#817), so the worker also reaches the user's own localhost services, and a suite that defaults to a local database can damage it. That was accepted because the alternative in use, `--unfenced`, carries the same risk without the rest of the fence.

### Tool allowlist

The worker gets only Read, Write, Edit, Bash, Glob, Grep, WebFetch, WebSearch and ToolSearch, through the SDK `tools` option, and the user's claude.ai connectors are off (`disableClaudeAiConnectors`). `tools` alone is not enough: the connectors still connect and add their `mcp__` tools, including Gmail's send tool. Without the allowlist the worker inherits the user's account-level tools: review saw RemoteTrigger list the user's cloud routines with no permission request, CronCreate auto-allowed, and Gmail's send tool loaded (`git show prototype/muster-tool-allowlist:verdict.md`).

### Claude is the first and only agent kind

It goes through `@agentclientprotocol/claude-agent-acp`. That adapter runs on the user's Claude Code login with no API key. The prototype saw plan "max" reported, `authMethods: []`, and `claude-haiku-5-5` running as requested (`git show prototype/acp-fleet-client:verdict.md`, Q1). Each agent kind is an adapter with three parts (launch, send, permission routing) plus a note on its fence. Only the Claude adapter is built.

### Consequences

* Good, because every worker action is either inside a fence the OS enforces or visible to the coordinator as a `QUESTION`, and every run leaves an `events.jsonl` and a report.
* Good, because a Claude worker bills against the subscription, not an API key.
* Good, because pi-dispatch is untouched and keeps working while muster proves itself.
* Bad, because the client, the sandbox options and the credential-store list are Claude Code and adapter specifics that can drift (the adapter was 0.93.0 and its SDK 0.3.300 when verified).
* Bad, because the credential-store list is best-effort and the fence has no answer yet for a non-Claude agent.

### Confirmation

Delivered and exercised against the real adapter in commit ecb9d8b; the per-claim evidence is in the prototype branches listed under More Information.

## Pros and Cons of the Options

### A new plugin driving workers over ACP

* Good, because one client the project owns can enforce policy, log both directions and escalate through files.
* Good, because it leaves pi-dispatch and its users alone.
* Bad, because it duplicates part of what pi-dispatch does until the two are merged.

### Extend pi-dispatch with ACP

* Bad, because it would carry pi-dispatch's 1573 existing lines through the change. This lost.

### Replace pi-dispatch with muster now

* Bad, because it widens scope and rewires every pi-dispatch caller before muster has proved itself. This lost; the question is revisited after a second agent kind lands.

### A herdr pane as the control plane

* Bad, because the user wants workers that run unattended, and a pane is optional at best. This lost. herdr may still serve as a viewer later.

## Incidents that shaped the fence

The claim "a Claude session in `default` mode performs no out-of-worktree action without a permission request" failed three times, and each failure produced one part of the fence above:

1. The client's own Bash parser allowed `git log --output=<outside path>`. Bash is therefore fenced by the OS sandbox instead of a parser.
2. RemoteTrigger acted on the user's account with no request. The worker's tools are therefore an allowlist instead of the user's full set.
3. Sandboxed Bash moved the user's `main` through the `.git` a worktree shares, using `git update-ref` (`git show prototype/muster-native-isolation:verdict.md`, base variant). Each run therefore gets its own clone.

Clone mode was chosen by measurement (`git show prototype/muster-clone-isolation:verdict.md`). `--shared` breaks when the source runs gc (`fatal: bad object HEAD`). `--local` hardlinks the pack files, so a worker that does `chmod u+w` and writes into one corrupts the source's objects. `--no-hardlinks` survives both and cost 0.111 s on a 5.7 MiB pack and 0.99 s on a 382 MiB one. The same investigation of two closing options for the shared-`.git` hole found both workable but both changing how muster runs a worker: a detached-HEAD worktree plus a `denyWrite` list, and a per-run `git clone --shared`. Carving a single writable ref out of a denied `.git` failed, because a deny cannot be reopened for writes.

## What is deliberately left open

* **The fence for a non-Claude agent.** omp's ACP gate does not ask before `write` (`@oh-my-pi/pi-coding-agent src/session/acp-permission-gate.ts:8-13, 72-95`; its CHANGELOG.md:5535); the prototype confirmed an omp write outside the worktree with no request. Two fixes are possible: route writes through the client's `fs.writeTextFile` capability, which is untested, or reuse an OS sandbox the way pi-dispatch does. Choosing is premature until a second agent kind is wanted.
* **Worker context cost.** One Haiku prompt used about 110-150k tokens, mostly cache reads, because the adapter loads the user's whole Claude Code context. Whether and how to trim it, for example through setting sources or plugin selection, needs a measurement not yet taken.
* **How the coordinator wakes up on a `QUESTION` or report file.** Monitor, polling and `SendMessage` from the client are all candidates.
* **Choosing a persona per ticket.** The Claude `session/new` exposes the user's plugin agents (for example `method:*`) as an "agent" config option, so a per-ticket persona is possible over ACP. Whether muster exposes that is open.
* **Merging with pi-dispatch.** Decided after a second agent kind lands.

## What would overturn this

* `claude-agent-acp` starts billing through an API key, or the subscription stops covering SDK use. Then a Claude worker no longer saves anything, and muster's reason for ACP falls apart.
* Per-worker context cost cannot be brought well below the coordinator's own cost. Then parallelism saves wall-clock time but not tokens.
* A Claude session in `default` mode performs an out-of-worktree action without a permission request through any tool the allowlist keeps and the sandbox does not cover. This has fired three times already (see the incidents above).

## More Information

* Evidence lives on local branches that were never merged or pushed. Read each with `git show <branch>:verdict.md`: `prototype/acp-fleet-client` (billing, permission mode, observability, omp gate), `prototype/muster-bash-sandbox` (OS sandbox and network), `prototype/muster-clone-isolation` (clone modes, credential denyRead, run-dir caches), `prototype/muster-native-isolation` (shared-`.git` hole, credential stores), `prototype/muster-tool-allowlist` (tool allowlist, connectors).
* Companion decision: [ADR-0002](0002-muster-clones-installed-dependencies-into-worker-clones.md) builds on this one and leaves its fence unchanged.
