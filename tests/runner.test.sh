#!/usr/bin/env bash
# Self-test for tests/run.sh, the one-command runner. It runs a copy of the runner
# inside a throwaway git repo of fake plugins, with stub `bun` / `claude` binaries on
# PATH, so the real suite is never run a second time from inside itself.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

fail() { echo "  ✗ $*"; exit 1; }

runner="$PWD/tests/run.sh"
[ -f "$runner" ] || fail "tests/run.sh must exist"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fx="$tmp/repo"
stubs="$tmp/stubs"
marks="$tmp/marks"
mkdir -p "$fx" "$stubs" "$marks"
git -C "$fx" init -q

# Stub toolchain: record the invocation, exit with the code the case asks for.
cat > "$stubs/bun" <<'EOF'
#!/usr/bin/env bash
echo "bun[$(basename "$PWD")] $*" >> "$STUB_LOG"
exit "${STUB_BUN_RC:-0}"
EOF
cat > "$stubs/claude" <<'EOF'
#!/usr/bin/env bash
echo "claude $*" >> "$STUB_LOG"
exit "${STUB_CLAUDE_RC:-0}"
EOF
chmod +x "$stubs/bun" "$stubs/claude"

mkdir -p "$fx/tests"
cp "$runner" "$fx/tests/run.sh"
shell_test() { # path rc [marker]
  mkdir -p "$(dirname "$1")"
  printf '#!/usr/bin/env bash\n%sexit %s\n' "${3:+touch \"\$MARKS/$3\"; }" "$2" > "$1"
}
plugin() { mkdir -p "$fx/$1/.claude-plugin"; echo '{}' > "$fx/$1/.claude-plugin/plugin.json"; }

# root: tests/*.test.sh outside any plugin.
shell_test "$fx/tests/r.test.sh" 0 root-ran

# alpha: shell + bun (spec), evals dir, a node_modules spec that must be ignored.
plugin alpha
shell_test "$fx/alpha/tests/a.test.sh" 0 alpha-ran
echo "import { test } from 'bun:test'" > "$fx/alpha/tests/a.spec.ts"
mkdir -p "$fx/alpha/evals/case" "$fx/alpha/node_modules/dep"
echo "import { test } from 'bun:test'" > "$fx/alpha/node_modules/dep/n.spec.ts"

# beta: a failing shell test.
plugin beta
shell_test "$fx/beta/tests/b.test.sh" 1 beta-ran

# gamma: a bun:test file outside tests/ under its own package.json, a claude-code/testing
# file, a browser e2e file and an e2e dir.
plugin gamma
mkdir -p "$fx/gamma/relay/src" "$fx/gamma/tests" "$fx/gamma/e2e"
echo '{"name":"relay"}' > "$fx/gamma/relay/package.json"
echo "import { test } from 'bun:test'" > "$fx/gamma/relay/src/r.spec.ts"
echo "import { test } from 'claude-code/testing'" > "$fx/gamma/tests/c.test.ts"
echo "console.log('e2e')" > "$fx/gamma/tests/c.e2e.ts"

# delta: its own tests/run.sh wins over the per-file loop (as method's does).
plugin delta
mkdir -p "$fx/delta/tests"
printf '#!/usr/bin/env bash\ntouch "$MARKS/delta-own-runner"\nexit 0\n' > "$fx/delta/tests/run.sh"
shell_test "$fx/delta/tests/d.test.sh" 1 delta-direct

# epsilon: a plugin with no tests at all.
plugin epsilon

out=""; rc=0
run_runner() { # args...
  rm -f "$marks"/* "$tmp/log"
  : > "$tmp/log"
  set +e
  out="$(cd / && MARKS="$marks" STUB_LOG="$tmp/log" PATH="$stubs:$PATH" bash "$fx/tests/run.sh" "$@" 2>&1)"
  rc=$?
  set -e
}
row() { printf '%s\n' "$out" | awk -v p="$1" -v c="$2" -v r="$3" '$1==p && $2==c && $3==r {f=1} END {exit !f}'; }
ran() { [ -e "$marks/$1" ]; }
logged() { grep -qF -- "$1" "$tmp/log"; }

# --- a failing shell test makes the whole run non-zero ----------------------------
run_runner beta
[ "$rc" -ne 0 ] || fail "failing shell test must exit non-zero"
row beta shell FAIL || fail "beta shell must be FAIL in the summary"

# --- a failing bun / claude class makes the whole run non-zero --------------------
STUB_BUN_RC=1 run_runner gamma
[ "$rc" -ne 0 ] || fail "failing bun class must exit non-zero"
row gamma bun FAIL || fail "gamma bun must be FAIL when bun fails"
row gamma claude PASS || fail "gamma claude must still run and PASS after a bun failure"

STUB_CLAUDE_RC=1 run_runner gamma
[ "$rc" -ne 0 ] || fail "failing claude class must exit non-zero"
row gamma claude FAIL || fail "gamma claude must be FAIL when claude plugin test fails"
row gamma bun PASS || fail "gamma bun must be PASS when only claude fails"

# --- naming a plugin runs only that plugin ----------------------------------------
run_runner alpha
[ "$rc" -eq 0 ] || fail "alpha alone must exit 0, got $rc: $out"
ran alpha-ran || fail "alpha's shell test must run"
! ran beta-ran || fail "beta must not run when only alpha is named"
! ran root-ran || fail "root tests must not run when only alpha is named"
row alpha shell PASS || fail "alpha shell must be PASS"
row alpha bun PASS || fail "alpha bun must be PASS"
! printf '%s\n' "$out" | awk '$1=="beta"{f=1} END{exit !f}' || fail "summary must not list beta"

# --- classification from file structure -------------------------------------------
logged "bun[alpha] test ./tests/a.spec.ts" || fail "alpha bun must run its spec file from the plugin dir: $(cat "$tmp/log")"
! logged node_modules || fail "node_modules test files must never be run"
run_runner gamma
logged "bun[relay] test ./src/r.spec.ts" || fail "a spec outside tests/ must run from its nearest package.json dir: $(cat "$tmp/log")"
logged "claude plugin test gamma" || fail "claude-code/testing files must go through claude plugin test"
! logged "c.test.ts" || fail "a claude-code/testing file must not be handed to bun"
row gamma e2e SKIP || fail "e2e files / dir must be listed as SKIP"
run_runner alpha
row alpha evals SKIP || fail "an evals dir must be listed as SKIP"

# --- a plugin's own tests/run.sh is used instead of the per-file loop -------------
run_runner delta
[ "$rc" -eq 0 ] || fail "delta must pass through its own runner, got $rc: $out"
ran delta-own-runner || fail "delta's own tests/run.sh must run"
! ran delta-direct || fail "delta's *.test.sh must not run directly when tests/run.sh exists"

# --- root ------------------------------------------------------------------------
run_runner root
[ "$rc" -eq 0 ] || fail "root alone must exit 0, got $rc: $out"
ran root-ran || fail "root tests must run when named"
! ran alpha-ran || fail "alpha must not run when only root is named"
row root shell PASS || fail "root shell must be PASS"

# --- no arguments: everything, root included, non-zero because beta fails ---------
run_runner
[ "$rc" -ne 0 ] || fail "full run with a failing plugin must exit non-zero"
for m in alpha-ran beta-ran root-ran delta-own-runner; do ran "$m" || fail "full run must run $m"; done
row root shell PASS || fail "full run must list root"
row alpha shell PASS || fail "full run must list alpha"
! printf '%s\n' "$out" | awk '$1=="epsilon"{f=1} END{exit !f}' || fail "a plugin with no tests must not clutter the full summary"

# --- unknown plugin ---------------------------------------------------------------
run_runner alpha nosuch
[ "$rc" -ne 0 ] || fail "unknown plugin must exit non-zero"
printf '%s\n' "$out" | grep -q 'nosuch' || fail "unknown plugin message must name it"
printf '%s\n' "$out" | grep -qi 'unknown plugin' || fail "unknown plugin message must say so"
! ran alpha-ran || fail "nothing may run when a name is unknown"

# --- every plugin on a tests-less name is still answered when asked for ----------
run_runner epsilon
[ "$rc" -eq 0 ] || fail "a plugin without tests is not an error when named"
row epsilon none SKIP || fail "a named plugin without tests must be listed as SKIP"

# --- the real shell tests of spec and obsidian-workspace keep their conventions ---
for f in spec/tests/*.test.sh obsidian-workspace/tests/*.test.sh; do
  n="$(head -3 "$f" | grep -c 'cd "$(git rev-parse --show-toplevel)"' || true)"
  [ "$n" -eq 1 ] || fail "$f: head -3 must contain cd \"\$(git rev-parse --show-toplevel)\" exactly once"
  n="$(grep -c '  ✗ ' "$f" || true)"
  [ "$n" -ge 1 ] || fail "$f: must contain at least one '  ✗ '"
done

echo "ok - runner.test.sh"
