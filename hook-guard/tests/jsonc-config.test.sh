#!/usr/bin/env bash
# Tests check_syntax_validation from references/pre-commit-checks.md: JSONC-by-convention
# config files (tsconfig*, jsconfig*, .vscode/, .devcontainer/) skip the JSON syntax check,
# other .json files are still validated.
set -u

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
MD="$HERE/../skills/hook-guard/references/pre-commit-checks.md"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/hg.XXXXXX") || exit 1
trap 'rm -rf "$WORK"' EXIT

BLOCKS="$WORK/blocks.sh"
awk '/^```bash$/{inb=1; next} /^```$/{inb=0; next} inb' "$MD" > "$BLOCKS"

HARNESS="$WORK/harness.sh"
{
  echo 'ERRORS=0; WARNINGS=0'
  grep -E '^(staged_files|warn|fail|pass)\(\)' "$BLOCKS"
  awk '/^check_syntax_validation\(\) \{/{p=1} p{print} p&&/^\}/{exit}' "$BLOCKS"
  echo 'check_syntax_validation'
  echo '[ "$ERRORS" -eq 0 ]'
} > "$HARNESS"

if ! grep -q '^check_syntax_validation()' "$HARNESS"; then
  echo "FAIL: could not extract check_syntax_validation from $MD"
  exit 1
fi

FAILS=0
CASE_N=0

JSONC='{
  // comment
  "compilerOptions": { "strict": true, },
}'
BROKEN='{ "a": '
VALID='{ "name": "x" }'

# run_case <blocked|allowed> <path> <content>
run_case() {
  local expect=$1 path=$2 content=$3 repo rc=0
  CASE_N=$((CASE_N + 1))
  repo="$WORK/repo$CASE_N"
  mkdir "$repo"
  (
    cd "$repo" || exit 99
    git init -q . || exit 99
    mkdir -p "$(dirname "$path")"
    printf '%s\n' "$content" > "$path"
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

run_case allowed tsconfig.json "$JSONC"
run_case allowed apps/web/tsconfig.json "$JSONC"
run_case allowed apps/web/tsconfig.build.json "$JSONC"
run_case allowed jsconfig.json "$JSONC"
run_case allowed .vscode/settings.json "$JSONC"
run_case allowed apps/web/.vscode/settings.json "$JSONC"
run_case allowed .devcontainer/devcontainer.json "$JSONC"
run_case allowed package.json "$VALID"
run_case blocked data.json "$BROKEN"
run_case blocked packages/tsconfig/package.json "$BROKEN"
run_case blocked tsconfig/data.json "$BROKEN"

if [ "$FAILS" -gt 0 ]; then
  echo "$FAILS case(s) FAIL"
  exit 1
fi
echo "all cases ok"
