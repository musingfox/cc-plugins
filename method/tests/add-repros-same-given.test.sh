#!/usr/bin/env bash
# A repro with the same given but a different expect is a new case, not a
# duplicate; only given AND expect equal is a DUPLICATE.
# NO set -e

. "$METHOD_TESTS_DIR/lib/assert.sh"

SCRIPTS="$(cd "$METHOD_TESTS_DIR/../scripts" && pwd)"
ADD="$SCRIPTS/add-repros.sh"

# S1: same given, different expect -> ADDED, case appended, no DUPLICATE.
FLOW="$(mktemp -d)"
cat > "$FLOW/contracts.json" <<'JSON'
{"schema_version":1,"contracts":[{"name":"C1","test_cases":[{"id":"T1","given":"g","expect":"exit:2"}]}]}
JSON
echo '{"repros":[{"contract":"C1","given":"g","expect":"stderr: one line","command":"c"}]}' > "$FLOW/repros.json"
out=$("$ADD" --contracts "$FLOW/contracts.json" "$FLOW/repros.json" 2>"$FLOW/err")
rc=$?
assert_eq "0" "$rc" "S1 exits 0"
assert_eq "ADDED C1 R1" "$out" "S1 stdout is ADDED, not DUPLICATE"
assert_eq "2" "$(jq '.contracts[0].test_cases | length' "$FLOW/contracts.json")" "S1 one case appended"
assert_eq "stderr: one line" "$(jq -r '.contracts[0].test_cases[1].expect' "$FLOW/contracts.json")" "S1 new expect is written"
rm -rf "$FLOW"

# S2: same given and same expect -> DUPLICATE, nothing appended.
FLOW="$(mktemp -d)"
cat > "$FLOW/contracts.json" <<'JSON'
{"schema_version":1,"contracts":[{"name":"C1","test_cases":[{"id":"T1","given":"g","expect":"exit:2"}]}]}
JSON
echo '{"repros":[{"contract":"C1","given":"g","expect":"exit:2","command":"c"}]}' > "$FLOW/repros.json"
out=$("$ADD" --contracts "$FLOW/contracts.json" "$FLOW/repros.json" 2>"$FLOW/err")
rc=$?
assert_eq "0" "$rc" "S2 exits 0"
assert_eq "DUPLICATE C1 T1" "$out" "S2 stdout is DUPLICATE"
assert_eq "1" "$(jq '.contracts[0].test_cases | length' "$FLOW/contracts.json")" "S2 nothing appended"
rm -rf "$FLOW"
