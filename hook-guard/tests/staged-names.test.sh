#!/usr/bin/env bash
# Assembles a hook from the bash blocks in pre-commit-checks.md and runs it in throwaway repos
# to confirm the secret scan sees staged files whose names contain spaces, non-ASCII, or renames.
set -uo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
MD="$HERE/../skills/hook-guard/references/pre-commit-checks.md"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/staged-names.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

# Skeleton = first ```bash block; check_secrets = the function inside the Security block.
skeleton=$(awk '/^```bash/{n++; next} /^```/{if(n==1) exit; next} n==1' "$MD")
secrets=$(awk '/^check_secrets\(\) \{/{p=1} p{print} p&&/^}/{exit}' "$MD")
[ -n "$skeleton" ] && [ -n "$secrets" ] || { echo "could not extract blocks from $MD"; exit 2; }

HOOK="$WORK/pre-commit"
{
  while IFS= read -r line; do
    case "$line" in
      "# ... check functions here ...") printf '%s\n' "$secrets" ;;
      'echo ""') printf '%s\n' 'check_secrets' "$line" ;;
      *) printf '%s\n' "$line" ;;
    esac
  done <<<"$skeleton"
} >"$HOOK"

# Built at run time so this file holds no secret-shaped literal.
FAKE="AKIA""IOSFODNN7EXAMPLE"
SECRET="aws_key = $FAKE"

PASS=0 FAIL=0
new_repo() {
  rm -rf "$WORK/r"; mkdir "$WORK/r"; cd "$WORK/r" || exit 2
  git init -q . && git config user.email t@t && git config user.name t
}
run_hook() { PATH=/usr/bin:/bin GIT_CONFIG_GLOBAL=/dev/null bash "$HOOK" >"$WORK/out" 2>&1; }
expect() { # name want_rc
  local rc=0; run_hook || rc=$?
  if [ "$rc" -eq "$2" ]; then PASS=$((PASS + 1)); echo "ok   - $1"
  else FAIL=$((FAIL + 1)); echo "FAIL - $1 (exit $rc, want $2)"; sed 's/^/       /' "$WORK/out"; fi
}

export GIT_CONFIG_GLOBAL=/dev/null

new_repo; printf '%s\n' "$SECRET" >"my notes.txt"; git add .
expect "filename with space" 1

new_repo; printf '%s\n' "$SECRET" >"中文檔名.txt"; git add .
expect "non-ASCII filename" 1

new_repo; printf '%s\n' "$SECRET" >old.txt; git add . && git commit -qm init --no-verify
git mv old.txt renamed.txt
expect "renamed file" 1

new_repo; printf 'hello\n' >"clean file.txt"; git add .
expect "clean file" 0

echo "passed: $PASS, failed: $FAIL"
[ "$FAIL" -eq 0 ]
