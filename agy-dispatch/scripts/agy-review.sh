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
# Only the agy binary is run; its credentials are never read.

set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

SCHEMA="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/review-schema.json"
MODEL="${AGY_REVIEW_MODEL:-claude-opus-5-5-high}"
TIMEOUT="${AGY_REVIEW_TIMEOUT:-540s}"

root="$(git rev-parse --show-toplevel 2>/dev/null)" || die 1 "not inside a git repository"
preflight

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

before="$(snapshot "$root")"

prompt="You are reviewing a code change in the repository at $root. Do not modify any file.
The change is the output of: git diff $*. Read it from $tmp/change.diff first.
Read surrounding code in the repository when you need context.
Report real defects only: bugs, security problems, broken contracts, missing error handling.
For each finding give the repository-relative file path, the line number in the new version of the file,
the problem, and a severity (critical, major, minor, nit). Return an empty findings list when there are none."

(cd "$root" && agy -p "$prompt" --model "$MODEL" --mode plan --output-format json --add-dir "$tmp" \
  --json-schema "$SCHEMA" --print-timeout "$TIMEOUT" </dev/null >"$tmp/out" 2>"$tmp/err")
rc=$?

after="$(snapshot "$root")"
[ "$before" = "$after" ] || die 6 "the working tree changed during the agy run; inspect git status before trusting anything"

check_agy_result "$rc" "$tmp/out" "$tmp/err" "$MODEL"

valid='.structured_output
  | type == "object" and (keys == ["findings"]) and (.findings | type == "array")
    and all(.findings[];
      type == "object" and (keys == ["file","issue","line","severity"])
      and (.file | type == "string") and (.issue | type == "string")
      and (.line | type == "number" and . == floor and . >= 1)
      and (.severity | IN("critical","major","minor","nit")))'
jq -e "$valid" "$tmp/out" >/dev/null 2>&1 || die 7 "agy output does not match review-schema.json: $(head -c 500 "$tmp/out")"
jq -c '.structured_output' "$tmp/out"
