#!/usr/bin/env bash
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"

fail() { echo "  ✗ $1" >&2; exit 1; }
rate="$PWD/wrap-up/skills/wrap-up/scripts/rate.mjs"
skill="$PWD/wrap-up/skills/wrap-up/SKILL.md"

t="$(mktemp -d)"
trap 'rm -rf "$t"' EXIT
log="$t/.claude/usage-data/ratings.jsonl"
uuid="123e4567-e89b-42d3-a456-426614174000"
other="aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
run() { HOME="$t" env "$@" node "$rate" --score 4 --reason r >"$t/out" 2>"$t/err"; }

# T1 env var UUID is used when no id is passed
run CLAUDE_CODE_SESSION_ID="$uuid" || fail "T1 env UUID without --session runs"
grep -q "\"session_id\":\"$uuid\"" "$log" || fail "T1 the env UUID is written"

# T2 a numeric --session is refused and nothing is written
rm -f "$log"
HOME="$t" CLAUDE_CODE_SESSION_ID="$uuid" node "$rate" --session 12345 --score 4 >"$t/out" 2>"$t/err" && fail "T2 numeric id is refused"
[ ! -e "$log" ] || fail "T2 nothing written for a numeric id"
[ -s "$t/err" ] || fail "T2 the refusal says why"

# T3 an explicit UUID wins over the env var
HOME="$t" CLAUDE_CODE_SESSION_ID="$uuid" node "$rate" --session "$other" --score 4 >/dev/null 2>&1 || fail "T3 explicit UUID runs"
grep -q "\"session_id\":\"$other\"" "$log" || fail "T3 the explicit UUID is written"

# T4 a non-UUID env var is refused, as is a missing id
rm -f "$log"
run CLAUDE_CODE_SESSION_ID=12345 && fail "T4 numeric env id is refused"
run -u CLAUDE_CODE_SESSION_ID && fail "T4 no id at all is refused"
[ ! -e "$log" ] || fail "T4 nothing written"

# T5 SKILL.md names the env default and no longer derives the id from paths
grep -q 'CLAUDE_CODE_SESSION_ID' "$skill" || fail "T5 SKILL.md names CLAUDE_CODE_SESSION_ID"
grep -qE 'scratchpad|ls -t|--session' "$skill" && fail "T5 SKILL.md no longer derives the id from scratchpad/ls -t or passes --session"

echo "ok"
