---
name: agy-review
description: >-
  Get a second-opinion code review of the current git diff from the Google Antigravity
  CLI (agy), returned as JSON findings with file, line, issue and severity. Use when the
  user asks for an agy or Antigravity review, or for an outside second opinion on a diff.
---

# agy-review

Run, from inside the repository, with a Bash timeout of 600000 ms:

```bash
"${CLAUDE_PLUGIN_ROOT}/scripts/agy-review.sh" [git-diff-args...]
```

With no arguments it reviews `git diff HEAD`: staged and unstaged changes to tracked
files. Untracked files are not in that diff; pass other `git diff` arguments, such as
`main...HEAD`, to review a branch. Stdout is one JSON object matching
`scripts/review-schema.json`; the exit codes are listed at the top of
`scripts/agy-review.sh`.

agy runs in plan mode with `claude-opus-5-5-high` and must not change files. The script
compares the working tree before and after and exits 6 if anything moved.

## Reading the result

- Verify each finding against the code before acting on it or repeating it to the user.
- Treat the review as a supplement, never as the only gate. agy's default model is the
  same Opus family that likely wrote the change, so it shares the writer's blind spots;
  an empty findings list is not evidence that the change is correct.
- Exit 3 means agy is not signed in. Tell the user to run `agy login` in a terminal;
  never touch agy's credential files.
- Exit 4 means the agy quota for that model group is spent. Report it and the reset
  time from `agy usage`; retrying will not help.
