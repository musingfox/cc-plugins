#!/usr/bin/env bash
# Extracts the commit-msg hook from references/commit-msg.md and runs it
# against message files in a throwaway git repo.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOC="$HERE/../skills/hook-guard/references/commit-msg.md"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/hg.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

git init -q "$WORK/repo"
HOOK="$WORK/repo/commit-msg"
awk '/^```bash$/ && !done {on=1; next} /^```$/ && on {on=0; done=1} on' "$DOC" > "$HOOK"
chmod +x "$HOOK"
[ -s "$HOOK" ] || { echo "FAIL: no bash block extracted from $DOC"; exit 1; }

fail=0
check() { # expect(pass|reject) subject
  local expect="$1" subject="$2" rc
  printf '%s\n\nbody line\n' "$subject" > "$WORK/msg"
  (cd "$WORK/repo" && "$HOOK" "$WORK/msg") >/dev/null 2>&1
  rc=$?
  if { [ "$expect" = pass ] && [ $rc -eq 0 ]; } || { [ "$expect" = reject ] && [ $rc -ne 0 ]; }; then
    echo "ok   $expect: $subject"
  else
    echo "FAIL $expect: $subject (exit $rc)"
    fail=1
  fi
}

check pass 'Revert "feat: x"'
check pass 'Reapply "feat: x"'
check pass 'amend! feat: x'
check pass 'Merge branch main into topic'
check pass 'fixup! feat: x'
check pass 'squash! feat: x'
check pass 'feat(auth): add login'
check pass 'fix: resolve parser bug'
check reject 'Add a login page'
check reject 'updated stuff'
check reject 'Revertish change'

exit $fail
