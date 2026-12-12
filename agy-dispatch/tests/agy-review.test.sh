#!/usr/bin/env bash
# agy-review.sh against a fake agy: exit codes, stdout shape, workspace guard.
# Usage: bash agy-dispatch/tests/agy-review.test.sh

set -uo pipefail

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/scripts/agy-review.sh"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT

mkdir -p "$T/bin" "$T/repo"
cat >"$T/bin/agy" <<'FAKE'
#!/usr/bin/env bash
if [ "$1" = login ]; then [ "$FAKE" = signed-out ] && exit 1; exit 0; fi
printf '%s\n' "$@" >"$FAKE_ARGS"
case "$FAKE" in
  ok) echo '{"status":"SUCCESS","structured_output":{"findings":[{"file":"m.py","line":5,"issue":"division by zero","severity":"major"}]}}' ;;
  quota) echo 'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429}' >&2
         echo '{"status":"ERROR","error":"Individual quota reached."}'; exit 3 ;;
  timeout) echo '{"status":"ERROR","error":"print timeout after 3s","finished_reason":"print_timeout"}'; exit 3 ;;
  offschema) echo '{"status":"SUCCESS","structured_output":{"findings":[{"file":"m.py","line":0,"issue":"x","severity":"huge"}]}}' ;;
  mutate) echo x >>m.py; echo '{"status":"SUCCESS","structured_output":{"findings":[]}}' ;;
esac
FAKE
chmod +x "$T/bin/agy"
export PATH="$T/bin:$PATH" FAKE_ARGS="$T/args"

cd "$T/repo" || exit 1
git init -q
printf 'def div(a,b):\n    return a/b\n' >m.py
git add m.py
git -c user.email=t@t -c user.name=t commit -qm "chore: init"

fail=0
check() { # name expected-rc fake-mode [stdout-jq-test]
  out="$(FAKE="$3" "$SCRIPT" 2>"$T/stderr")"; rc=$?
  if [ "$rc" -ne "$2" ]; then echo "not ok - $1 (rc $rc, want $2: $(cat "$T/stderr"))"; fail=1; return; fi
  if [ -n "${4:-}" ] && ! printf '%s' "$out" | jq -e "$4" >/dev/null 2>&1; then
    echo "not ok - $1 (stdout: $out)"; fail=1; return
  fi
  echo "ok   - $1"
}

check "empty diff skips agy" 0 ok '.findings == []'
printf 'def avg(xs):\n    return sum(xs)/len(xs)\n' >>m.py
check "findings pass through" 0 ok '.findings[0] == {"file":"m.py","line":5,"issue":"division by zero","severity":"major"}'
grep -qx -- '--mode' "$T/args" && grep -qx plan "$T/args" && grep -qx claude-opus-5-5-high "$T/args" &&
  grep -qx -- '--json-schema' "$T/args" && grep -qx -- '--add-dir' "$T/args" && ! grep -q 'def avg' "$T/args" && echo "ok   - runs plan mode with opus high, diff passed as a file" || { echo "not ok - agy args: $(tr '\n' ' ' <"$T/args")"; fail=1; }
mkdir -p sub && printf 'x = 1\n' >sub/s.py && git add sub/s.py
(cd sub && FAKE=ok "$SCRIPT" HEAD -- s.py >/dev/null 2>"$T/stderr")
if [ $? -ne 0 ] || grep -q 'empty' "$T/stderr"; then echo "not ok - relative pathspec from a subdirectory found no diff"; fail=1; else echo "ok   - relative pathspec from a subdirectory"; fi
git rm -q --cached sub/s.py && rm -rf sub
before="$(git status --porcelain)"
check "signed out fails fast" 3 signed-out
check "quota exhausted" 4 quota
check "print timeout" 5 timeout
check "off-schema output" 7 offschema
[ "$(git status --porcelain)" = "$before" ] && echo "ok   - status unchanged across runs" || { echo "not ok - status changed"; fail=1; }
check "workspace change detected" 6 mutate
exit "$fail"
