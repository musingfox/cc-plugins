#!/usr/bin/env bash
# Architecture spec library — the mechanical half. Judgement lives in the skill.
#
#   spec.sh verify              run every accepted entry's `verify:` line
#   spec.sh slice <path>...     print the body of every accepted entry whose
#                               scope matches one of the paths
#
# Both run from the repo root. SPEC_DIR overrides the default docs/spec.
set -u

root=$(git rev-parse --show-toplevel 2>/dev/null) && cd "$root"
SPEC_DIR=${SPEC_DIR:-docs/spec}

field() { sed -n "s/^$2: *//p" "$1" | head -1; }

# status with any trailing "  # comment" and trailing blanks removed.
status_of() {
  field "$1" status | sed -e 's/[[:space:]]#.*$//' -e 's/[[:space:]]*$//'
}

scopes() {
  awk '/^scope:/{s=1;next} /^[^ -]/{s=0} s && /^ *- /{sub(/^ *- */,"");gsub(/"/,"");print}' "$1"
}

body() {
  awk 'BEGIN{d=0} d<2 && /^---$/{d++;next} d>=2' "$1"
}

entries() { ls "$SPEC_DIR"/*.md 2>/dev/null; }

require_dir() {
  [ -d "$SPEC_DIR" ] || { echo "no spec library at $SPEC_DIR (set SPEC_DIR or create it)" >&2; exit 2; }
}

cmd_verify() {
  local red=0 debt=0 f id status verify
  for f in $(entries); do
    id=$(field "$f" id); status=$(status_of "$f"); verify=$(field "$f" verify)
    if [ "$status" != accepted ]; then
      echo "SKIP  $id ($status)"
    elif [ "${verify%%:*}" = check ]; then
      # ponytail: only `check:` is executable; add a `test:` branch when an entry needs one.
      if bash -c "${verify#check:}" >/dev/null 2>&1; then
        echo "PASS  $id"
      else
        echo "FAIL  $id -- ${verify#check:}"; red=1
      fi
    else
      echo "DEBT  $id -- prose only, drifts silently"; debt=$((debt + 1))
    fi
  done
  [ "$debt" -eq 0 ] || echo "-- $debt entry(ies) rely on prose only"
  return $red
}

# Scopes are repo-root-relative, so a path must be too before it is compared.
# Prints the normalised path; exits 2 for what cannot be a file in this repo.
# Relative paths count from the repo root; `..` segments are not resolved.
normalise() {
  local p=$1 d rest phys
  while [[ $p == ./* ]]; do p=${p#./}; done
  if [[ $p == /* ]]; then
    [ -n "$root" ] || { echo "slice: $1 is absolute but this is not a git repo" >&2; return 2; }
    # Walk up to the nearest existing directory: realpath and cd both fail on
    # a file that is about to be created, and /tmp is /private/tmp on macOS.
    d=$p; rest=
    while [ ! -d "$d" ]; do rest=/${d##*/}$rest; d=${d%/*}; [ -n "$d" ] || d=/; done
    phys=$(cd "$d" && pwd -P)
    [ "$phys" = / ] && phys=
    p=$phys$rest
    case $p in
      "$(cd "$root" && pwd -P)"/*) p=${p#"$(cd "$root" && pwd -P)"/} ;;
      "$(cd "$root" && pwd -P)") p=. ;;
      *) echo "slice: $1 is outside the repo root $root" >&2; return 2 ;;
    esac
  fi
  if [ -z "$p" ] || [ "$p" = . ] || [ -d "$p" ]; then
    echo "slice wants file paths, not a directory: $1" >&2; return 2
  fi
  printf '%s\n' "$p"
}

cmd_slice() {
  local f id p g files arg paths=()
  for arg in "$@"; do
    p=$(normalise "$arg") || exit 2
    paths+=("$p")
  done
  set -- "${paths[@]}"
  files=$(entries)
  # A scope is a pattern, and an unquoted `$(scopes …)` would let the shell
  # expand it against the working tree first: `foo/**` would come back as the
  # files that exist under foo today, so a path the run is about to create
  # matches nothing and the entry silently fails to reach the worker.
  set -f
  for f in $files; do
    [ "$(status_of "$f")" = accepted ] || continue
    id=$(field "$f" id)
    for p in "$@"; do
      for g in $(scopes "$f"); do
        # shellcheck disable=SC2053
        if [[ $p == $g ]]; then
          echo "## spec: $id"
          echo
          body "$f"
          continue 3
        fi
      done
    done
  done
}

case "${1:-}" in
  verify) shift; require_dir; cmd_verify ;;
  slice)  shift; require_dir; [ $# -gt 0 ] || { echo "slice needs at least one path" >&2; exit 2; }; cmd_slice "$@" ;;
  *) sed -n '2,9s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac
