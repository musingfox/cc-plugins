# Nick's Claude Code Plugin Marketplace

Personal marketplace for Claude Code plugins focused on developer productivity and Agent-First workflows.

## Installation

Add this marketplace to your Claude Code:

```bash
/plugin marketplace add musingfox/cc-plugins
```

## Available Plugins

### Viz — Markdown & Mermaid HTML Renderer

Visual output across the whole spectrum — inline chat shapes for short explanations, browser HTML for long documents:
- **`viz-render`**: handles three input shapes — file path, plan name, or inline content (markdown/mermaid)
- **`viz-inline`**: compact in-chat visuals (call trees, pseudocode, diff-on-shape, component trees) for short explanations and code-shape discussions; hands off to viz-render above ~20 lines (adapted from HumanLayer's show-me, MIT)
- **Full Markdown**: syntax highlighting, KaTeX math, Mermaid, scroll animations, dark mode, TOC
- **Plans Resolution**: bare name → looks up `~/.claude/plans/*.md`; no argument → lists available plans
- **Proactive Triggers**: auto-renders when terminal would show a 4+ row / 3+ column table, a comparison, audit, feature matrix, or 50+ lines of structured content
- **Zero Runtime Deps**: CDN libraries (marked.js, DOMPurify, Pele (Mermaid syntax), Highlight.js, KaTeX, AOS)

**Installation:**
```bash
/plugin install viz
```

**Sandbox configuration:** viz writes HTML output to `/tmp/viz/`. If sandbox is enabled, add to your `.claude/settings.json` or `~/.claude/settings.json`:
```json
{
  "sandbox": {
    "filesystem": {
      "allowWrite": ["//tmp/viz"]
    }
  }
}
```

### Apple Podcasts

Fetch Apple Podcasts episode audio download URLs:
- **iTunes API Pipeline**: Resolves episode audio URLs via iTunes Lookup API + RSS feed parsing
- **Zero Browser**: No scraping needed — pure HTTP API workflow
- **Auto-Triggered**: Activated when you share an Apple Podcasts URL or ask to download podcast audio

**Installation:**
```bash
/plugin install apple-podcasts
```

### Method (Experimental)

One skill that teaches a session to act as one **node** of a contract tree: take a contract from the layer above, deliver it, report back. It fires on its own for a goal whose scope is settled, and for a question not yet sure what to build:
- **Do or split**: a node does its contract itself unless the work outruns one context, has parallel parts, or needs a different model; splitting makes it the author of the sub-contracts
- **Sub-contracts written in place**: the node writes each sub-node's `contracts.json` itself — observed channels, file scope, test cases, decision tiering, atomicity, load-bearing assumptions — and checks it with `scripts/check-contracts.sh`
- **Verbatim tickets**: `contracts.json` reaches a muster worker through `--ticket-file`, never retyped; nested muster runs carry a depth-2 tree back in one fetch
- **One review per split**: `method:review` checks a split node's integrated branch against the contract its author wrote; leaves run only the `scope-gate.sh` and `revert-gate.sh` gates
- **Fixed report shape**: `DONE` or `BLOCKED`, then the kind, the review layer, what was found and the options, so a rex pane and a muster worker report alike; a problem climbs one layer at a time, after one information round and at most two bounces
- **Narrowing first**: diverge → round → probe → converge, ending in a contract the node does or splits; at the top a round goes on a browser decision page (`render-decision.sh`, `wait-decision.sh`), with `AskUserQuestion` as the fallback
- **Carries its own seats and gates**: agents `method:review`, `method:probe`, `method:prototype` and `method:divergence`; scripts `scope-gate.sh`, `revert-gate.sh`, `add-repros.sh`, `render-decision.sh`, `wait-decision.sh` and `check-contracts.sh`
- **Uses**: muster to run nested nodes, and viz to render the decision page

**Installation:**
```bash
/plugin install method
```

### ADR (Architecture Decision Records)

Lifecycle management for [MADR 4.0](https://adr.github.io/madr/) Architecture Decision Records with cross-reference consistency enforcement:
- **Full Lifecycle**: Create, list, supersede, deprecate, audit — all via natural language
- **Immutable once decided**: an ADR past `proposed` is never edited; a PreToolUse hook blocks Edit and Write on it, and `scripts/adr-status.sh` is the one way to change its status
- **Warrant Test**: Three conditions — hard to reverse, confusing without context, a real trade-off — gate creation and flag existing ADRs that fail them
- **Core Differentiator**: Supersession updates ALL cross-references across the entire repo, not just the old-new ADR pair
- **4-Layer Search**: Filename, ADR-N marker, markdown link, title substring — catches every reference
- **Categorized Updates**: Auto-update docs, leave other ADRs as written, add markers to source code, skip config (user choice per category)
- **Few Dependencies**: markdown instructions plus two bash scripts and a hook that need `jq` and `awk`

**Installation:**
```bash
/plugin install adr
```

### Spec (Architecture Spec Library)

Invariants and forward-looking interface contracts as verifiable, sliceable entries:
- **What must not change**, not why we chose it — complements ADR (history) with load-bearing constraints
- **Scope by file globs**: globs match the code; module names are their own drift source
- **`slice <path>...`**: prints the entries constraining those paths, ready to paste into a worker's brief — a spec nobody reads is a document, one that injects itself is a constraint
- **`verify`**: runs every accepted entry's check; a check that would false-positive is downgraded to prose and reported as debt every run
- **Forward-looking contracts**: describe an interface before it exists — the case code cannot cover
- **Domain glossary**: `/spec:glossary` keeps a living glossary of domain terms in `CONTEXT.md` at the repo root

**Installation:**
```bash
/plugin install spec
```

### agent-browser

Browser automation and Playwright test authoring:
- **`agent-browser`**: live browser control via the agent-browser CLI — open URLs, snapshot pages, click/fill/screenshot, inspect elements. Ref-based interaction (`@e1`, `@e2`) from the accessibility tree instead of fragile CSS selectors
- **`playwright`**: write or set up `@playwright/test` E2E tests — specs, locators, assertions, fixtures, config
- **`web-test`**: debug a live page and convert the findings into Playwright regression tests — the debug-to-test workflow

**Installation:**
```bash
/plugin install agent-browser
```

### browser

A browser agents drive while you watch and take over (macOS 14+, [Search](https://github.com/driceroland/Search), Zen, bun, `python3`, Node for `npx`). One skill, `browser`, starts in Search and moves to the agent Zen when Search errors or lacks what the page needs:
- **Search first**: the `search` MCP server (`bin/search-mcp`, vendored verbatim from Search's repo at commit `859c951`, MIT, `bin/search-mcp.LICENSE`) drives tabs of the agent's own in your Search browser — open, read, click, type, press, scroll, wait, screenshot. Re-vendor it when a Search update changes its agent socket. Each connection asks in Search's window first; the agent's tab wears a dot and Stop ends it; logins made there carry over
- **Agent Zen for the rest**: a second Zen on its own profile with WebDriver BiDi and Marionette on, framed in red; `zen-agent start [--headless] | status | stop | headed | headless | open URL`. `zen-agent run SCRIPT.ts` runs an agent-written puppeteer script in one call and prints only what it returns — the route for confirm dialogs, `select`, iframes, uploads, downloads, console and network, JavaScript and batch work, which Search refuses or fails at
- **zen MCP**: Mozilla's `firefox-devtools-mcp` in connect-existing mode, cut to its page, snapshot and session tools, for a look at an unfamiliar page before scripting it; its input, dialog and upload tools are off because they report success where the page did not change, and with them on an agent picks Zen over Search for plain clicks
- **Cookies on approval**: `zen-agent cookies DOMAIN` copies one domain's cookies from your everyday Zen profile into the agent Zen; never pre-approved. Logins do not cross between the two browsers otherwise
- **Secrets stay with you**: the agent stops before logins, 2FA, payments and any step that generates or reveals an API key or token, and hands them to you
- **Rex redirect**: `zen-agent setup-shell` makes an agent's `open URL` / `$BROWSER URL` in Rex shells land in the agent Zen; human shells are untouched. Re-run it after a plugin update

Turn on Search's Settings › About › Developer › "Let coding agents use Search" first. Not on Linux.

pi and omp can use the Search server too; point them at this checkout's `browser/bin/search-mcp`, not the plugin cache, whose path carries the version. pi: `pi mcp add search -- <checkout>/browser/bin/search-mcp`. omp: a `search` entry under `mcpServers` in `~/.omp/agent/mcp.json`. Search's "Always allow" covers only Claude Code's `claude`, so they are asked on every connection.

**Installation:**
```bash
/plugin install browser
```

### Hook Guard

One-stop hook setup assistant for Claude Code projects:
- **Auto-Detection**: Detects project language, toolchain (ruff/eslint/clippy/prettier/rustfmt/pytest/vitest...), VCS type, and existing hooks
- **Pre-commit Scripts**: Generates `.githooks/pre-commit` with security checks (secrets, private keys, sensitive files), file integrity checks (large files, merge conflicts, line endings), and structure checks (no-commit markers, syntax validation, lock sync)
- **One Gate for Every Committer**: Lint, format, and test run in pre-commit for Claude Code too; no Claude Code hooks are generated
- **Conventional Commits**: Optional `.githooks/commit-msg` validation
- **Team-Shareable**: Uses `core.hooksPath` pointing to `.githooks/` (committed to repo)
- **3 Skills**: `setup` (detect + generate), `doctor` (health check), `update` (diff + refresh)

**Installation:**
```bash
/plugin install hook-guard
```

### Fizzy

Interact with [Fizzy](https://fizzy.do) via the Fizzy CLI for project management:
- **Full CLI Coverage**: Boards, cards (20 subcommands), columns, comments, steps, reactions, tags, users, notifications, pins, webhooks, account settings
- **Search & Filter**: Full-text search, time-based filters, assignee/tag/column filtering
- **File Uploads**: Inline images and background images via signed uploads
- **Board Migration**: Copy boards across accounts with `--dry-run` support
- **Prerequisites**: `fizzy` CLI installed and authenticated (`fizzy setup`)

**Installation:**
```bash
/plugin install fizzy
```

### Obsidian Workspace

Personal Obsidian vault project management through the Obsidian CLI:
- **Issue Pane** (`/issue`): Claude Mod pane for listing a view of the project's dashboard and reading a card's details — coloured status and priority labels, an Acceptance Criteria count, Mermaid blocks drawn as text diagrams (`uvx termaid`), and an **Open in browser** Button that renders the card through viz, and a **Work on this card** Button that sends a prompt to start the card in the same session (its text can be overridden per project or per user); the pane rereads every 5 seconds while open
- **Project Management** (`/obw:pm`): The one command; files tasks and docs under `pm/<project>/` by their content; guided setup of `.obsidian.yaml` and migration; task/doc lifecycle, Bases dashboards, wikilink cross-references; split a spec into blocking tickets
- **Pm Tools** (`mcp__obw__pm_tick`, `pm_note`, `pm_status`): Claude ticks an acceptance criterion, appends a Notes line or sets a card's status in one tool call; each writes through one `obsidian eval` and reads the card back
- **Prerequisites**: Obsidian app + CLI enabled, `.obsidian.yaml` config in project root; the Issue Pane also needs Claude Code 2.1.287 or later, with uv and viz optional

**Installation:**
```bash
/plugin install obsidian-workspace
```

### pi-dispatch (Experimental)

Offload heavy work to [pi](https://github.com/earendil-works/pi) cheap/fast models so Claude only writes briefs and reviews summaries — saving tokens:
- **`agents/reviewer.md`**: independent contract judge — given ONLY the contract, the deliverable paths, and the check output, returns an evidence-backed PASS/FAIL per clause; never sees the worker transcript, never runs offload verbs. Main runs the `pi-agent.sh` verbs and dispatches the reviewer itself.
- **`pi-agent.sh`**: name-addressed unified verbs (`start/send/poll/peek/ls/stop/watch`) mirroring native sub-agent UX; `send` resumes a finished worker's session, `watch` feeds the Monitor tool for push notifications
- **`pi-dispatch.sh`**: launches one brief on a cheap/fast pi model in the background (routed by one `PI_DISPATCH_CMD`), returns a run handle instantly — dispatch N briefs for parallel fan-out
- **`pi-poll.sh` / `pi-stop.sh`**: idempotent one-line status polls and group-kill cancel; `pi-worktree.sh` isolates parallel code-writing tasks in git worktrees
- **Claude reviews, workers write**: main thread issues briefs, collects diffs/summaries, and does the final review — all reading/reasoning/generation happens inside pi, off Claude's context
- **Prerequisite**: `pi` CLI installed and authenticated (`PI_DISPATCH_CMD` selects another pi-compatible binary such as omp)

**Installation:**
```bash
/plugin install pi-dispatch
```

### agy-dispatch (Experimental)

Second-opinion code review and delegated tasks from the [Google Antigravity CLI](https://antigravity.google) (`agy`):
- **`agy-review` skill**: runs the official `agy` binary read-only (`--mode plan`, `claude-opus-5-5-high`) on `git diff HEAD` or any `git diff` arguments, and returns findings as JSON (file, line, issue, severity) enforced by a fixed schema
- **`agy-delegate` skill**: hands one task to agy (`claude-sonnet-5-5-medium`, writes fenced to the worktree by macOS `sandbox-exec`) in a throwaway git worktree started from `HEAD`; the change comes back as a diff and as one commit on an `agy/<name>` branch for Claude to review, squash-merge or delete; long tasks run as Claude Code background tasks, several in parallel
- **Workspace guard**: HEAD, tracked changes and non-ignored untracked files of your checkout (and, for delegation, its branches and tags) are compared before and after each run; any change is an error
- **Fails fast**: not signed in, quota exhausted, timeout and off-schema output each exit with their own code instead of hanging
- **A supplement, not a gate**: agy's Opus reviewing Claude's Opus is the same model family
- **Prerequisite**: `agy` installed and signed in (`agy login`), and `jq`. The plugin never reads agy's credentials

**Installation:**
```bash
/plugin install agy-dispatch
```

### muster (Experimental)

Unattended Claude workers over [ACP](https://agentclientprotocol.com) (claude-agent-acp, pinned by version): a coordinator dispatches headless workers, each optionally under a permission fence, and collects their result from a report file muster writes from each worker's final message:
- **Ticket check**: before `run`, the coordinator has the `muster:contract-check` agent read the ticket and repository in a fresh context and report false premises, conflicts, gaps and unmeetable checks; its findings are advice the coordinator verifies, not a gate
- **Permission fence**: workers run in default mode with no setting sources; only one-time allow and reject decisions are answered
- **Model and effort per dispatch**: `--model` takes an alias (`haiku`, `sonnet`, `opus`, `fable`), since the adapter offers the newest models only under them, and the optional `--effort` sets how hard that model works; a value the adapter does not offer is refused with the offered values and their display names
- **Event log**: every worker run records its events for replay after the fact
- **Run log**: muster appends one JSON line per turn start, turn end, settled permission request and clean to `log.jsonl` in its base directory (`MUSTER_HOME`, or `~/.cache/muster`), beside `runs/`; each line names the run's `project` (its main checkout, even when `--repo` is a linked worktree); it holds the full ticket, follow-up and report text, and outlives `muster clean`, so runs can be compared later and a turn with a start but no end marks a run that crashed
- **File-based escalation**: when a worker needs a human, the client writes `QUESTION-<n>.json` and the request blocks until `ANSWER-<n>.json` exists
- **Report-file completion**: a run is done when the report muster writes from the worker's final message of a turn says DONE on its first line
- **One client per turn**: the client exits when the worker's turn ends, so a done run can be cleaned at once; `muster followup NAME TEXT` starts a new client that resumes the same session for the next turn and blocks until it ends
- **Progress band**: a Claude Mod band above the prompt lists the title, task-list progress and state of each in-flight run this session dispatched, and needs Claude Code 2.1.304+
- **Runs pane**: `/muster-runs` opens a pane; the pane lists the runs this session dispatched until they are cleaned, grouped by the `--issue` URL each was dispatched with; arrows and Enter fold an issue, show a run's report, BLOCKED reason, open questions, where its plan stands and what the worker last said, open the issue link, or put a line about the run in your prompt for the coordinator
- **Own clone per run**: each worker runs in a `git clone --no-hardlinks` of your repo under the run directory, so nothing it runs can move your refs, as long as your repo is outside `/tmp`, `/private/tmp` and `$TMPDIR` (`muster run` refuses one under them); muster fetches its `muster/<name>` branch back at the end of every turn, and cleanup is `muster clean NAME`, which removes the run directory once the turn has ended and refuses one whose branch could not be fetched back; `muster status` shows `deps=<copied>/<total>`, how many of the directories holding a lockfile had their dependencies copied into the clone, when the run records them

Bash runs inside Claude Code's OS sandbox: Bash writes are confined to the worktree and the system temp directories, plus a per-run tool cache so `npm install` and `bun install` work, and reads are not confined, except for credential stores (`~/.npmrc`, `~/.config/gh`, `~/.git-credentials`, `~/.config/git/credentials`, `~/.netrc`, `~/.aws`, `~/.docker/config.json`, `~/.ssh`, `~/.pi`, `~/.config/gcloud`, `~/.kube`, `~/.cargo/credentials.toml`, `~/.pypirc`, `~/Library/Keychains`), which are denied. The list is best-effort: it does not follow symlink targets or env overrides such as `XDG_CONFIG_HOME`. Network for Bash and web fetch alike is limited to a built-in allowlist (registry.npmjs.org only; github.com is off it so a worker cannot push with your git credentials), extendable per dispatch through `MUSTER_ALLOW_HOSTS`; a host off the list, and any web search, is refused without a question. The worker's tools are a fixed list with claude.ai connectors off. `muster run` refuses a `--repo` or `MUSTER_HOME` under `/tmp`, `/private/tmp` or `$TMPDIR`, because the sandbox leaves those writable and a worker could then write the repository's refs or answer its own questions. `muster run --unfenced` drops the sandbox and leaves the clone as the only isolation, for a ticket whose checks the sandbox cannot run, such as a suite that starts its own `sandbox-exec`.

**Installation:**
```bash
/plugin install muster
```

### Wizard

Generate an interactive bash wizard that walks a human through steps only they can perform — ported from [mattpocock/skills](https://github.com/mattpocock/skills) (`wizard`), MIT, Copyright (c) 2026 Matt Pocock:
- **Human-only stages**: Dashboard logins, credential capture, CI secret writes, one-off migrations — never the steps the agent can run itself
- **Template UX**: Stage progress, confirmation gates, cross-platform URL opening, hidden secret entry, idempotent `.env` upserts, `gh secret`/`gh variable` writes
- **Author stages only**: Copy the library template; do not hand-edit above the `STAGES` marker
- **Ephemeral by default**: Built for one run and deleted when done; commit only as a repeatable setup path

**Installation:**
```bash
/plugin install wizard
```

### Diagnose

Confirm the cause of a bug and leave one failing test on a branch — ported from [mattpocock/skills](https://github.com/mattpocock/skills) (`diagnosing-bugs`), MIT, Copyright (c) 2026 Matt Pocock:
- **Own worktree**: diagnosis runs on a throwaway worktree; the current checkout stays untouched
- **Stops at red**: a confirmed cause plus one failing test; applying the fix is the main session's work
- **Read the branch**: the branch is a source to read from, not something to check out
- **Two entries**: `/diagnose:diagnose` asks before it starts; `/diagnose:diagnose-now` starts immediately

**Installation:**
```bash
/plugin install diagnose
```

### omp-quota

Every omp provider's remaining quota inside the session, as a Claude Mod (needs Claude Code 2.1.287 or later):
- **`/quota`**: toggles a compact table above the prompt, one line per provider with every window's share and time to reset
- **`/quota refresh`**: runs `omp usage invalidate`, then fetches fresh quota without a model turn
- **Toast**: one in-session toast when a provider's status worsens from `ok`

**Installation:**
```bash
/plugin install omp-quota
```

### calendar

Upcoming Google Calendar events inside the session, as a Claude Mod (needs Claude Code 2.1.287 or later and the claude.ai Google Calendar connector):
- **`/cal`**: toggles a band above the prompt listing the next 7 days of events from every calendar you can see
- **`/cal N`**: lists the next N days (1–31) and remembers the choice
- **`exclude_calendars`**: plugin option naming calendars to leave out

**Installation:**
```bash
/plugin install calendar
```

### games

Mini games to play in a pane while Claude works, as a Claude Mod (tested on Claude Code 2.1.291); see [games/README.md](games/README.md) for how to play each:
- **`/2048`**: opens a 2048 pane that takes the keys at once, even mid-turn; `w` `a` `s` `d` move, `n` starts over, `q` closes
- **`/mines`**: opens a 9×9 Minesweeper pane the same way; `w` `a` `s` `d` move the cursor, `e` digs, `f` flags
- **`/dino`**: opens Chrome's offline dino runner with cacti and birds; click the pane once, then space or ↑ jumps and ↓ ducks
- **`/gomoku solo`**: Gomoku against the computer, offline
- **`/gomoku new`** / **`/gomoku join <code>`** / **`/gomoku match`**: Gomoku against a friend by room code, or whoever is waiting, through the shared relay at `games-relay.musingfox.com`; a toast says when it is your turn
- **Esc**: hands the keys back to the prompt and leaves the board in place; the game's command takes them again
- **Best score**: 2048's and the dino's are kept across sessions

**Installation:**
```bash
/plugin install games
```

### flashcards

Review cards generated from your repo's specs, ADRs and vault task cards, as a Claude Mod (see [flashcards/README.md](flashcards/README.md)):
- **`/cards build`**: sends up to 20 changed sources to a background Haiku in batches of 10; the deck is kept outside the repo
- **`/cards`**: opens a review pane that deals the due cards with a Leitner schedule, without model tokens; `f` flips, `1` `2` `3` rate, `q` closes

**Installation:**
```bash
/plugin install flashcards
```

### mermaid-inline

Every ```` ```mermaid ```` block Claude writes drawn as plain box art in place in the transcript, as a Claude Mod (needs Claude Code 2.1.287 or later); a fork of [claude-mermaid](https://github.com/galElmalah/claude-mermaid) (MIT):
- **Drawn**: flowchart, sequence, class, state and xychart; every other kind, and ER, keeps its fence
- **Wide characters**: CJK labels count as two columns, so box borders line up
- **`/mermaid-inline ascii|lr on|off`**: plain ASCII art, and whether top-down diagrams may be laid out sideways
- **Too wide**: drawn again with compact padding; still too wide, it is cut and **`/mermaid-inline open`** shows it in the browser

**Installation:**
```bash
/plugin install mermaid-inline
```

### wrap-up

Close out a task and score the session in one pass:
- **`/wrap-up:wrap-up`**: reads the conversation and the working tree, lists only the close-out operations that have evidence (stale docs, commit, push/release, task card, memory, config), runs the ones you tick, and reports each with its receipt
- **Score on every run**: the same tick dialog asks for a 1-5 score with a proposed reason, written to `~/.claude/usage-data/ratings.jsonl` before anything else runs; running wrap-up again re-scores, and the last score for a session wins
- Ratings are input for a separate review of past sessions; nothing in this plugin acts on them

**Installation:**
```bash
/plugin install wrap-up
```

### quickbar (Experimental)

The slash commands and agents you use most, one press away, as a Claude Mod:
- **Band**: up to ten Buttons above the prompt, pinned entries first and the rest by how often you used them; a press runs the entry, and so does its letter (q w e r t y u i o p) once ctrl+x tab focuses the band
- **Recording**: every slash command you type and every agent you mention (`@"Explore (agent)"`) counts once, kept across sessions and projects; runs started by other plugins do not count
- **A press**: a command runs as if you typed it, unless most of the times you typed it carried arguments, when it goes into the prompt box instead (drawn with a trailing `…`); `/quickbar run|fill|auto /command` overrides that; a run `/rex` lets the agent open a Rex pane for what it just asked you to run, and an agent puts its mention in the prompt box, for you to add the task and send
- **`/quickbar`**: lists the ranking; `/quickbar pin|unpin|forget /command` or `@agent` manages it

**Installation:**
```bash
/plugin install quickbar
```

## Plugin Development

This repository serves as both a marketplace and a development workspace for custom Claude Code plugins.

### Structure

Every plugin directory carries `.claude-plugin/plugin.json`; the rest is its components.

Once per clone, run `git config core.hooksPath .githooks`. The hooks enforce Conventional
Commit subjects and bump a plugin's patch version in the commit that changes it, so a
single `git push` ships an update Claude Code will refresh.

```
cc-plugins/
├── .claude-plugin/marketplace.json   # Marketplace configuration
├── .claude/skills/marketplace/       # Repo-internal: add/modify a plugin, version bump, sync
├── .githooks/                        # commit-msg, pre-commit (version bump), post-commit, pre-push (guard)
├── adr/                skills: adr · hooks: guard-adr · scripts: adr-status.sh, adr-field.sh · tests
├── agent-browser/      skills: agent-browser, playwright, web-test
├── agy-dispatch/       skills: agy-review, agy-delegate · scripts: agy-review.sh, agy-delegate.sh · tests
├── apple-podcasts/     skills: apple-podcasts-fetch
├── browser/            skills: browser · bin: search-mcp, zen-agent, open · lib · .mcp.json · package.json
├── calendar/          hooks: register (Claude Mod) · tests
├── diagnose/           skills: diagnose, diagnose-now · docs, scripts, tests
├── fizzy/              skills: fizzy
├── games/             hooks: register (Claude Mod) · relay (Cloudflare Worker) · tests
├── flashcards/        hooks: register (Claude Mod) · tests
├── hook-guard/         skills: hook-guard
├── mermaid-inline/     hooks: register (Claude Mod) · tests
├── method/             skills: method · scripts · tests
├── muster/             skills: muster · agents: contract-check · hooks: register (Claude Mod) · src, e2e, tests
├── obsidian-workspace/ skills: pm · templates, tests · hooks: register (Claude Mod)
├── omp-quota/          hooks: register (Claude Mod) · tests
├── quickbar/           hooks: register (Claude Mod) · tests
├── pi-dispatch/        skills: pi-dispatch · agents: reviewer · scripts, shims, extensions, tests
├── spec/               skills: spec, glossary · scripts: spec.sh · tests
├── viz/                skills: viz-inline, viz-render · lib, tests
├── wizard/             skills: wizard
├── wrap-up/            skills: wrap-up · scripts: rate.mjs
└── README.md
```

## License

MIT License - Personal use and modification encouraged
