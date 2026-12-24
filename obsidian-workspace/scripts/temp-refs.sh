#!/usr/bin/env bash
# Reads Markdown on stdin and prints "<line>:<path>" for each path that points
# at a temp location (/tmp/…, /private/tmp/…, /var/folders/…, or any absolute
# path containing /scratchpad/). Exits 1 if any was found, 0 with no output
# otherwise. Code blocks count. A bare "/tmp" with no path component does not.
set -uo pipefail

# The leading class keeps URLs and relative paths (docs/tmp/a) from matching.
pre='(^|[^A-Za-z0-9_.~/:-])'
tail='[^][:space:]"'"'"'`<>)(,;]+'
pat="${pre}((/private)?/tmp/${tail}|/var/folders/${tail}|/[^][:space:]\"'\`<>)(,;]*/scratchpad/${tail})"

found=0
while IFS= read -r hit; do
  n=${hit%%:*}
  p=$(printf '%s' "${hit#*:}" | sed -E "s/^[^/]*//; s/[.:!?]+\$//")
  printf '%s:%s\n' "$n" "$p"
  found=1
done < <(grep -noE "$pat" -)

exit "$found"
