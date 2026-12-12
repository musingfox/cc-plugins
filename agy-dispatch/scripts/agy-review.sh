#!/usr/bin/env bash
# Read-only review of a git diff by the official agy binary.
#
# Usage: agy-review.sh [git-diff-args...]   (default: HEAD, i.e. staged + unstaged tracked changes)
# Stdout: {"findings":[{"file","line","issue","severity"}]} matching review-schema.json.
# Exit: 0 ok, 1 usage or environment, 3 agy not signed in, 4 agy quota exhausted,
#       5 agy failed or timed out, 6 workspace changed during the run, 7 output off schema.
# Env:  AGY_REVIEW_MODEL (default claude-opus-5-5-high), AGY_REVIEW_TIMEOUT (default 540s,
#       under the Bash tool's 600 s ceiling so a timeout still reaches exit 5).
#
# Only the agy binary is run. Its credentials are never read: sign-in is checked
# with agy login --status, because agy -p without a login waits for a browser
# sign-in instead of failing.

set -uo pipefail

SCHEMA="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/review-schema.json"
MODEL="${AGY_REVIEW_MODEL:-claude-opus-5-5-high}"
TIMEOUT="${AGY_REVIEW_TIMEOUT:-540s}"

die() { echo "agy-review: $2" >&2; exit "$1"; }

command -v agy >/dev/null 2>&1 || die 1 "agy not found on PATH (expected ~/.local/bin/agy)"
command -v jq >/dev/null 2>&1 || die 1 "jq not found on PATH"
root="$(git rev-parse --show-toplevel 2>/dev/null)" || die 1 "not inside a git repository"

agy login --status >/dev/null 2>&1 </dev/null || die 3 "agy is not signed in; run 'agy login' in a terminal, then retry"

[ $# -eq 0 ] && set -- HEAD
# The diff goes to agy as a file, not in argv, where any local process could read it.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
git diff --no-color --no-ext-diff "$@" >"$tmp/change.diff" || die 1 "git diff $* failed"
if [ ! -s "$tmp/change.diff" ]; then
  echo "agy-review: git diff $* is empty; nothing to review" >&2
  echo '{"findings":[]}'
  exit 0
fi

snapshot() (
  cd "$root" || exit 1
  git rev-parse -q --verify HEAD
  git status --porcelain=v1 -uall
  git diff --no-ext-diff --binary HEAD | git hash-object --stdin
  git ls-files -o --exclude-standard -z | xargs -0 git hash-object --
)
before="$(snapshot)"

prompt="You are reviewing a code change in the repository at $root. Do not modify any file.
The change is the output of: git diff $*. Read it from $tmp/change.diff first.
Read surrounding code in the repository when you need context.
Report real defects only: bugs, security problems, broken contracts, missing error handling.
For each finding give the repository-relative file path, the line number in the new version of the file,
the problem, and a severity (critical, major, minor, nit). Return an empty findings list when there are none."

(cd "$root" && agy -p "$prompt" --model "$MODEL" --mode plan --output-format json --add-dir "$tmp" \
  --json-schema "$SCHEMA" --print-timeout "$TIMEOUT" </dev/null >"$tmp/out" 2>"$tmp/err")
rc=$?

after="$(snapshot)"
[ "$before" = "$after" ] || die 6 "the working tree changed during the agy run; inspect git status before trusting anything"

status="$(jq -r '.status // empty' "$tmp/out" 2>/dev/null)"
if [ "$rc" -ne 0 ] || [ "$status" != "SUCCESS" ]; then
  reason="$(jq -r '.error // empty' "$tmp/out" 2>/dev/null)"
  [ -n "$reason" ] || reason="$(tail -n 3 "$tmp/err" | tr '\n' ' ')"
  grep -q 'RESOURCE_EXHAUSTED' "$tmp/err" &&
    die 4 "agy quota exhausted for $MODEL: $reason (see agy usage)"
  die 5 "agy exited $rc with status ${status:-none}: $reason"
fi

valid='.structured_output
  | type == "object" and (keys == ["findings"]) and (.findings | type == "array")
    and all(.findings[];
      type == "object" and (keys == ["file","issue","line","severity"])
      and (.file | type == "string") and (.issue | type == "string")
      and (.line | type == "number" and . == floor and . >= 1)
      and (.severity | IN("critical","major","minor","nit")))'
jq -e "$valid" "$tmp/out" >/dev/null 2>&1 || die 7 "agy output does not match review-schema.json: $(head -c 500 "$tmp/out")"
jq -c '.structured_output' "$tmp/out"
