#!/usr/bin/env bash
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"

fail() { echo "  ✗ $1" >&2; exit 1; }
status_cmd="$PWD/adr/scripts/adr-status.sh"
guard="$PWD/adr/hooks/guard-adr.sh"

t="$(mktemp -d)"
trap 'rm -rf "$t"' EXIT
d="$t/docs/decisions"
mkdir -p "$d"
adr() { printf -- '---\nstatus: %s\ndate: 2020-01-01\ndecision-makers: someone\n---\n\n# %s\n\nBody stays.\n' "$2" "$1" > "$d/$1"; }
hook() { printf '{"tool_name":"Edit","tool_input":{"file_path":"%s"}}' "$1" | bash "$guard" 2>"$t/err"; }

adr 0001-old.md accepted
adr 0002-new.md accepted
adr 0003-draft.md proposed

hook "$d/0001-old.md"; [ $? -eq 2 ] || fail "T1 an accepted ADR is blocked"
grep -q 'adr-status.sh' "$t/err" || fail "T1 the block names adr-status.sh"
grep -q '/adr:adr' "$t/err" || fail "T1 the block points at /adr:adr"
hook "$d/0003-draft.md" || fail "T2 a proposed ADR is editable"
hook "$d/0009-not-yet.md" || fail "T3 a new ADR file is writable"
hook "$t/docs/notes.md" || fail "T4 a non-ADR file passes"
hook "$PWD/adr/skills/adr/SKILL.md" || fail "T4 the plugin's own files pass"

today=$(date +%Y-%m-%d)
bash "$status_cmd" "$d/0001-old.md" "superseded by [ADR-0002](0002-new.md)" >/dev/null || fail "T5 accepted -> superseded runs"
grep -qx 'status: superseded by \[ADR-0002\](0002-new.md)' "$d/0001-old.md" || fail "T5 status line rewritten"
grep -qx "date: $today" "$d/0001-old.md" || fail "T5 date set to today"
grep -qx 'Body stays.' "$d/0001-old.md" || fail "T5 body untouched"
[ "$(wc -l < "$d/0001-old.md")" -eq 9 ] || fail "T5 no line added"

bash "$status_cmd" "$d/0002-new.md" "superseded by [ADR-0099](0099-missing.md)" 2>/dev/null && fail "T6 a missing superseding ADR is refused"
bash "$status_cmd" "$d/0002-new.md" proposed 2>/dev/null && fail "T7 accepted -> proposed is refused"
bash "$status_cmd" "$d/0001-old.md" deprecated 2>/dev/null && fail "T8 a superseded ADR takes no further status"
bash "$status_cmd" "$d/0003-draft.md" accepted >/dev/null || fail "T9 proposed -> accepted runs"
bash "$status_cmd" "$d/0002-new.md" deprecated >/dev/null || fail "T10 accepted -> deprecated runs"

adr 0004-proposed-target.md proposed
adr 0005-old2.md accepted
bash "$status_cmd" "$d/0005-old2.md" "superseded by [ADR-0004](0004-proposed-target.md)" 2>/dev/null && fail "T12 a proposed ADR cannot supersede"

printf -- '---\nstatus: accepted\n---\n\n# No date\n' > "$d/0006-nodate.md"
bash "$status_cmd" "$d/0006-nodate.md" deprecated >/dev/null || fail "T13 runs without a date line"
grep -qx "date: $today" "$d/0006-nodate.md" || fail "T13 a missing date is added"

printf -- "---\nstatus: 'proposed'\n---\n" > "$d/0007-quoted.md"
hook "$d/0007-quoted.md" || fail "T14 a single-quoted proposed draft is editable"
printf -- '---\r\nstatus: proposed\r\n---\r\n' > "$d/0008-crlf.md"
hook "$d/0008-crlf.md" || fail "T15 a CRLF proposed draft is editable"

[ "$(jq -r '.hooks.PreToolUse[0].matcher' adr/hooks/hooks.json)" = 'Edit|Write' ] || fail "T11 hooks.json registers Edit|Write"
echo "ok - immutability.test.sh"
