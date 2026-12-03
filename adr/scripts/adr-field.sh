#!/usr/bin/env bash
# Prints one frontmatter field of an ADR, unquoted; empty when absent.
set -euo pipefail
awk -v k="$1" '
  { sub(/\r$/, "") }
  NR == 1 && $0 == "---" { fm = 1; next }
  fm && $0 == "---" { exit }
  fm && index($0, k ":") == 1 {
    v = substr($0, length(k) + 2); sub(/^[ \t]+/, "", v); sub(/[ \t]+$/, "", v)
    if (v ~ /^".*"$/ || v ~ /^'"'"'.*'"'"'$/) v = substr(v, 2, length(v) - 2)
    print v; exit
  }
' "$2"
