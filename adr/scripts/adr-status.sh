#!/usr/bin/env bash
# The one edit an ADR past "proposed" takes (skills/adr/SKILL.md, Immutability):
# its status, with date set to today as MADR 4.0 defines date.
set -euo pipefail

die() { echo "adr-status: $*" >&2; exit 1; }

[ $# -eq 2 ] || die "usage: adr-status.sh <adr-file> <new-status>"
f=$1
new=$2
[ -f "$f" ] || die "no such file: $f"

cur=$(bash "$(dirname "$0")/adr-field.sh" status "$f")
[ -n "$cur" ] || die "no status in the frontmatter of $f"

case "$cur|$new" in
  "proposed|accepted" | "proposed|rejected" | "accepted|deprecated") ;;
  "accepted|superseded by "*)
    target=$(printf '%s' "$new" | sed -nE 's/^superseded by \[ADR-[0-9]{4}\]\(([^)/]+\.md)\)$/\1/p')
    [ -n "$target" ] || die "write it as: superseded by [ADR-NNNN](NNNN-title.md)"
    [ -f "$(dirname "$f")/$target" ] || die "the superseding ADR does not exist: $(dirname "$f")/$target"
    [ "$(bash "$(dirname "$0")/adr-field.sh" status "$(dirname "$f")/$target")" = accepted ] || die "accept $target before it supersedes $f"
    ;;
  *) die "not an allowed transition: '$cur' -> '$new'" ;;
esac

today=$(date +%Y-%m-%d)
tmp=$(mktemp)
awk -v s="$new" -v d="$today" '
  NR == 1 && $0 == "---" { fm = 1; print; next }
  fm && $0 == "---" { if (!dated) print "date: " d; fm = 0 }
  fm && /^status:/ { print "status: " s; next }
  fm && /^date:/ { print "date: " d; dated = 1; next }
  { print }
' "$f" > "$tmp"
cat "$tmp" > "$f"
rm -f "$tmp"
echo "adr-status: $f: $cur -> $new, date $today"
