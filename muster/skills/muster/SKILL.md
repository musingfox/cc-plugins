---
name: muster
description: Dispatch unattended worker sessions (Claude, or grok, omp or agy with --agent) over ACP, then watch them, answer their permission questions, follow up, collect their reports, and clean up. Use when the user asks to dispatch a worker, run a ticket in the background, or delegate work to a headless worker, and unasked when you are about to hand off a milestone that changes code in a repository and has a checkable done condition. Not for read-only lookups or research, which stay in an Agent subagent; the one read-only case is a review by a worker from another model family.
---

# Muster: coordinate unattended workers

Each worker is a Claude session in its own clone of the repository (called the worktree below, under the run directory), on branch `muster/NAME`. Muster fetches that branch back into the repository at the end of every turn, so `git log muster/NAME` works from the repository. The clone keeps the repository's `core.hooksPath` (the worktree-level value if it has one, else the local one), so the repository's hooks run on the worker's commits. When that value is an absolute path (a leading `~/` counts) to a directory the base commit tracks, inside the repository or its main checkout, the clone gets the path relative to the repository root instead, so the worker's commits run the hooks of its own branch, including any edit the worker made to them, not the main checkout's current ones; any other value (an untracked directory such as `.git/hooks`, or one outside the repository) is copied unchanged. NAME must not already be a branch in the repository; a taken name is refused. NAME is the run name you choose; it must match `^[a-z0-9][a-z0-9-]{0,39}$`.

Requires Bun, Node 22 or later, and git. `run` starts each worker through the ACP adapter `@agentclientprotocol/claude-agent-acp`, which `bunx` fetches from registry.npmjs.org at the version pinned in `src/launch.ts`; the adapter declares Node 22 or later, and `bunx` runs it under `node`. Check with `bun --version` and `node --version` before the first dispatch.

## Check the ticket

Before `run`, write the ticket to a file and dispatch the `muster:contract-check` agent on it once. Give it the ticket's path, the repository's path and the base commit, and nothing from your conversation: what you know and the ticket does not say is what it is there to miss. Skip the check for a mechanical change, for a follow-up, and when you have no Agent tool.

Its findings are advice, a `BLOCK` included. Check each `BLOCK` against the source it cites:

- It holds: amend the ticket.
- It does not hold: dispatch as the ticket stands, and say why in your next report to the person.
- It needs a choice that is the person's to make: ask them before you dispatch.

Do not run the check again on the amended ticket.

## Dispatch

Dispatch blocks until the worker's first turn ends, so start it with `Bash(run_in_background: true)`. The client exits with the turn, and nothing waits for a follow-up. Before the branch is fetched back, muster ends every process the turn started: background jobs, `nohup`s, and servers that daemonized with `setsid` or a double fork included, whether the turn ended normally, was stopped, timed out on a question or failed. Your own processes and other runs' are left alone. The exception is a macOS that lacks the private calls muster tracks them with: there the turn runs unreaped and shows `orphans=unknown`. `--model` takes one of these values; pick by the shape of the ticket, and go one step up when in doubt:

| `--model` | `--effort` | Model | Fits a ticket that |
|---|---|---|---|
| `haiku` | `medium` | Haiku 5.5 | answers a known question from the code or docs, or makes a mechanical change checked against a stated red/green test |
| `sonnet` | `medium` | Sonnet 5.5 | implements a pinned contract |
| `sonnet` | `high` | Sonnet 5.5 | runs many easy checks across a wide scope, or explores from a known starting point |
| `opus` | `high` | Opus 5.5 | hinges on one hard judgment |
| `opus` | `xhigh` | Opus 5.5 | enters unknown territory, plans, or verifies another worker's output |
| `fable` | `high` | Fable 5.1 | stays hard after an `opus` attempt failed for lack of judgment, not for missing context |

The model sets the ceiling of what the worker can judge correctly; effort sets how far it searches and checks within it. A worker that is confidently wrong needs a stronger model; one that stops short or skips a check needs more effort first. Never use `low` with `haiku` or `sonnet`.

Use these aliases, not full IDs: the adapter offers the newest models only under them, a full ID such as `claude-opus-5` is an older generation, and the session's own ID such as `claude-opus-5-5` is refused. `default` is refused too. `--effort` is optional; without it the worker runs at the adapter's default for that model (`high` for `haiku` in a real run). An effort the chosen model does not offer is refused. A refused model or effort's report lists every offered value with its display name.

```
bun ${CLAUDE_PLUGIN_ROOT}/src/muster.ts run --name NAME --model MODEL [--effort EFFORT] [--agent claude|grok|omp|agy] [--unfenced] [--issue URL] --repo /abs/path/to/repo --ticket "TICKET TEXT"
```

`--agent` picks the worker's agent; the table above is for `claude`, the default. Leave it at `claude` unless the person names another agent, or the ticket needs a capability only that agent has. `grok` runs Grok Build (`grok agent stdio`), the only one that searches X (x.com); the search works in a fenced run. `omp` runs `omp acp`, which reaches every provider omp is signed in to. `agy` runs Antigravity (`agy acp`) on Google's Gemini models among others. For these, `--model` takes a value from that agent's own model list, such as `grok-4.7`, `xai-oauth/grok-4.7` or `gemini-4-neon`; a refused model's report lists the offered values. A fenced grok run needs the `muster` profile in `~/.grok/sandbox.toml`; see Confinement.

A review is the one case where another agent fits without being named: a reviewer from another model family does not share the blind spots of the Claude session that wrote the change. Use `--agent agy --model gemini-4-neon --effort high`. The worker's clone starts from a commit, so commit the work first, and name the base and head SHAs in the ticket, since the clone has no local `main`. Tell the worker to change nothing and to list its findings after `DONE`, one per line with `file:line`; `head=` on the done status line equal to `baseSha` in `meta.json` confirms it committed nothing.

Use `--ticket-file PATH` instead of `--ticket` for a long ticket. Add `--issue URL` to tie the run to the work item it serves, such as an `obsidian://` link to its pm card; muster stores the value in `meta.json` without reading it. Use `--base REF` to start from a ref other than HEAD. The worker's Bash runs inside the OS sandbox; add `--unfenced` to run it outside, for a ticket whose checks the sandbox cannot run, such as a suite that starts its own `sandbox-exec`; see Confinement. The first stdout line is `RUNDIR=<path>`; keep that path for collect. The last stdout line, printed as the turn ends, is the line `status NAME` prints at that moment, so the exit of the background `run` task tells you the outcome and you need no `status` call after it.

## Wait

A finished turn is reported by the exit of the background `run` or `followup` task: its last line is the status line, whose `state=` tells you what to do next. You need `watch` only to be told about a question while the turn is still running, since the turn then waits on you. Start it through `Bash(run_in_background: true)`, in the same message as `run` if you like (it waits up to 30 seconds for the run to appear, as `run` creates it only after cloning the repository); it prints one line per state change and exits when the run needs you or ends. Monitor can stream the same output when it is available.

With Claude Code 2.1.304 or later, a band above the prompt lists the in-flight runs this session dispatched, each with a glyph for its state (`…` starting, `●` running, `?` question, `○` idle), its title and its task-list progress as a five-cell bar then `done/total` (`# N` tool calls when it has no plan); its header counts running, question, idle and finished runs, and shows `N to collect` beside them while finished runs wait for collection.

```
bun ${CLAUDE_PLUGIN_ROOT}/src/muster.ts watch NAME
```

It exits on `question`, `idle`, `done`, `blocked`, `malformed`, or `dead`; on `dead` only once the turn's processes have been ended (see Collect). To read the state once, run:

```
bun ${CLAUDE_PLUGIN_ROOT}/src/muster.ts status NAME
```

The status line carries `deps=<copied>/<total>` when the run records its dependency directories: how many of the directories holding a lockfile were copied into the worker's worktree, out of how many hold one. `deps=0/0` means none holds a lockfile.

Once a run has exited, the last fields of its status line are `exit-reason=<reason>` and, when the exit had a detail, `exit-detail=` followed by the detail as a JSON-quoted string. They appear whatever `REPORT.md` says: a turn that ended normally shows `exit-reason=turn-ended`, a `done` run included. A run whose turn is still in progress carries neither.

`orphans=N` on the status line means N processes the turn started outlived muster's SIGKILL; `phase.json` names each under `orphans` with its pid and command. `orphans=unknown` means nothing could look for them: the process that tracks the turn's processes was killed too, or this macOS lacks the private calls muster tracks them with, in which case every turn runs without that tracking (`reapError` in `phase.json` says which); `lsof +D <RUNDIR>/worktree` lists what still uses the clone. Either way the state is what it would be without them.

## Answer

When the state is `question`, decide and answer it. The only decisions are `allow` and `deny`; a decision covers that one request.

```
bun ${CLAUDE_PLUGIN_ROOT}/src/muster.ts answer NAME allow
```

Add `--n N` when more than one question is pending. Then wait again. A question left unanswered for 30 minutes ends the run. Muster writes `REPORT.md` only when a turn ends, and the turn the timeout cuts short never ends on its own, so muster writes a `BLOCKED` report with `question-timeout` as the reason and the run ends `blocked`. Set `MUSTER_QUESTION_TIMEOUT_MS` in the environment of `muster run` or `muster followup` to change the limit for that turn. It is checked when the command starts: it must be a positive number of milliseconds and at most 2147483647 (about 24.8 days), and anything else is refused with exit code 2.

## Follow up

Once the turn has ended (`done`, `blocked`, `malformed`, `idle`, or `dead`), you can send the worker its next instruction. `followup` starts a new client that resumes the worker's session, so the worker remembers the earlier turns, and runs one turn with the same model, effort, fence and tools as the run. Like `run`, it blocks until that turn ends and prints the status line as its last stdout line, so start it with `Bash(run_in_background: true)`; its exit reports the outcome, and `watch` is needed only for a question mid-turn:

```
bun ${CLAUDE_PLUGIN_ROOT}/src/muster.ts followup NAME "NEXT INSTRUCTION"
```

Use `followup NAME --file PATH` for longer text. `followup` removes the previous `REPORT.md` before the turn starts; the new turn writes the next one. While a client for NAME is still running (a turn in progress, another `followup` starting, or a dead client's turn still being ended, see Collect), `followup` refuses with `a client is still running` and exits 1 without starting anything; wait for the turn to end and send it again. It also refuses a run whose session was never opened (`no session to resume`), such as one whose handshake failed.

`state=idle` means the turn ended without a final message, so there is no report; its status line ends with `exit-reason=turn-ended`. Send a follow-up, or review `git log <baseSha>..muster/NAME` and go to Cleanup.

## Collect

Muster writes `<RUNDIR>/REPORT.md` itself from the worker's final message of each turn; the worker writes no file outside its worktree. The first line of that message, `DONE` or `BLOCKED`, decides the state, and a first line that is anything else makes the run `malformed`. A first line that is `BLOCKED` followed by a dash, colon, comma, full stop or opening parenthesis and the reason (`BLOCKED — only the commit is left`) is still `blocked`: muster moves the reason to the next line. `DONE` gets no such leniency, and `BLOCKED by x` stays `malformed`. The lines after it hold what the commits do not show. Each follow-up turn replaces the report.

When the state is `done`, read the report and the worker's commits from the repository. A report state appears only after the branch fetch-back has finished; a `fetch-error=` field on the status line means it failed and the branch may be missing:

```
cat "<RUNDIR>/REPORT.md"
git log <baseSha>..<head sha>
```

The status line of a `done` run carries `head=<sha>`, the commit the branch pointed at when the run became done. Review and merge that sha, not the branch name: a process that outlived its turn (`orphans=` under Wait) can still rewrite `muster/NAME` afterwards. `<baseSha>` is `baseSha` in `<RUNDIR>/meta.json`, so the commits you review are the ones you merge. The status line of a `done` run also carries `deps=` as described under Wait.

If the state is `blocked` or `malformed`, read `REPORT.md` the same way before deciding what to do.

`uncommitted=N` on the status line of a `done`, `blocked` or `malformed` run means the worker left N entries of `git status --porcelain` in `<RUNDIR>/worktree` uncommitted when the branch was fetched back (a whole untracked directory counts as one entry, so N is not a file count). The head does not hold that work, whatever `REPORT.md` says; look in the worktree before merging, or send a follow-up asking the worker to commit. The field is absent when the worktree is clean or git could not tell. The state is unchanged.

If the state is `dead`, the `muster run` process is gone without finishing the run, or `phase.json` is missing, is not a JSON object, or holds a `phase` value muster does not recognise (all three show `reason=phase-unreadable`). Read `REPORT.md` if it exists. A turn whose `muster run` or `followup` process died still has its processes ended: the agent runs under a process of its own that outlives muster and then ends the agent and what the turn started, which can take some seconds after `dead` first shows. Until it has, the turn counts as still running: `watch` keeps waiting, and `followup` and `clean` refuse as they do for a turn in progress. The next `status`, `watch`, `stop`, `followup` or `clean` after it records what it found (`orphans=` under Wait). The branch holds at most what the last turn's end fetched back; later commits exist only in `<RUNDIR>/worktree`. Before Cleanup, fetch them into the repository with the same fetch muster runs, where `/abs/path/to/repo` is the `--repo` path (`repoRoot` in `<RUNDIR>/meta.json`):

```
git -C /abs/path/to/repo -c fetch.fsckObjects=true fetch -q --no-tags --no-recurse-submodules "<RUNDIR>/worktree" +refs/heads/muster/NAME:refs/heads/muster/NAME
```

## Inspect

Report to the person from status lines and `REPORT.md`, as a manager reports on their own team; never put a worker's transcript in front of them unasked. Open the worker's session only when the person asks to see it, or when the report and status cannot explain what went wrong (an unclear `BLOCKED` reason, `malformed`, `dead`, the same question coming back), and then say why you are pulling them one level down.

The worker is an ordinary Claude Code session. Once `status` shows `session=<id>`, the person can open it from the worktree in a terminal of their own (with Rex, a new tab or pane) — `<RUNDIR>/worktree` is the worker's worktree:

```
cd "<RUNDIR>/worktree" && claude --resume <id> --fork-session
```

`--fork-session` gives them a copy, so the worker's own transcript is left alone; while the run is in flight that copy is a snapshot taken when it opened. Without `--fork-session` the person takes over that session, which is only safe after the run has exited. Either way the session they open runs with their own permissions, outside the fence.

## Stop

Stop is for a turn in progress: it asks the worker to end the turn; it does not end it at once. The background `run` or `followup` task exits when the turn has ended, with the status line as its last line. A run whose turn has already ended needs no stop; `stop` reports it as already exited.

```
bun ${CLAUDE_PLUGIN_ROOT}/src/muster.ts stop NAME
```

## Cleanup

As soon as the run's turn has ended, a `done` run included (for a `dead` run, once `clean` stops refusing it as a turn in progress), remove its run directory with `clean`; this deletes the worktree, the event log and the report. Read the report first. `clean` prints `removed <RUNDIR> base=<baseSha> head=<head>` (`head=unknown` when the run recorded none), so keep that line for the review. Below it, `clean` names each process the last turn left that is still running (`still running from the last turn: <pid> <command>`), or says the turn's processes were not reaped. `log.jsonl`, muster's lasting log of runs in its base directory beside `runs/`, stays.

```
bun ${CLAUDE_PLUGIN_ROOT}/src/muster.ts clean NAME
```

`clean` removes the run directory only when the worker is not running (`phase.json` says `exited`, or the recorded pid is gone, which `status` shows as `dead`, and the turn's processes have been ended, see Collect) and the repository already holds everything in the clone: the commit `muster/NAME` points at in `<RUNDIR>/worktree` must be the commit, or an ancestor of the commit, that `muster/NAME` points at in the repository. The clone must also hold nothing the repository lacks: `git status --porcelain` in `<RUNDIR>/worktree` must be empty (untracked files count, files ignored by `.gitignore` or by the clone's `info/exclude`, such as the `node_modules` muster copies in, do not), and the tip of every local branch in the clone and its `HEAD` (detached too) must be contained in some ref of the repository, so a commit made on another branch counts even after switching back. `fetched` and `fetchError` in `phase.json` play no part. There is no force flag. Otherwise it refuses, removes nothing and exits non-zero: uncommitted changes in the clone (it lists up to 10 files and counts the rest; commit them in the clone, then fetch as in Collect, or delete the run directory by hand if the work is not wanted), commits only the clone holds (it names the branch and sha and prints a `git fetch` command for each; run it, or delete the run directory by hand once you are sure they are not wanted), a git command that failed while checking (it names the command; a failure is never read as clean), no run directory for NAME, a turn still in progress (wait for it to end, or stop it), `phase.json` missing, unparseable or not a JSON object (it prints that the turn cannot be confirmed ended, with the run directory path, for you to check and remove by hand), `meta.json` unreadable, or the branch not fetched back. For the last, fetch the branch by hand with the command in Collect, then run `clean` again.

After removing the run directory, `clean` settles branch `muster/NAME` against the branch checked out in the repository, with `git cherry HEAD muster/NAME`. When every commit's patch is already there, as after a rebase or cherry-pick of the head sha, and no merge commit of the branch is missing from the checked-out branch (`git cherry` lists no merge commit, so `git rev-list --merges` checks them), it deletes `muster/NAME` and prints `deleted branch muster/NAME (was <sha>): every commit is in <branch>`. Otherwise it keeps the branch, so `git log <baseSha>..<head sha>` still works, and prints `kept branch muster/NAME: N commit(s) not in <branch>:` with one line per commit. A branch with a merge commit the checked-out branch lacks is kept too, printing `kept branch muster/NAME: N merge commit(s) not in <branch>; git cherry cannot compare them`, and `clean` does not look at what the merge changed; that includes a clean merge landed by rebase, which you delete by hand once you have checked it. A branch landed by fast-forward or a merge, so that its head is already in the checked-out branch, is deleted. A squash merge leaves the branch kept, because the squashed patch matches none of the commits; a branch checked out in any worktree of the repository is kept too. So when you mean to land the work, land the head sha before `clean`. If you cleaned first and landed later, run `clean` again with the `--repo` path; with the run directory gone it settles only the branch:

```
bun ${CLAUDE_PLUGIN_ROOT}/src/muster.ts clean NAME --repo /abs/path/to/repo
```

A branch landed by cherry-pick or rebase and holding no merge commit never needs `git branch -D`. A kept branch holds commits the checked-out branch lacks, or merge commits `git cherry` cannot compare, so delete it by hand only when you mean to drop that work or have checked that it landed.

## Confinement

A worker does not get the main session's permissions.

- With `--unfenced` the worker is isolated by its own clone of the repository and nothing else, and Bash is not confined. Bash can read credential stores, reach any host, push with your credentials and write anywhere you can. Test suites that run `git init` work, and a repository or run directory under the temp directories is accepted. File-tool requests (edit, delete, move, read, search) pass without a `question`, whatever their path, including the worktree's `.git` and `.claude`, outside the worktree, credential stores and the muster runs directory, because Bash can already do all of these. The tool allowlist and the web fetch host allowlist below still apply.
- By default Bash runs inside Claude Code's OS sandbox. Writes are confined to the worker's worktree, the temp directory the sandbox sets as `TMPDIR`, the per-user temp directory that Apple `mktemp` writes to (`getconf DARWIN_USER_TEMP_DIR`), both kept writable for test fixtures, and `<RUNDIR>/cache`, where `npm_config_cache`, `BUN_INSTALL_CACHE_DIR` and `UV_CACHE_DIR` point so package installs work; the Claude worker also gets `UV_SYSTEM_CERTS=false`, because uv's system certificate store needs `trustd`, which the fence blocks. The adapter itself is installed into `<RUNDIR>/launch`, which the worker cannot write, because each turn starts it again outside the sandbox. Reads are not confined except for credential stores, which the sandbox denies: `~/.npmrc`, `~/.config/gh`, `~/.git-credentials`, `~/.config/git/credentials`, `~/.netrc`, `~/.aws`, `~/.docker/config.json`, `~/.ssh`, `~/.pi`, `~/.config/gcloud`, `~/.kube`, `~/.cargo/credentials.toml`, `~/.pypirc`, `~/Library/Keychains`. The list is best-effort: it does not follow symlink targets or env overrides such as `XDG_CONFIG_HOME`. A fenced `muster run` refuses a `--repo` or `MUSTER_HOME` under `/tmp`, `/private/tmp` or `$TMPDIR`, because the sandbox leaves those writable and a worker could then write the repository's refs or answer its own questions. The sandbox protects `.git/hooks` and `.git/config` under the worktree, so `git init` there fails with exit 128; a test suite that builds its fixture repositories under `mktemp -d` runs fenced. A suite that starts its own `sandbox-exec` cannot, because Seatbelt refuses a nested sandbox (exit 71).
- The worker's tools are a fixed list (Read, Write, Edit, Bash, Glob, Grep, WebFetch, WebSearch, ToolSearch, TodoWrite, TaskCreate, TaskUpdate, TaskList), with claude.ai connectors off.
- In a fenced run, file tools are fenced by path, judged on each path's realpath. A request inside the worktree passes, except inside the worktree's `.git` or `.claude` directory, which becomes a `question` for you. Outside the worktree a file tool gets only what fenced Bash can already do, so these pass without a `question`: a read (not a search, whose pattern or glob can reach past its path) that reaches no credential store listed above (a path inside a store, or above one such as `~` or `~/.config`, asks), and an edit whose paths are all inside the per-user temp directory and none under the muster runs directory. Any other file request outside the worktree becomes a `question`: an edit anywhere else, including any run's directory, and every move or delete. With `--unfenced` none of this applies: file-tool requests pass without a `question`.
- Web fetches, and Bash network access unless `--unfenced`, are limited to the default hosts: `registry.npmjs.org`. github.com is off the list because a worker can read your git credentials and would otherwise be able to push as you. Fenced Bash may also open local ports and reach any service on this machine's `localhost`, so a test suite that starts its own server runs fenced; one that defaults to a local database reaches the person's real one, so name a test database in the ticket. Hosts listed in `MUSTER_ALLOW_HOSTS` are added to them, set in the environment of `muster run`:

```
MUSTER_ALLOW_HOSTS=pypi.org,files.pythonhosted.org bun ${CLAUDE_PLUGIN_ROOT}/src/muster.ts run --name NAME --model MODEL --repo /abs/path/to/repo --ticket "TICKET TEXT"
```

- `muster run` records the resulting list as `allowedHosts` in `meta.json`, and every `followup` turn uses that list; `MUSTER_ALLOW_HOSTS` in the environment of `followup` has no effect. An invalid entry makes `muster run` refuse with exit 2.

- A request for any other host, a web fetch outside the list, and every web search is refused without a `question`. A worker that cannot proceed ends the run `BLOCKED`, and its report names the host.
- The worker runs the model you named, in default permission mode, and loads no user or project settings.
- A `--agent grok` worker gets none of the rules above, muster's default-mode gate included: its permission mode is whatever Grok's config and `~/.claude/settings.json` set, and its confinement is Grok's own sandbox profile. A fenced run starts it with `GROK_SANDBOX=muster`, an unfenced one with `GROK_SANDBOX=off`. The profile is defined by the person, not by muster, in `~/.grok/sandbox.toml`; without it a fenced grok run fails its handshake:

```toml
[profiles.muster]
extends = "workspace"
deny = ["~/.npmrc", "~/.config/gh/", "~/.git-credentials", "~/.config/git/credentials", "~/.netrc", "~/.aws/", "~/.docker/config.json", "~/Library/Keychains/", "~/.ssh/", "~/.pi/", "~/.config/gcloud/", "~/.kube/", "~/.cargo/credentials.toml", "~/.pypirc"]

[profiles.muster.network]
allow = ["registry.npmjs.org"]
```

  It is weaker than the Claude fence in four ways. Writes are allowed only in the worktree, `~/.grok` and the temp directories, and those include `/tmp`. The host list is enforced on macOS only through proxy variables, so a program that ignores them reaches any host, and `MUSTER_ALLOW_HOSTS` does not change it. Grok loads the person's Claude setup (`~/.claude/settings.json` permission rules, CLAUDE.md, Claude plugins and their hooks), so its tool calls rarely reach muster as a `question` and the path, Bash and tool rules above do not apply. The worker can read Grok's own login under `~/.grok`. Its commands cannot write `~/.grok/sandbox.toml` or `~/.grok/config.toml`, so it cannot loosen the profile its next turn starts under.
- A fenced `--agent omp` or `--agent agy` worker runs, agent and all, under `/usr/bin/sandbox-exec` with a closed-by-default profile muster writes to `<RUNDIR>/launch/sandbox.sb` each turn. Its base is OpenAI Codex's Seatbelt policy and macOS platform defaults, vendored in `src/seatbelt-base.sbpl`; anything that profile and the rules below do not allow is refused, system services included.
  - Reads: the system's own paths, `/System/Library/OpenSSL` (the configuration node reads at startup), Homebrew and `/usr/local`; under the home only the worktree, `<RUNDIR>/cache`, the agent's own home (`~/.omp` without its browser profiles and remote-host connections, or `~/.gemini/antigravity-cli` without the rest of `~/.gemini`), `~/.agents`, git's `~/.gitconfig`, `~/.config/git/config` and `ignore`, git's global hooks directory, `~/.bun`, `~/.local/share/fnm`, the per-user temp directory, and the directories on `PATH`. Nothing else in the home, such as other repositories, `~/.claude` and `~/Documents`. A `PATH` entry that holds the home is left out. It can still stat any path, so names it already knows resolve. A program on `PATH` whose real file lives elsewhere in the home, such as a `uv` or `pipx` tool, cannot start. The credential stores listed above stay unreadable, even inside an allowed tree. The person's other terminals and the unified log are closed.
  - Writes: the worktree but its `.git/config` and `.git/hooks`; `<RUNDIR>/cache` (where `npm_config_cache`, `BUN_INSTALL_CACHE_DIR` and `XDG_CACHE_HOME` point); the per-user temp directory; and its agent's own state: `~/.omp/agent`, `~/.omp/run`, `~/.omp/logs` and `~/.omp/cache` for omp, `~/.gemini/antigravity-cli` for agy, except `~/.omp/agent/config.yml`, `~/.omp/agent/extensions`, `~/.gemini/antigravity-cli/settings.json` and `keybindings.json`.
  - System services: only those the vendored base allows any program (such as logging, user lookup, notifications, audio and power state) and those for outbound HTTPS (DNS, network configuration, certificate trust), so not the clipboard, the keychain, Spotlight, preferences, Apple Events or opening apps. It sees no other process's arguments or environment, only their names and ids.
  - Network: any TCP or UDP host but this machine's own (`localhost`), where other programs listen with the person's rights. Seatbelt cannot filter by host, so the host list above does not apply, and neither do the tool list and the WebFetch rule, which only the Claude adapter reads. Unix sockets only its agent's own, DNS and syslog, which keeps it off a Docker daemon.
  - What it does not stop: a worker set on getting out, since these rules stop accidents; it can, for one, rename `.git` aside to edit its config. Keep `MUSTER_HOME` out of the agent's own home, where the worker could write other runs. The agent must read its own login, so the worker can read the agent's tokens in its home and send them out, and omp's home also holds the transcripts of the person's own omp sessions. The state directories it writes also hold what the person's own sessions of that agent load, such as `~/.omp/agent/mcp.json`, omp's preload scripts under `~/.omp/agent/cache` and agy's skills and MCP files, so a worker can plant code there. Use omp and agy on repositories and tickets you trust.
- Both agents send permission requests for some tool calls, so in a fenced run the path rules above apply to those and Bash is allowed as fenced Bash is; agy asks for every command and file write, omp for few. agy's own terminal sandbox cannot start inside this one, so agy reruns each command with `BypassSandbox`, which this profile still confines. omp blocks some shell forms by its own tool policy, such as `cat` and `echo` redirection, and tells the worker to use its read and write tools.
