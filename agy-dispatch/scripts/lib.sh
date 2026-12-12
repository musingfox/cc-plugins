# Shared by agy-review.sh and agy-delegate.sh. Source it; it defines functions only.

die() { echo "${0##*/}: $2" >&2; exit "$1"; }

# Exit 1 without agy or jq, 3 when agy is not signed in. agy -p without a login
# waits for a browser sign-in instead of failing, so sign-in is checked first
# with agy login --status. agy's credentials are never read.
preflight() {
  command -v agy >/dev/null 2>&1 || die 1 "agy not found on PATH (expected ~/.local/bin/agy)"
  command -v jq >/dev/null 2>&1 || die 1 "jq not found on PATH"
  agy login --status >/dev/null 2>&1 </dev/null || die 3 "agy is not signed in; run 'agy login' in a terminal, then retry"
}

# One string that changes when HEAD, tracked content or non-ignored untracked
# files in the checkout at $1 change.
snapshot() (
  cd "$1" || exit 1
  git rev-parse -q --verify HEAD
  git status --porcelain=v1 -uall
  git diff --no-ext-diff --binary HEAD | git hash-object --stdin
  git ls-files -o --exclude-standard -z | xargs -0 git hash-object --
)

# Exit 4 or 5 unless agy's json output at $2 reports SUCCESS with exit code $1.
# $3 is agy's stderr, $4 the model.
check_agy_result() {
  local status reason
  status="$(jq -r '.status // empty' "$2" 2>/dev/null)"
  [ "$1" -eq 0 ] && [ "$status" = SUCCESS ] && return 0
  reason="$(jq -r '.error // empty' "$2" 2>/dev/null)"
  [ -n "$reason" ] || reason="$(tail -n 3 "$3" | tr '\n' ' ')"
  grep -q 'RESOURCE_EXHAUSTED' "$3" &&
    die 4 "agy quota exhausted for $4: $reason (see agy usage)"
  die 5 "agy exited $1 with status ${status:-none}: $reason"
}
