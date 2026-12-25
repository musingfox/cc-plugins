#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

fail() { echo "  ✗ $*"; exit 1; }

spec_sh=$PWD/spec/scripts/spec.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

repo=$tmp/repo
mkdir -p "$repo/docs/spec" "$repo/src/api"
git -C "$repo" init -q
cat > "$repo/docs/spec/api-rule.md" <<'MD'
---
id: api-rule
status: accepted
scope:
  - "src/api/**"
verify: null
related: []
source: null
adr: null
---
API rule body.
MD
touch "$repo/src/api/a.ts"

slice() { (cd "$repo" && bash "$spec_sh" slice "$@"); }

rel=$(slice src/api/a.ts)
[ -n "$rel" ] || fail "T0: relative path matched nothing"

out=$(slice ./src/api/a.ts)
[ "$out" = "$rel" ] || fail "T1: ./ prefix differs from relative"
out=$(slice ././src/api/a.ts)
[ "$out" = "$rel" ] || fail "T1: repeated ./ differs from relative"

out=$(slice "$repo/src/api/a.ts")
[ "$out" = "$rel" ] || fail "T2: absolute path differs from relative"

# the physical path must match even when the root is reached through a symlink
ln -s "$repo" "$tmp/link"
out=$(slice "$tmp/link/src/api/a.ts")
[ "$out" = "$rel" ] || fail "T2: absolute path via symlink differs from relative"

# a file that does not exist yet, under directories that do not exist either
out=$(slice "$repo/src/api/new/deep/b.ts")
[ -n "$out" ] || fail "T3: absolute path to a future file matched nothing"
out=$(slice src/api/new/deep/b.ts)
[ -n "$out" ] || fail "T3: relative path to a future file matched nothing"

rc=0; err=$(slice "$tmp/elsewhere/x.ts" 2>&1 >/dev/null) || rc=$?
[ "$rc" -eq 2 ] || fail "T4: outside-root absolute path should exit 2, got $rc"
[ -n "$err" ] || fail "T4: outside-root absolute path should explain on stderr"

rc=0; err=$(slice "$tmp" 2>&1 >/dev/null) || rc=$?
[ "$rc" -eq 2 ] || fail "T5: outside directory should exit 2, got $rc"

for d in src/api src/api/ ./src/api "$repo/src/api" .; do
  rc=0; err=$(slice "$d" 2>&1 >/dev/null) || rc=$?
  [ "$rc" -eq 2 ] || fail "T6: directory '$d' should exit 2, got $rc"
  case $err in *"file path"*) ;; *) fail "T6: '$d' stderr should say slice wants file paths: $err" ;; esac
done

# outside any repo the root is empty: an absolute path has nothing to be relative to
rc=0; err=$(cd "$tmp" && GIT_CEILING_DIRECTORIES=$tmp SPEC_DIR=$repo/docs/spec bash "$spec_sh" slice /x/y.ts 2>&1 >/dev/null) || rc=$?
[ "$rc" -eq 2 ] || fail "T7: absolute path outside a repo should exit 2, got $rc"
[ -n "$err" ] || fail "T7: should explain on stderr"
