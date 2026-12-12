#!/usr/bin/env bash
# Delegate one task to agy in an isolated git worktree and return its change as a diff.
#
# Usage: agy-delegate.sh <name> <task>
#   <name> matches [a-z0-9-]+ and becomes branch agy/<name>. The worktree starts
#   from HEAD, so uncommitted changes in the current checkout are not included.
# Stdout: {"branch","base","summary","diff"}; summary is agy's final reply.
#   The worktree is removed; the change stays on agy/<name> as one commit on base.
# Exit: 0 ok, 1 usage or environment, 3 agy not signed in, 4 agy quota exhausted,
#       5 agy failed or timed out, 6 the current checkout or its branches changed,
#       8 agy changed nothing. On any non-zero exit no branch is created.
# Env:  AGY_DELEGATE_MODEL (default claude-sonnet-5-5-medium), AGY_DELEGATE_TIMEOUT
#       (default 540s, under the Bash tool's 600 s foreground ceiling so a timeout still
#       reaches exit 5; raise it when the script runs as a background task).
#
# macOS only: agy runs under sandbox-exec and may write only the worktree, the
# repository's git dir, the per-user temp and cache dirs, and its own ~/.gemini.
# agy's own --sandbox and permission modes were measured not to stop writes
# outside the workspace (2026-12-12, agy 1.5.30), so they are not relied on.
#
# Only the agy binary is run; its credentials are never read.

set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

MODEL="${AGY_DELEGATE_MODEL:-claude-sonnet-5-5-medium}"
TIMEOUT="${AGY_DELEGATE_TIMEOUT:-540s}"

[ $# -eq 2 ] || die 1 "usage: agy-delegate.sh <name> <task>"
name="$1" task="$2"
case "$name" in '' | -* | *[!a-z0-9-]*) die 1 "name '$name' must match [a-z0-9-]+ and not start with -" ;; esac
[ -n "$task" ] || die 1 "the task is empty"

root="$(git rev-parse --show-toplevel 2>/dev/null)" || die 1 "not inside a git repository"
command -v sandbox-exec >/dev/null 2>&1 || die 1 "sandbox-exec not found; agy-delegate runs only on macOS"
preflight
branch="agy/$name"
git -C "$root" show-ref --verify -q "refs/heads/$branch" && die 1 "branch $branch already exists; pick another name or delete it"
base="$(git -C "$root" rev-parse -q --verify HEAD)" || die 1 "the repository has no commits"

tmp="$(cd "$(mktemp -d)" && pwd -P)"
wt="$tmp/wt"
cleanup() { git -C "$root" worktree remove --force "$wt" >/dev/null 2>&1; rm -rf "$tmp"; }
trap cleanup EXIT
git -C "$root" worktree add -q --detach "$wt" "$base" || die 1 "git worktree add failed"

# SBPL matches canonical paths only (/private/var, not /var).
{
  echo '(version 1)'
  echo '(allow default)'
  echo '(deny file-write*)'
  echo '(allow file-write*'
  echo '  (literal "/dev/null") (literal "/dev/ptmx") (regex #"^/dev/tty") (regex #"^/dev/fd/")'
  for d in "$tmp" "$(git -C "$root" rev-parse --path-format=absolute --git-common-dir)" \
    "${TMPDIR:-}" "$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null)" "$(getconf DARWIN_USER_CACHE_DIR 2>/dev/null)" \
    "$HOME/.gemini" "$HOME/.cache" "$HOME/Library/Caches"; do
    [ -n "$d" ] && [ -d "$d" ] && printf '  (subpath "%s")\n' "$(cd "$d" && pwd -P)"
  done
  echo ')'
} >"$tmp/sandbox.sb"

# The sandbox lets agy write the shared git dir, so refs are checked as well,
# except agy/* branches, which parallel runs create while this one is going.
guard() {
  snapshot "$root"
  git -C "$root" for-each-ref --format='%(refname) %(objectname)' refs/heads refs/tags | grep -v '^refs/heads/agy/'
}
before="$(guard)"

prompt="$task

You are working in the git worktree at $wt. Change files only inside it.
Do not commit, push, or create branches; leave your changes in the working tree.
When you are done, reply with a short summary of what you changed and how you checked it."

# agy's own terminal sandbox is sandbox-exec too, and cannot nest inside this one (exit 71).
(cd "$wt" && sandbox-exec -f "$tmp/sandbox.sb" agy -p "$prompt" --model "$MODEL" --dangerously-skip-permissions \
  --settings '{"enableTerminalSandbox":false}' \
  --output-format json --print-timeout "$TIMEOUT" </dev/null >"$tmp/out" 2>"$tmp/err")
rc=$?

after="$(guard)"
[ "$before" = "$after" ] || die 6 "the checkout at $root or its branches changed during the agy run; inspect git status and git branch before trusting anything"
check_agy_result "$rc" "$tmp/out" "$tmp/err" "$MODEL"

# agy may have committed despite the prompt; the index after add -A covers both cases.
git -C "$wt" add -A || die 1 "git add in the worktree failed"
tree="$(git -C "$wt" write-tree)" || die 1 "git write-tree in the worktree failed"
[ "$tree" = "$(git -C "$root" rev-parse "$base^{tree}")" ] &&
  die 8 "agy finished without changing any file. Its reply: $(jq -r '.response // empty' "$tmp/out" | head -c 1000)"

commit="$(git -C "$root" commit-tree "$tree" -p "$base" -m "agy-delegate: $name")" || die 1 "git commit-tree failed"
git -C "$root" update-ref "refs/heads/$branch" "$commit" "" || die 1 "could not create branch $branch"

git -C "$root" diff --no-color --no-ext-diff "$base" "$commit" >"$tmp/diff"
jq -n --arg branch "$branch" --arg base "$base" --rawfile diff "$tmp/diff" \
  --arg summary "$(jq -r '.response // empty' "$tmp/out")" \
  '{branch: $branch, base: $base, summary: $summary, diff: $diff}'
