---
name: agy-delegate
description: >-
  Delegate a self-contained coding task to the Google Antigravity CLI (agy), which edits
  files in an isolated git worktree and returns its change as a diff on an agy/<name>
  branch. Use when the user asks to hand a task to agy or Antigravity.
---

# agy-delegate

1. Commit or stash nothing on the user's behalf. The worktree starts from `HEAD`, so
   uncommitted changes are not visible to agy; if the task needs them, tell the user.
2. Write a task agy can finish without asking anything: the goal, the files involved,
   the done condition, and the command that checks it.
3. Run it from inside the repository, with a Bash timeout of 600000 ms:

   ```bash
   "${CLAUDE_PLUGIN_ROOT}/scripts/agy-delegate.sh" <name> "<task>"
   ```

   `<name>` matches `[a-z0-9-]+` and becomes branch `agy/<name>`. Stdout is one JSON
   object: `branch`, `base`, `summary` (agy's own reply) and `diff`. The exit codes
   are listed at the top of `scripts/agy-delegate.sh`.

## Long or parallel tasks

A task that may run past nine minutes goes to the background: run the same command
with `AGY_DELEGATE_TIMEOUT=3600s` in front of it as a background task (the Bash tool's
`run_in_background: true`, or in a REPL a short timeout that moves it to the
background). Claude Code reports when it finishes, with its exit code; its output file
then starts with the same JSON, or the error line, and the harness may append a closing
line such as `[exited with code 0]`. Several tasks can run at once under
different names, each in its own worktree. An unattended session (`claude -p`, the
Agent SDK) stops background commands after 30 minutes by default
(https://code.claude.com/docs/en/tools-reference).

## Using the result

- Review the diff yourself before anything else. agy's summary is its own claim; run
  the task's check against the branch before telling the user it works.
- The diff holds every file agy left that the repository does not ignore, build
  artifacts such as `__pycache__/` included. Drop those before merging.
- To take the change, run `git merge --squash agy/<name>` and commit it normally, so
  the repository's hooks run. To drop it, run `git branch -D agy/<name>`. Either way
  the branch is yours to clean up.
- Exit 6 means the user's checkout or its branches changed while agy ran. Stop and show
  the user `git status` and `git branch`; do not repair it silently.
- Exit 3 means agy is not signed in; the user runs `agy login` in a terminal. Exit 4
  means the quota for that model group is spent; report the reset time from
  `agy usage` rather than retrying.
