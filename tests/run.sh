#!/usr/bin/env bash
# One command for every test in the repo.
#
#     bash tests/run.sh [--skip plugin/class ...] [plugin|root ...]
#
# No arguments runs everything; names run only those. `root` is the repo-level
# tests/*.test.sh, which belong to no plugin. `--skip plugin/class` (repeatable; class is
# bun, claude or shell) leaves that one class out and lists it as SKIP, for a host that
# cannot run it (CI on Linux skips muster/bun, which needs macOS). Runs strictly one after
# another (mermaid-inline fails under parallel load), prints a summary row per plugin and
# class, and exits non-zero if any row is FAIL or a name is unknown. Written for bash 3.2.
#
# What runs is derived from the file layout, never from a list of plugin names. A plugin
# is a top-level directory with a .claude-plugin/. Under it (node_modules excluded):
#
#   claude  any *.test.ts / *.test.tsx that imports claude-code/testing
#             -> claude plugin test <plugin>
#   bun     any other *.spec.ts / *.test.ts / *.test.js (bun:test or bun globals)
#             -> from the nearest directory up to the plugin that has a package.json or
#                bunfig.toml: `bun run test` if that package.json has a test script,
#                else `bun test` on exactly those files (so a claude-code/testing file
#                that lives beside them is never handed to bun)
#   shell   <plugin>/tests/*.test.sh, one bash process each; if the plugin ships its own
#           <plugin>/tests/run.sh (method's scrubs the environment) that runs instead
#   evals   <plugin>/evals/           SKIP: needs a Claude login and quota
#   e2e     <plugin>/e2e/             SKIP: needs a Claude login and quota
#           any *.e2e.ts              SKIP: needs a browser and a free port; bun test leaves
#                                     it out on purpose (run it with `bun run e2e`)

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)" || exit 2
cd "$ROOT" || exit 2

ROWS=""      # one "plugin<TAB>class<TAB>result<TAB>seconds<TAB>note" per line
FAILED=0
SKIPS=" "    # " plugin/class " for each --skip

add_row() { # plugin class result seconds note
  ROWS="$ROWS$1	$2	$3	$4	$5
"
  [ "$3" = FAIL ] && FAILED=$((FAILED + 1))
  return 0
}

# True, after adding a SKIP row, when --skip named this plugin/class.
skipped() { # plugin class
  case "$SKIPS" in
    *" $1/$2 "*) add_row "$1" "$2" SKIP 0 "--skip $1/$2"; return 0 ;;
  esac
  return 1
}

# run_class plugin class note -- command...   (command runs in the current directory)
run_class() {
  local plugin="$1" class="$2" note="$3" start rc
  shift 4
  echo
  echo "=== $plugin / $class ==="
  start=$SECONDS
  "$@"
  rc=$?
  if [ "$rc" -eq 0 ]; then
    add_row "$plugin" "$class" PASS $((SECONDS - start)) "$note"
  else
    add_row "$plugin" "$class" FAIL $((SECONDS - start)) "${note:+$note; }exit $rc"
  fi
}

# Run each *.test.sh under $1 in its own process from the repo root, or the plugin's own
# tests/run.sh when it has one and $2 is not "root".
shell_tests() { # tests_dir name
  local dir="$1" name="$2" f failed=0 total=0
  if [ "$name" != root ] && [ -f "$dir/run.sh" ]; then
    bash "$dir/run.sh"
    return $?
  fi
  for f in "$dir"/*.test.sh; do
    total=$((total + 1))
    if bash "$f"; then
      echo "ok   - $(basename "$f")"
    else
      echo "not ok - $(basename "$f")"
      failed=$((failed + 1))
    fi
  done
  echo "tests: $total, failed: $failed"
  [ "$failed" -eq 0 ]
}

# Print the nearest ancestor of $1 (a file), stopping at $2, that holds a package.json
# or bunfig.toml.
bun_root() { # file plugin_dir
  local d
  d="$(dirname "$1")"
  while [ "$d" != "$2" ] && [ "$d" != . ] && [ "$d" != / ]; do
    if [ -f "$d/package.json" ] || [ -f "$d/bunfig.toml" ]; then
      echo "$d"
      return
    fi
    d="$(dirname "$d")"
  done
  echo "$2"
}

# bun_tests root files...   (paths relative to the repo root)
bun_tests() {
  local dir="$1" f files=()
  shift
  cd "$ROOT/$dir" || return 1
  if [ -f package.json ] && grep -q '"test"[[:space:]]*:' package.json; then
    echo "+ (cd $dir && bun run test)"
    bun run test
    return $?
  fi
  for f in "$@"; do
    files[${#files[@]}]="./${f#"$dir"/}"
  done
  echo "+ (cd $dir && bun test ${files[*]})"
  bun test "${files[@]}"
}

bun_class() { # plugin files...
  local plugin="$1" f r roots="" rc=0 list
  shift
  for f in "$@"; do
    roots="$roots$(bun_root "$f" "$plugin")
"
  done
  for r in $(printf '%s' "$roots" | sort -u); do
    list=()
    for f in "$@"; do
      [ "$(bun_root "$f" "$plugin")" = "$r" ] && list[${#list[@]}]="$f"
    done
    ( bun_tests "$r" "${list[@]}" ) || rc=1
  done
  return $rc
}

# Test files of a plugin, one per line, sorted; node_modules never descended into.
test_files() { # plugin
  find "$1" -name node_modules -prune -o -type f \
    \( -name '*.spec.ts' -o -name '*.test.ts' -o -name '*.test.tsx' -o -name '*.test.js' \) -print | sort
}

run_plugin() { # name
  local p="$1" f claude_n=0 bun_files=() note e2e_note="" ran=0 start

  if [ "$p" = root ]; then
    if ls tests/*.test.sh >/dev/null 2>&1; then
      skipped root shell || run_class root shell "" -- shell_tests tests root
      ran=1
    fi
    [ "$ran" -eq 1 ] || add_row root none SKIP 0 "no tests found"
    return
  fi

  while IFS= read -r f; do
    [ -n "$f" ] || continue
    if grep -q 'claude-code/testing' "$f"; then
      claude_n=$((claude_n + 1))
    else
      bun_files[${#bun_files[@]}]="$f"
    fi
  done <<EOF
$(test_files "$p")
EOF

  if [ "${#bun_files[@]}" -gt 0 ]; then
    ran=1
    if skipped "$p" bun; then
      :
    elif command -v bun >/dev/null 2>&1; then
      run_class "$p" bun "${#bun_files[@]} files" -- bun_class "$p" "${bun_files[@]}"
    else
      add_row "$p" bun FAIL 0 "bun not found on PATH"
    fi
  fi

  if [ "$claude_n" -gt 0 ]; then
    ran=1
    if skipped "$p" claude; then
      :
    elif command -v claude >/dev/null 2>&1; then
      run_class "$p" claude "$claude_n files" -- claude plugin test "$p"
    else
      add_row "$p" claude FAIL 0 "claude not found on PATH"
    fi
  fi

  if ls "$p"/tests/*.test.sh >/dev/null 2>&1; then
    ran=1
    if [ -f "$p/tests/run.sh" ]; then note="via $p/tests/run.sh"; else note=""; fi
    skipped "$p" shell || run_class "$p" shell "$note" -- shell_tests "$p/tests" "$p"
  fi

  if [ -d "$p/e2e" ]; then
    e2e_note="$p/e2e needs a Claude login and quota"
  fi
  if [ -n "$(find "$p" -name node_modules -prune -o -type f -name '*.e2e.ts' -print | head -n 1)" ]; then
    e2e_note="${e2e_note:+$e2e_note; }*.e2e.ts needs a browser and a free port (bun run e2e)"
  fi
  [ -z "$e2e_note" ] || { ran=1; add_row "$p" e2e SKIP 0 "$e2e_note"; }

  if [ -d "$p/evals" ]; then
    ran=1
    add_row "$p" evals SKIP 0 "$p/evals needs a Claude login and quota"
  fi

  if [ "$ran" -eq 0 ] && [ "$EXPLICIT" -eq 1 ]; then
    add_row "$p" none SKIP 0 "no tests found"
  fi
}

list_plugins() {
  local d
  for d in */; do
    d="${d%/}"
    [ "$d" = node_modules ] && continue
    [ -d "$d/.claude-plugin" ] && echo "$d"
  done
}

case "${1:-}" in
  -h | --help)
    sed -n '2,/^$/p' "$0" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
esac

KNOWN="$(list_plugins)"
names=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --skip | --skip=*)
      if [ "$1" = --skip ]; then skip="${2:-}"; shift; else skip="${1#--skip=}"; fi
      case "$skip" in
        */bun | */claude | */shell) ;;
        *) echo "run.sh: --skip takes plugin/class with class bun, claude or shell, not '$skip'" >&2; exit 2 ;;
      esac
      if [ "${skip%/*}" != root ] && ! printf '%s\n' "$KNOWN" | grep -qx -- "${skip%/*}"; then
        echo "run.sh: --skip names unknown plugin '${skip%/*}'; known: root $(echo $KNOWN)" >&2
        exit 2
      fi
      SKIPS="$SKIPS$skip "
      ;;
    *) names="$names $1" ;;
  esac
  shift
done
set -- $names

EXPLICIT=0
SELECTED=""
if [ "$#" -gt 0 ]; then
  EXPLICIT=1
  bad=0
  for name in "$@"; do
    if [ "$name" = root ] || printf '%s\n' "$KNOWN" | grep -qx -- "$name"; then
      SELECTED="$SELECTED$name
"
    else
      echo "run.sh: unknown plugin '$name'; known: root $(echo $KNOWN)" >&2
      bad=1
    fi
  done
  [ "$bad" -eq 0 ] || exit 2
else
  SELECTED="$KNOWN
root"
fi

done_names=" "
for name in $SELECTED; do
  case "$done_names" in *" $name "*) continue ;; esac
  done_names="$done_names$name "
  cd "$ROOT" || exit 2
  run_plugin "$name"
done

echo
echo "=== summary ==="
printf '%-22s %-7s %-6s %5s  %s\n' PLUGIN CLASS RESULT TIME NOTE
pass=0 skip=0
while IFS="	" read -r plugin class result secs note; do
  [ -n "$plugin" ] || continue
  printf '%-22s %-7s %-6s %5s  %s\n' "$plugin" "$class" "$result" "${secs}s" "$note"
  case "$result" in PASS) pass=$((pass + 1)) ;; SKIP) skip=$((skip + 1)) ;; esac
done <<EOF
$ROWS
EOF
echo "passed: $pass, failed: $FAILED, skipped: $skip"

[ "$FAILED" -eq 0 ]
