---
name: adr
description: >-
  This skill should be used when the user asks to "write an ADR", "record this decision",
  "create a decision record", "list ADRs", "supersede ADR-0007", "deprecate an ADR",
  "audit our ADRs", "should this be an ADR", or refers to `docs/decisions/` / MADR
  files, or when the work at hand would change or contradict an existing ADR. Screens decisions against a three-condition warrant test, then creates, lists,
  supersedes, deprecates, and audits Architecture Decision Records (MADR 4.0) with
  auto-numbering, directory detection, and cross-reference consistency. For an
  invariant that must hold across runs rather than a past choice, use spec.
---

# ADR Lifecycle Management

Manage Architecture Decision Records using MADR 4.0 format with full cross-reference consistency enforcement.

## Immutability

An ADR records why a decision was made at the time. Once its status leaves `proposed`, its file is never edited: not to amend it, add a note, correct a fact, or bring it in line with the code. The one change it takes is its status, through `bash "${CLAUDE_PLUGIN_ROOT}/scripts/adr-status.sh" <adr-file> <new-status>`, which allows `proposed` to `accepted` or `rejected`, and `accepted` to `deprecated` or `superseded by [ADR-NNNN](file)`, and sets `date`.

When the work at hand conflicts with an accepted ADR, change neither side yet. Report the conflict and have the direction researched first. If the new direction stands, record it as a new ADR that supersedes the old one (operation 3).

This plugin's PreToolUse hook blocks Edit and Write on an ADR past `proposed`. Do not route around it through Bash.

## Directory Detection

Auto-detect the ADR directory by scanning (in order):
1. `docs/decisions/`
2. `docs/adr/`
3. `adr/`
4. `decisions/`

Use Glob: `{docs/decisions,docs/adr,adr,decisions}/[0-9][0-9][0-9][0-9]-*.md`

If no directory found and user wants to create an ADR, ask which location to use.

## MADR 4.0 Format

### Frontmatter

The fields and their meaning are MADR 4.0's. Every field is optional there; omit one that has no value rather than leave it as `""`.

```yaml
---
status: proposed
date: YYYY-MM-DD
decision-makers: {the user}
---
```

- `status`: `proposed` | `rejected` | `accepted` | `deprecated` | `superseded by [ADR-NNNN](file)`
- `date`: when the decision was last updated, which is its creation and then each status change.
- `decision-makers`: everyone involved in the decision. Default to the user, read from `git config user.name`, unless the user names others.
- `consulted` (two-way communication) and `informed` (one-way): add only when such people exist.

### File Naming

- Pattern: `NNNN-kebab-case-title.md`
- 4-digit zero-padded number
- Scan existing files to determine next number

### Template

Read `${CLAUDE_PLUGIN_ROOT}/skills/adr/references/madr-template.md` for the full MADR 4.0 template.

---

## Decision Warrant Test

An ADR earns its place only when all three conditions hold. One missing and the answer is: do not write one.

1. **Hard to reverse** — changing your mind later carries a real cost.
2. **Confusing without context** — a future reader will ask "why was it done this way?"
3. **A genuine trade-off existed** — alternatives were actually on the table, and one was chosen for a stated reason.

Write ADRs sparingly. When a decision is borderline, it fails.

Where a failed decision goes instead:
- Fails 1 or 2 — the decision is cheap to undo, or its reason is self-evident. No record needed; a plain doc if someone still wants it written down.
- Fails 3 — nothing was ever weighed, so this is a constraint that must hold, not a choice that was made. Use `spec`.

Conditions adapted from [mattpocock/skills](https://github.com/mattpocock/skills) `domain-modeling` (MIT).

---

## Operations

### 1. Create New ADR

1. Apply the Decision Warrant Test. If a condition fails, name which one, point to where the decision belongs instead, and stop — continue only if the user reaffirms. The bootstrap ADR in step 3 is exempt: it records the format itself, not a decision under review.
2. Detect ADR directory (or ask user to choose if none exists)
3. If this is the first ADR in the directory, create the bootstrap ADR first (see below)
4. Scan existing `[0-9][0-9][0-9][0-9]-*.md` files, determine next number
5. Generate kebab-case filename from the title
6. Read the template from `${CLAUDE_PLUGIN_ROOT}/skills/adr/references/madr-template.md` and apply with today's date
7. Search existing ADR titles for keyword overlap and suggest related ADRs
8. Present the created file path

### Bootstrap ADR (First Use)

When no ADRs exist yet, read `${CLAUDE_PLUGIN_ROOT}/skills/adr/references/bootstrap-adr.md` and create `0000-use-madr.md` from its content, replacing `{today}` with the current date.

---

### 2. List ADRs

1. Glob for `[0-9][0-9][0-9][0-9]-*.md` in the ADR directory
2. Read each file's YAML frontmatter (`status`, `date`) and first `# ` heading
3. Display as table:

```
| #    | Title                  | Status                     | Date       |
|------|------------------------|----------------------------|------------|
| 0000 | Use MADR 4.0 for ADRs | [accepted]                 | 2025-03-16 |
| 0001 | Use PostgreSQL         | [superseded -> ADR-0003]   | 2025-01-10 |
| 0002 | REST API Design        | [accepted]                 | 2025-02-01 |
| 0003 | Use SQLite             | [accepted]                 | 2025-03-15 |
```

4. If supersession chains exist, show them: `0001 -> 0003`
5. Summary: `Total: 4 | accepted: 2 | proposed: 0 | superseded: 1 | deprecated: 0`

---

### 3. Supersede ADR (Core Feature)

This is the most critical operation. Execute ALL steps in order.

#### Step 1 — Validate

- Locate the old ADR by number (e.g., "ADR-3" resolves to `0003-*.md`)
- Read its frontmatter, verify current status
- If it is not `accepted`, stop: only an accepted ADR can be superseded. A superseded one takes no further status; supersede its successor instead
- Extract its title for references

#### Step 2 — Create new ADR

- Follow the "Create New ADR" flow
- If the replacement fails the Decision Warrant Test, there is no new decision to record — deprecate the old ADR instead of superseding it, and switch to the Deprecate operation
- In the "More Information" section, add: `Supersedes [ADR-NNNN](old-adr-file.md)`

#### Step 3 — Mark the old ADR superseded

Once the user accepts the new ADR, run `bash "${CLAUDE_PLUGIN_ROOT}/scripts/adr-status.sh" <new-adr-file> accepted`, then `bash "${CLAUDE_PLUGIN_ROOT}/scripts/adr-status.sh" <old-adr-file> "superseded by [ADR-{new}]({new-adr-file.md})"`. The script refuses to point at an ADR that is not accepted. It changes only the status and `date`; nothing else in the old file changes.

#### Step 4 — Full repo cross-reference scan

Search the ENTIRE repository for references to the old ADR using a 4-layer pattern:

**Layer 1 — Filename**: Grep for the old ADR filename
```
pattern: 0003-use-postgresql\.md
```

**Layer 2 — ADR-N marker**: Grep for ADR number in various formats
```
pattern: ADR[-\s]?0*3\b
(matches: ADR-3, ADR-0003, ADR 3, ADR-03)
```

**Layer 3 — Markdown link**: Grep for links containing the ADR number
```
pattern: \[.*?\]\(.*?0003-.*?\)
```

**Layer 4 — Title substring**: Grep `.md` files only for the old ADR's title
```
pattern: "Use PostgreSQL" (exact title, .md files only to reduce noise)
```

**Exclude** from all searches:
- The old and new ADR files themselves
- Directories: `node_modules/`, `.git/`, `target/`, `dist/`, `build/`, `vendor/`, `.agents/`

#### Step 5 — Categorize results

Group matches into categories and present as table:

| Category | Files Found | Default Action |
|----------|-------------|----------------|
| Other ADR files | `0005-api-versioning.md` | Leave as written (immutable) |
| Documentation (non-ADR `.md`) | `docs/setup.md` | Auto-update |
| Source code comments | `src/db.ts` | Add notice |
| Config files | `config.yaml` | Skip — manual review |

Use AskUserQuestion per category, except other ADR files, which are never edited, for the user to choose:
- **Auto-update**: Replace old ADR references with new ADR
- **Add notice**: Append the notice after the reference
- **Skip**: Leave unchanged, flag for manual review

#### Step 6 — Execute updates

For **auto-update** targets:
- In docs: replace ADR number references and update links

For **add notice** targets:
- Append the notice `(superseded — see [ADR-NNNN](path))` after each reference. `path` is relative to the file that holds the notice; every markdown link written or updated in this step follows the same rule.

#### Step 7 — Verify

Run the broken-links and stale-references checks from `${CLAUDE_PLUGIN_ROOT}/skills/adr/references/audit.md` on every file Step 6 changed. Fix each finding and re-run until both are clean. A reference the user chose to skip in Step 5 is expected to stay stale; list it in the report.

#### Step 8 — Report

```
Supersession Complete:
  Created:    ADR-0007: Use SQLite (0007-use-sqlite.md)
  Superseded: ADR-0003: Use PostgreSQL (0003-use-postgresql.md)

Cross-Reference Updates:
  Auto-updated:  3 files
  Notice added:  1 file
  Skipped:       1 file (manual review needed)
    - config/database.yaml (line 12)
```

---

### 4. Deprecate ADR

Simpler than supersession — no replacement ADR is created.

#### Step 1 — Validate

- Locate the ADR by number
- Read its frontmatter and verify its status is `accepted`; the script refuses any other
- Extract its title

#### Step 2 — Mark it deprecated

Run `bash "${CLAUDE_PLUGIN_ROOT}/scripts/adr-status.sh" <adr-file> deprecated`. It changes only the status and `date`.

#### Step 3 — Cross-reference scan

Run the same 4-layer search as supersede Step 4, but use **add notice** as the default action for every category except other ADR files, which stay as written:
- Append the notice `(deprecated)` after each reference found

Present findings and ask user per category whether to add notice or skip.

#### Step 4 — Verify

Run the broken-links and stale-references checks from `${CLAUDE_PLUGIN_ROOT}/skills/adr/references/audit.md` on every file Step 3 changed. Fix each finding and re-run until both are clean; skipped references are listed in the report.

#### Step 5 — Report

```
Deprecation Complete:
  Deprecated: ADR-0005: Legacy Auth (0005-legacy-auth.md)

Cross-Reference Updates:
  Notice added:  2 files
  Skipped:       1 file (manual review needed)
```

---

### 5. Audit ADRs

Read `${CLAUDE_PLUGIN_ROOT}/skills/adr/references/audit.md` and run its checks.
