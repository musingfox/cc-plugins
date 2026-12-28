#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

fail() { echo "  ✗ $*"; exit 1; }
script="$PWD/spec/scripts/spec.sh"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/status-comment.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/lib"

mk() { # id status-line verify
  cat > "$tmp/lib/$1.md" <<EOT
---
id: $1
$2
scope:
  - "src/**/*.ts"
verify: $3
---
Body for $1.
EOT
}
mk acc 'status: accepted            # proposed | accepted | superseded' 'check:true'
mk prop 'status: proposed   # proposed | accepted | superseded' 'check:false'
mk hash 'status: accepted' 'check:test "a # b" = "a # b"'

set +e
SPEC_DIR="$tmp/lib" bash "$script" verify >"$tmp/out"
rc=$?
set -e
[ "$rc" -eq 0 ] || fail "verify exits 0, got $rc"
grep -q '^PASS  acc$' "$tmp/out" || fail "commented accepted is verified"
grep -q '^SKIP  prop' "$tmp/out" || fail "commented proposed is skipped"
grep -q '^PASS  hash$' "$tmp/out" || fail "' # ' inside check command is preserved"

SPEC_DIR="$tmp/lib" bash "$script" slice src/x/a.ts >"$tmp/slice"
grep -q '^## spec: acc$' "$tmp/slice" || fail "commented accepted is sliced"
grep -q '^## spec: prop$' "$tmp/slice" && fail "commented proposed is not sliced"

printf 'status-comment tests passed\n'
