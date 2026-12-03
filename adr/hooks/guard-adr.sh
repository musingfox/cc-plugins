#!/usr/bin/env bash
# PreToolUse on Edit|Write: an ADR past "proposed" records why a decision was made then,
# so its file is never edited (skills/adr/SKILL.md, Immutability). Exit 2 blocks the call.
set -uo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
path=$(jq -r '.tool_input.file_path // empty')
[ -n "$path" ] || exit 0

case "$path" in
  */adr/[0-9][0-9][0-9][0-9]-*.md | */decisions/[0-9][0-9][0-9][0-9]-*.md) ;;
  *) exit 0 ;;
esac
[ -f "$path" ] || exit 0

status=$(bash "$root/scripts/adr-field.sh" status "$path")
[ "$status" = proposed ] && exit 0

cat >&2 <<EOF
Blocked: $path is an ADR with status "${status:-none}". An ADR records why a decision was made at the time and is never edited: not to amend it, correct it, or match the code.
- If the work at hand conflicts with it, stop and have the direction researched first; if the new direction stands, load /adr:adr and supersede it with a new ADR.
- To change only its status, run: bash "$root/scripts/adr-status.sh" "$path" "<new-status>"
EOF
exit 2
