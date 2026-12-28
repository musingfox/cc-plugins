#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

fail() { echo "  ✗ $*"; exit 1; }

script=obsidian-workspace/scripts/temp-refs.sh

run() { printf '%s\n' "$1" | bash "$script"; }

# T1: scratchpad absolute path -> non-zero, output carries line number and path
p='/private/tmp/claude-501/-Users-x/abc/scratchpad/out.txt'
rc=0; out=$(run "$(printf 'intro\nevidence: %s here' "$p")") || rc=$?
[ "$rc" -ne 0 ] || fail "T1: scratchpad path should exit non-zero"
echo "$out" | grep -q "^2:.*$p" || fail "T1: want line 2 and the path, got: $out"

# T2: /tmp/foo/bar.txt
rc=0; run 'see /tmp/foo/bar.txt' >/dev/null || rc=$?
[ "$rc" -ne 0 ] || fail "T2: /tmp/foo/bar.txt should exit non-zero"

# T3: repo paths and URLs are clean, with no output
rc=0; out=$(run $'see obsidian-workspace/scripts/x.sh and https://example.com/tmp/a/b\n[l](docs/tmp/a.md)') || rc=$?
[ "$rc" -eq 0 ] || fail "T3: repo paths and URLs should exit zero, got: $out"
[ -z "$out" ] || fail "T3: no output expected, got: $out"

# T4: the bare word /tmp in a sentence is not a path
rc=0; out=$(run 'Files under /tmp vanish. Do not use /tmp, or /tmp.') || rc=$?
[ "$rc" -eq 0 ] || fail "T4: bare /tmp should exit zero, got: $out"
[ -z "$out" ] || fail "T4: no output expected, got: $out"

# T5: inside a fenced code block still counts
rc=0; out=$(run "$(printf '```sh\ncat /var/folders/ab/cd/T/x.log\n```')") || rc=$?
[ "$rc" -ne 0 ] || fail "T5: path in code block should exit non-zero"
echo "$out" | grep -q '^2:.*/var/folders/ab/cd/T/x.log' || fail "T5: want line 2, got: $out"

echo "  ✓ temp-refs"
