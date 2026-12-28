import type { ObwHeader, ObwRelations } from '../types/index.d.ts'
import { fencedLines } from './mermaid.ts'
import { unquote } from './yaml-scalar.ts'

export type CardHeader = ObwHeader

export function headerOf(frontmatter: string): CardHeader {
  const header: CardHeader = {}
  for (const line of frontmatter.split('\n')) {
    // `s`: a value may hold a carriage return; drawing strips it, parsing must not drop the line.
    const match = /^(title|status|priority):\s*(.*)$/s.exec(line)
    if (!match) continue
    const value = unquote(match[2].trim())
    if (value) header[match[1] as keyof CardHeader] = value
  }
  return header
}

export const AC_HEADING = /^## acceptance criteria\s*$/i
export const CHECKBOX =/^\s*[-*+] \[( |x|X)\](\s|$)/

// The section runs to the next `#` or `##` heading; a `###` subheading stays inside it. Lines in a code fence are never headings or boxes.
export function acLabel(body: string): string | null {
  const lines = body.split('\n')
  const start = lines.findIndex((line) => AC_HEADING.test(line))
  if (start < 0) return null
  const fenced = fencedLines(lines)
  let checked = 0
  let total = 0
  for (let at = start + 1; at < lines.length; at++) {
    const line = lines[at]
    if (fenced[at]) continue
    if (line.startsWith('# ') || line.startsWith('## ')) break
    const box = CHECKBOX.exec(line)
    if (!box) continue
    total += 1
    if (box[1] !== ' ') checked += 1
  }
  return total ? `AC ${checked}/${total}` : null
}

export type Relations = ObwRelations

const RELATION_FIELD = /^(parent|blocked_by|related):(.*)$/s
const WIKILINK = /\[\[([^\]]*)\]\]/g

function targetsIn(line: string) {
  return [...line.matchAll(WIKILINK)].map((match) => match[1].split(/[|#]/)[0].trim()).filter(Boolean)
}

// A field's list items follow it as `- ` lines; any other line closes the field.
export function relationsOf(frontmatter: string): Relations {
  const relations: Relations = { parent: [], blocked_by: [], related: [] }
  let open: keyof Relations | null = null
  for (const line of frontmatter.split('\n')) {
    const field = RELATION_FIELD.exec(line)
    if (field) open = field[1] as keyof Relations
    else if (!open || !/^\s*-/.test(line)) {
      open = null
      continue
    }
    for (const target of targetsIn(field ? field[2] : line)) if (!relations[open!].includes(target)) relations[open!].push(target)
  }
  return relations
}
