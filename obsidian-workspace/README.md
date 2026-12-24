# Obsidian Workspace

Project-scoped Obsidian vault project management for Claude Code. The `/obw:pm` skill owns folder layout + file templates + PM conventions, while the `/issue` Claude Mod lists a view of the project's dashboard in a pane; vault I/O runs through the Obsidian CLI, deferring to the official `obsidian:obsidian-cli` skill for syntax. The skill file is kept small so it doesn't burn your context budget.

Plugin identifier: `obw` (invoked as `/obw:pm` or via natural language).

## Skills

| Skill | Purpose |
|-------|---------|
| `/obw:pm [intent]` | The one command. Files what you write under `pm/<project>/` by its content (`tasks/` for work to do, `docs/` for anything to read later); task / document lifecycle; split a spec into blocking tickets; workspace setup and migration when config is missing or you ask for it |

## How It Works

- **Vault I/O** goes through the `obsidian` CLI, run directly in the main context (no sub-agent). This plugin does not duplicate CLI syntax; it defers to the official `obsidian:obsidian-cli` skill and `obsidian help`.
- **Templates** (`task`, `doc`) live in your vault's Obsidian Templates folder. During setup the plugin copies starter files from `templates/` only if the same name doesn't already exist — it never overwrites your edits.
- **Dashboards** are **Obsidian Bases** (`.base` files — core in Obsidian 1.9+) generated from plugin-internal templates via shell substitution, so contents never enter Claude's context.

## Issue Pane

Run `/issue <view>` to list a view from the configured project's `dashboard.base`, created by `/obw:pm`, then select one to read its title, status, priority, and markdown body in the same pane. `/issue` with no argument opens the All Tasks view as a Button list under the view picker, on every surface: cards grouped by status (todo, in-progress, blocked, done), each heading with its card count, each row reading `[H|M|L] <title>  <tags>` sorted by priority, and `done` folded at the start. The pane takes the keys when it opens: ↑↓ move the focus ring (and the window follows it), Enter opens a card or folds a heading, and Escape closes the pane. `f` focuses the filter field, which narrows the list to cards whose title or tags contain what you type; Enter or ↓ there hands the keys back to the first match. `p` cycles the priority filter, `s` switches the order inside each group between priority and title, and `x` clears the filters while any is set. The filter, the folds and the sort stay for the session. The pane rereads the vault every 5 seconds while it is open. Arrow keys walk the list in the terminal; elsewhere Tab and touch do. Other views stay flat lists. A dashboard without All Tasks opens Active and says to run `/obw:pm refresh dashboard`. The pane reports missing configuration, unavailable CLI output, and missing cards in place without adding vault content to the conversation.

A card opened from the list, or by `/issue <card>` while All Tasks is shown, takes the whole pane under a `list ›` breadcrumb and a **back** Button. Escape or `b` goes back, one card at a time, to the list with the focus on the row you left. The card's `parent`, `blocked_by` and `related` links are Buttons that open the linked card; a link to a note outside All Tasks, a doc for example, shows as dim text. A thin rule sets the card off from the header. Status and priority are coloured labels, followed by an `AC <checked>/<total>` count when the card's Acceptance Criteria section has checkboxes. Colours are Claude Code theme keys, so the pane follows your `/theme`. Errors are drawn in the error colour; progress and empty-list notices stay dim. In the terminal, the **Work on this card** Button sends Claude a prompt to work on the card in this session and then reads `Sent to Claude.` until the next `/issue`; if the send fails the Button comes back under an error line. The prompt text can be overridden by `pm.work_prompt` in `.obsidian.yaml` or by the `work_prompt` plugin option in `/config`, the project value first; `{card}` in the text becomes the card's vault path and `{vault}` the vault, and `.obsidian.yaml` is read again at each press.

Mermaid blocks in the card body are drawn in the pane as text diagrams by `uvx termaid@0.9.0`, which needs [uv](https://docs.astral.sh/uv/). uv is optional: without it, a block stays the code block it is in the card. A block also stays a code block when its diagram type is not supported, when it starts with a `%%` comment or `---` frontmatter, or when termaid fails, prints nothing, or takes longer than 5 s. The card is drawn first and each diagram replaces its code block when it is ready, so the first run may show the code block until uv has fetched termaid.

A shown card has an **Open in browser** Button that renders the card body, Mermaid included, through the [viz](../viz) plugin's `render.sh`. The Button appears only when viz is installed, found through `installed_plugins.json` under `$CLAUDE_CONFIG_DIR` or `~/.claude`, and only in the terminal. Opening the browser uses macOS `open`; over SSH the pane shows the page's URL instead. The pane reports where the card was rendered, or why it was not. The page opens on the machine running Claude Code: when you reach the session through a terminal multiplexer or relay that does not set the SSH variables (herdr, for example), the browser opens on that host, not on the device you are looking at.

To read the page from another device on your tailnet, proxy viz's port once with `tailscale serve --bg --https=18090 18090`. After each render the pane reads `tailscale serve status --json` and, when a mapping covers the page's port, adds a `Tailnet: https://<machine>.<tailnet>.ts.net:18090/…` line. The pane never creates a mapping itself; without one it shows only the opened page.

Test the plugin with:

```bash
claude plugin test obsidian-workspace
```

The pane needs Claude Code 2.1.287 or later, where Claude Mods are on by default. Built and tested against Claude Code 2.1.287.

## Session Writeback

A session is bound to a task card by a file at `~/.claude-mobile/launches/<session_id>.json` (`cardPath`, `vault`, `project`, `createdAt`, plus `paneId`), or under `$OBW_LAUNCHES_DIR` when that is set. Only cc-mobile writes it, when it starts a session for a card. Three hooks in `hooks/hooks.json` run `hooks/writeback.sh` on every prompt, stop and permission prompt of every session; a session without that file leaves in a few milliseconds and touches nothing. For a bound session they write to the card:

- the first prompt sets `session` and appends `工作中` to `## Agent`;
- each stop appends the reply's first line, and a longer reply's full text goes to `pm/<project>/runs/<card>.md`, linked from that line;
- a permission prompt appends `需要核准`.

Writes go through `obsidian eval` and are read back; a failed write is logged to `~/.claude-mobile/writeback.log` and never blocks the session.

## Pm Tools

The obw Claude Mod registers three tools that Claude can call to change a task card:

- `pm_tick {card, index, checked}` sets one checkbox of the card to `checked`.
- `pm_note {card, line}` adds `line` to the card.
- `pm_status {card, status}` sets the card's status.

`card` is the card's file name without `.md`, such as `a` for `pm/<project>/tasks/a.md`; the project comes from `.obsidian.yaml`. An empty name, a name with `/`, or one with a control character is rejected with `isError` set, and nothing is written. Every result is one JSON line in the tool's text: `{"ok":true,"path":"pm/<project>/tasks/a.md"}` on success, `{"ok":false,"reason":"..."}` otherwise; the platform accepts only text or content blocks as a tool result, so the object is never returned bare.

## Temp-path check

`scripts/temp-refs.sh` reads Markdown on stdin and prints `<line>:<path>` for each path under `/tmp`, `/private/tmp`, `/var/folders`, or any absolute path containing `/scratchpad/` (code blocks included); it exits 1 if it found any. The pm skill runs it on the text it adds or rewrites, so a note copies the facts it needs instead of pointing at a file that will vanish.

Known limit: two write paths skip the skill and so skip this check: `hooks/writeback.sh` (the session's last reply, written to `pm/<project>/runs/<card>.md`) and the `pm_note` tool. Temp paths can still enter the vault through them.

## Prerequisites

- Official `obsidian` plugin (from the `obsidian-skills` marketplace) — declared as a plugin dependency, so it auto-installs with this plugin as long as that marketplace is added (`claude plugin marketplace add`)
- [Obsidian](https://obsidian.md) desktop app running — the `obsidian` CLI talks to the open app. Obsidian Headless (`ob`) only syncs and publishes, so it cannot stand in.
- Obsidian CLI turned on ([help.obsidian.md/cli](https://help.obsidian.md/cli)). The `obsidian` command ships with the Obsidian installer (invoked as `obsidian vault=<name> ...`); do not install the unrelated npm package `obsidian-cli`.
- **Templates** core plugin enabled (required for `/obw:pm` — `task` / `doc` templates)
- **Bases** core plugin enabled (required only for `/obw:pm` dashboards — bundled in Obsidian 1.9+)
- [jq](https://jqlang.org) (required by `/obw:pm` setup, which reads Obsidian's vault list and Templates settings with it)
- [uv](https://docs.astral.sh/uv/) (required by `/obw:pm refresh dashboard`, which compares dashboards through `uv run --with pyyaml`; optional for the `/issue` pane, where it draws Mermaid blocks as text diagrams through `uvx termaid@0.9.0` — without it they show as code blocks)
- [viz](../viz) plugin (optional; enables the `/issue` pane's **Open in browser** Button — without it the Button is not drawn)
- Claude Code 2.1.287 or later (required only for the `/issue` pane; the skills do not need it)

## Installation

```bash
/plugin install obsidian-workspace
```

## Permissions (recommended)

Vault operations shell out to the `obsidian` CLI plus a few Unix helpers. To avoid repeated permission prompts, add these to user `settings.json` (`~/.claude/settings.json`) once:

```json
{
  "permissions": {
    "allow": [
      "Bash(obsidian:*)",
      "Bash(cat:*)",
      "Bash(jq:*)",
      "Bash(cp:*)",
      "Bash(sed:*)"
    ]
  }
}
```

Or run `/fewer-permission-prompts` after a stuck `/obw:pm` setup and it will scan transcripts and propose the same list.

## Configuration

Run `/obw:pm` in a project root. With no config it walks through setup and generates `.obsidian.yaml`:

```yaml
vault: MyVault

pm:
  project: my-project
  # work_prompt: Work on {card} in {vault}.
```

## Vault Layout (`/obw:pm`)

```
pm/
├── dashboard.base        # Cross-project dashboard (optional, Bases)
└── {project}/
    ├── dashboard.base    # Project dashboard (Bases)
    ├── tasks/            # Active tasks
    │   └── archive/      # Completed tasks
    └── docs/             # Docs
```

Every project gets `tasks/`, `docs/`, and `dashboard.base` — setup creates all three up front, so a project is never a bare folder.

Upgrading a vault from before 0.9: run `/obw:pm migrate my obw vault`. It detects the old layout and offers, each separately, to move `archive/` into `tasks/archive/` (through the CLI, so links follow), backfill the `title` property on existing notes, and regenerate the dashboards with the new views. Existing filenames are never renamed.

A plugin update can change dashboard views, formulas, columns, and filters. Run `/obw:pm refresh dashboard` to bring in All Tasks (and any other template change) on an existing vault. The refresh compares `dashboard.base` with every template version as parsed YAML. A dashboard identical to one of them is regenerated at once; one with hand edits lists them, warns that regenerating overwrites them, and asks first.

## Filenames

All notes are named `<title>.md` in kebab-case, using only `a-z`, `0-9`, `-`, `_` and `.` (`Implement Auth` → `implement-auth.md`), for both tasks and docs. A title in another language gets an English filename and stays as written in `title`. Because Obsidian's `{{title}}` resolves to the filename, the human-readable title lives in the `title` property — that is what the dashboards display.

## Property Schema

Dashboards and searches depend on these frontmatter fields. If you edit the installed templates, keep the field names.

- **Task** — `title`, `type: task`, `status` (`todo` / `in-progress` / `blocked` / `done`), `priority` (`high` / `medium` / `low`), `project`, `due` (date), `tags` (list), `parent` (link), `blocked_by` (list of links), `related` (list of links), `session` (the Claude session UUID bound to the task), `created`, `completed`; the task body's `## Agent` section holds one line per event of that session
- **Doc** — `title`, `type: doc`, `project`, `created`, `updated`

## Task Relations

Tasks link to each other by wikilink through three properties — `blocked_by`, `related`, and `parent` (epic → subtask). There is no separate issue ID: the kebab filename is the handle, and Obsidian rewrites links when a note is renamed.

Only one direction is stored. What a task *blocks*, and what its subtasks are, come from Obsidian's backlinks pane — a `blocks` field alongside `blocked_by` would only drift. Adding a blocker sets `status: blocked`; archiving a task lists whatever still depends on it and asks before unblocking. Ticket splitting writes its blocking edges to `blocked_by`; the unblocked frontier is a `search` excluding `-[blocked_by:` wikilinks, not a view.

## Examples

```
/obw:pm new note: API Redesign Proposal
/obw:pm add task implement-auth, high priority, due 2026-05-01
/obw:pm implement-auth is blocked by db-migration
/obw:pm implement-auth is done, archive it
/obw:pm split this spec into tickets
/obw:pm refresh dashboard
```

## Credits

Ticket splitting adapted from [mattpocock/skills](https://github.com/mattpocock/skills) `to-tickets` (MIT, Copyright (c) 2026 Matt Pocock), commit 3cca18b368ae95cdbdebbff572ccafa662551015. Upstream's wide refactor expand-contract sequencing is not imported: the pm skill keeps the three vertical-slice rules plus prefactor and maps blocking edges onto existing `blocked_by`.
