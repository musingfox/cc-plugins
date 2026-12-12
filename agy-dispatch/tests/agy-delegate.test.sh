#!/usr/bin/env bash
# agy-delegate.sh against a fake agy: worktree isolation, branch and diff, exit codes.
# Usage: bash agy-dispatch/tests/agy-delegate.test.sh

set -uo pipefail

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/scripts/agy-delegate.sh"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT

mkdir -p "$T/bin" "$T/repo"
cat >"$T/bin/agy" <<'FAKE'
#!/usr/bin/env bash
if [ "$1" = login ]; then [ "$FAKE" = signed-out ] && exit 1; exit 0; fi
printf '%s\n' "$@" >"$FAKE_ARGS"
pwd >"$FAKE_CWD"
ok() { echo '{"status":"SUCCESS","response":"fixed add"}'; }
case "$FAKE" in
  edit) printf 'def add(a,b):\n    return a+b\n' >calc.py; echo new >new.txt; ok ;;
  commit) printf 'def add(a,b):\n    return a+b\n' >calc.py
          git -c user.email=a@a -c user.name=a commit -qam "fix: add"; ok ;;
  none) echo '{"status":"SUCCESS","response":"nothing to do"}' ;;
  escape) echo oops >>"$FAKE_ROOT/calc.py"; ok ;;
  outside) echo oops >"$FAKE_OUTSIDE" 2>/dev/null; printf 'def add(a,b):\n    return a+b\n' >calc.py; ok ;;
  branch) git -C "$FAKE_ROOT" branch -q sneaky; ok ;;
  slow) sleep "$FAKE_SLEEP"; echo slow >"slow-$RANDOM.txt"; ok ;;
  quota) echo 'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED"}' >&2
         echo '{"status":"ERROR","error":"5-hour limit reached"}'; exit 3 ;;
esac
FAKE
chmod +x "$T/bin/agy"
# The fake writes its records into the sandbox-writable temp dir.
export PATH="$T/bin:$PATH" FAKE_ARGS="$T/args" FAKE_CWD="$T/cwd" FAKE_ROOT="$T/repo"
OUTSIDE="$HOME/.agy-delegate-test-$"
export FAKE_OUTSIDE="$OUTSIDE"

cd "$T/repo" || exit 1
git init -q
git config user.email t@t
git config user.name t
printf 'def add(a,b):\n    return a-b\n' >calc.py
git add calc.py
git commit -qm "chore: init"
base="$(git rev-parse HEAD)"

fail=0
pass() { echo "ok   - $1"; }
flunk() { echo "not ok - $1"; fail=1; }
run() { out="$(FAKE="$1" "$SCRIPT" "$2" "fix add" 2>"$T/stderr")"; rc=$?; }
clean_state() { [ -z "$(git status --porcelain)" ] && [ "$(git worktree list | wc -l)" -eq 1 ]; }

run edit fix-add
if [ "$rc" -eq 0 ] && [ "$(printf '%s' "$out" | jq -r .branch)" = agy/fix-add ] &&
  printf '%s' "$out" | jq -r .diff | grep -q '^+    return a+b' &&
  printf '%s' "$out" | jq -r .diff | grep -q '^+new' &&
  [ "$(printf '%s' "$out" | jq -r .base)" = "$base" ] &&
  [ "$(printf '%s' "$out" | jq -r .summary)" = "fixed add" ]; then pass "edit returns branch, base, summary and diff"
else flunk "edit (rc $rc: $(cat "$T/stderr") $out)"; fi
[ "$(git rev-parse agy/fix-add^)" = "$base" ] && [ "$(git show agy/fix-add:calc.py | tail -1)" = "    return a+b" ] &&
  pass "branch is one commit on base" || flunk "branch content"
[ "$(cat "$T/cwd")" != "$T/repo" ] && case "$(cat "$T/cwd")" in "$T/repo"*) false ;; *) true ;; esac &&
  pass "agy ran outside the checkout" || flunk "agy cwd $(cat "$T/cwd")"
! grep -qx -- '--sandbox' "$T/args" && grep -qx -- '--dangerously-skip-permissions' "$T/args" &&
  grep -qx claude-sonnet-5-5-medium "$T/args" && grep -qx '{"enableTerminalSandbox":false}' "$T/args" &&
  pass "skip-permissions, sonnet medium, agy's own sandbox off" || flunk "args: $(tr '\n' ' ' <"$T/args")"
clean_state && pass "checkout clean and worktree removed" || flunk "state: $(git status --porcelain; git worktree list)"
[ "$(git rev-parse HEAD)" = "$base" ] && pass "HEAD unchanged" || flunk "HEAD moved"

run edit fix-add
[ "$rc" -eq 1 ] && grep -q 'already exists' "$T/stderr" && pass "existing branch refused" || flunk "existing branch (rc $rc)"
run commit agy-committed
[ "$rc" -eq 0 ] && [ "$(git rev-parse agy/agy-committed^)" = "$base" ] && pass "agy's own commit squashed onto base" || flunk "commit (rc $rc: $(cat "$T/stderr"))"

run outside outside
if [ "$rc" -eq 0 ] && [ ! -e "$OUTSIDE" ]; then pass "sandbox blocks a write outside the worktree"
else flunk "outside (rc $rc, file exists: $([ -e "$OUTSIDE" ] && echo yes))"; rm -f "$OUTSIDE"; fi

for c in "none no-change 8" "escape escape 6" "quota quota 4" "signed-out out 3" "edit Bad_Name 1"; do
  set -- $c
  run "$1" "$2"
  if [ "$rc" -eq "$3" ] && ! git show-ref -q --verify "refs/heads/agy/$2"; then pass "$1 exits $3 without a branch"
  else flunk "$1 (rc $rc, want $3: $(cat "$T/stderr"))"; fi
  git checkout -q -- calc.py
  [ "$(git worktree list | wc -l)" -eq 1 ] || flunk "$1 left a worktree"
done
run branch sneak
[ "$rc" -eq 6 ] && pass "branch created in the checkout is caught" || flunk "branch (rc $rc)"
git branch -q -D sneaky

FAKE=slow FAKE_SLEEP=1 "$SCRIPT" par-a "task a" >"$T/a.json" 2>"$T/a.err" & pa=$!
FAKE=slow FAKE_SLEEP=4 "$SCRIPT" par-b "task b" >"$T/b.json" 2>"$T/b.err" & pb=$!
wait "$pa"; ra=$?; wait "$pb"; rb=$?
if [ "$ra" -eq 0 ] && [ "$rb" -eq 0 ] && [ "$(git rev-parse agy/par-a^)" = "$base" ] &&
  [ "$(git rev-parse agy/par-b^)" = "$base" ] && [ "$(git worktree list | wc -l)" -eq 1 ]; then pass "two parallel runs both succeed"
else flunk "parallel (a $ra: $(cat "$T/a.err"), b $rb: $(cat "$T/b.err"))"; fi
exit "$fail"
