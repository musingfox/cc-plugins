#!/usr/bin/env bash
# Tests check_sensitive_paths from references/pre-commit-checks.md.
# The check reads staged files (git diff --cached), so each case stages one path
# in a throwaway git repo and runs the check extracted from the markdown.
set -u

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
MD="$HERE/../skills/hook-guard/references/pre-commit-checks.md"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/hg.XXXXXX") || exit 1
trap 'rm -rf "$WORK"' EXIT

# Extract bash code blocks from the markdown.
BLOCKS="$WORK/blocks.sh"
awk '/^```bash$/{inb=1; next} /^```$/{inb=0; next} inb' "$MD" > "$BLOCKS"

# Build a harness: skeleton helpers + only check_sensitive_paths.
HARNESS="$WORK/harness.sh"
{
  echo 'ERRORS=0; WARNINGS=0'
  grep -E '^(staged_files|warn|fail|pass)\(\)' "$BLOCKS"
  awk '/^check_sensitive_paths\(\) \{/{p=1} p{print} p&&/^\}/{exit}' "$BLOCKS"
  echo 'check_sensitive_paths'
  echo '[ "$ERRORS" -eq 0 ]'
} > "$HARNESS"

if ! grep -q '^check_sensitive_paths()' "$HARNESS"; then
  echo "FAIL: could not extract check_sensitive_paths from $MD"
  exit 1
fi

FAILS=0
CASE_N=0

# run_case <blocked|allowed> <path>
run_case() {
  local expect=$1 path=$2 repo rc=0
  CASE_N=$((CASE_N + 1))
  repo="$WORK/repo$CASE_N"
  mkdir "$repo"
  (
    cd "$repo" || exit 99
    git init -q . || exit 99
    mkdir -p "$(dirname "$path")"
    echo "placeholder" > "$path"
    git add -f -- "$path" || exit 99
    bash "$HARNESS" >/dev/null 2>&1
  ) || rc=$?
  local got=allowed
  [ "$rc" -eq 1 ] && got=blocked
  [ "$rc" -gt 1 ] && got="error($rc)"
  if [ "$got" = "$expect" ]; then
    echo "ok   $expect: $path"
  else
    echo "FAIL $expect expected, got $got: $path"
    FAILS=$((FAILS + 1))
  fi
}

BLOCKED=(
  .env .env.local .env.production token.json
  apps/web/.env apps/web/.env.local apps/web/.env.production apps/web/token.json
)
ALLOWED=(
  .env.example .env.sample .env.template
  apps/web/.env.example apps/web/.env.sample apps/web/.env.template
  src/env.ts docs/token.json.md
)

for p in "${BLOCKED[@]}"; do run_case blocked "$p"; done
for p in "${ALLOWED[@]}"; do run_case allowed "$p"; done

if [ "$FAILS" -gt 0 ]; then
  echo "$FAILS case(s) FAIL"
  exit 1
fi
echo "all cases ok"
