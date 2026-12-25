import type { Register } from 'claude-code'

const SELF = 'quickbar'
// A letter, not a digit: the engine hands a bare digit typed in an empty prompt to a band hotkey,
// so digits fired entries by mistake; a letter presses only once ctrl+x tab focuses the band.
const KEYS = 'qwertyuiop'
const SLOTS = KEYS.length
// The @ menu inserts @"Explore (agent)"; @agent-Explore is the older spelling.
const AGENT_MENTION = /@"([\w:.-]+) \(agent\)"|@agent-([\w:.-]+)/g

export type Counts = Record<string, number>
export type Mode = 'run' | 'fill'
export type Modes = Record<string, Mode>

// An entry is "/name" for a slash command or "@name" for an agent.
export function ranked(counts: Counts, pins: string[]): string[] {
  const byUse = Object.keys(counts)
    .filter((entry) => !pins.includes(entry))
    .sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0) || a.localeCompare(b))
  return [...pins, ...byUse].slice(0, SLOTS)
}

export function mentionsIn(text: string): string[] {
  return [...new Set([...text.matchAll(AGENT_MENTION)].map((m) => '@' + (m[1] ?? m[2])))]
}

export function normalized(raw: string): string | null {
  const entry = raw.trim()
  if (/^\/[\w:.-]+$/.test(entry)) return entry
  if (/^@(agent-)?[\w:.-]+$/.test(entry)) return '@' + entry.slice(1).replace(/^agent-/, '')
  return null
}

// A press runs an entry or puts it in the prompt box: an agent always waits for its task; a command
// follows what was set for it, else waits when most of the times it was typed carried arguments.
export function modeOf(entry: string, counts: Counts, withArgs: Counts, modes: Modes): Mode {
  if (entry.startsWith('@')) return 'fill'
  return modes[entry] ?? ((withArgs[entry] ?? 0) * 2 > (counts[entry] ?? 0) ? 'fill' : 'run')
}

async function countsOf($: any, key: 'counts' | 'withArgs' = 'counts'): Promise<Counts> {
  return ((await $.store.get(key)) as Counts | undefined) ?? {}
}

async function modesOf($: any): Promise<Modes> {
  return ((await $.store.get('modes')) as Modes | undefined) ?? {}
}

async function pinsOf($: any): Promise<string[]> {
  return ((await $.store.get('pins')) as string[] | undefined) ?? []
}

async function bump($: any, entries: string[], key: 'counts' | 'withArgs' = 'counts') {
  if (!entries.length) return
  const counts = await countsOf($, key)
  for (const entry of entries) counts[entry] = (counts[entry] ?? 0) + 1
  await $.store.set(key, counts)
  $.ui.invalidate('ui.render')
}

// Recording never holds up the person's prompt or command: a failed write is dropped.
function record($: any, entries: string[], hasArgs = false) {
  void (async () => {
    await bump($, entries)
    if (hasArgs) await bump($, entries, 'withArgs')
  })().catch(() => {})
}

// A filled entry is counted when the person sends it, so a press counts only what it runs.
async function press($: any, entry: string, mode: Mode) {
  if (mode === 'run') {
    await bump($, [entry])
    await $.command.run({ command: entry.slice(1) })
  } else {
    const text = entry.startsWith('@') ? `@"${entry.slice(1)} (agent)" ` : `${entry} `
    await $.prompt.fill({ text, mode: 'insert' })
  }
}

async function configure($: any, args: string): Promise<string> {
  const [verb, raw = ''] = args.trim().split(/\s+/, 2)
  const pins = await pinsOf($)
  if (verb === 'run' || verb === 'fill' || verb === 'auto') {
    const entry = normalized(raw)
    if (!entry?.startsWith('/')) return 'Give a /command, as in /quickbar fill /commit.'
    const modes = await modesOf($)
    if (verb === 'auto') delete modes[entry]
    else modes[entry] = verb
    await $.store.set('modes', modes)
    $.ui.invalidate('ui.render')
    return `${verb} ${entry}: done.`
  }
  if (verb === 'pin' || verb === 'unpin' || verb === 'forget') {
    const entry = normalized(raw)
    if (!entry) return 'Give a /command or an @agent, as in /quickbar pin /rex.'
    if (verb === 'pin') await $.store.set('pins', [...pins.filter((p) => p !== entry), entry])
    if (verb === 'unpin') await $.store.set('pins', pins.filter((p) => p !== entry))
    if (verb === 'forget') {
      const counts = await countsOf($)
      delete counts[entry]
      await $.store.set('counts', counts)
      const withArgs = await countsOf($, 'withArgs')
      delete withArgs[entry]
      await $.store.set('withArgs', withArgs)
    }
    $.ui.invalidate('ui.render')
    return `${verb} ${entry}: done.`
  }
  const counts = await countsOf($)
  const withArgs = await countsOf($, 'withArgs')
  const modes = await modesOf($)
  const lines = ranked(counts, pins).map((e, i) => {
    const how = modeOf(e, counts, withArgs, modes) === 'fill' ? 'fills the prompt' : 'runs'
    const set = modes[e] ? ', set' : ''
    return `${KEYS[i]}. ${e}${pins.includes(e) ? ' (pinned)' : ` (${counts[e]})`}, ${how}${set}`
  })
  return [
    lines.length ? lines.join('\n') : 'Nothing recorded yet.',
    '',
    'Usage: /quickbar pin|unpin|forget </command or @agent>',
    '       /quickbar run|fill|auto </command>  (auto: learn from how you type it)',
  ].join('\n')
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({ name: SELF, description: 'List quickbar entries; pin, unpin, forget, or set one to run, fill or auto', argumentHint: '[pin|unpin|forget|run|fill|auto] [/command|@agent]' })
    return result
  })

  on('command.run', { command: SELF }, async ($, e) => ({ text: await configure($, e.args).catch((err: unknown) => `quickbar: ${String(err)}`) }))

  on('command.run', async ($, e, next) => {
    if (e.command !== SELF && e.origin.kind !== 'plugin') record($, ['/' + e.command], e.args.trim() !== '')
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (!e.command && e.origin.kind !== 'plugin') record($, mentionsIn(e.text))
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const pins = await pinsOf($)
    const counts = await countsOf($)
    const withArgs = await countsOf($, 'withArgs')
    const modes = await modesOf($)
    const entries = ranked(counts, pins)
    if (!entries.length) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="row" gap={1}>
        <Text color="claude">✦</Text>
        {entries.map((entry, i) => [entry, i, modeOf(entry, counts, withArgs, modes)] as const).map(([entry, i, mode]) => [
          i === pins.length && i > 0 ? <Text key="divider" color="subtle">│</Text> : null,
          <Button
            key={entry}
            label={`${KEYS[i]} ${entry}`}
            hotkey={KEYS[i]}
            onPress={() => { void press($, entry, mode).catch((err: unknown) => $.ui.toast(`quickbar: ${String(err)}`)) }}
          >
            <Text color="inactive">{KEYS[i]}</Text>
            {' '}
            {i < pins.length ? <Text bold color="claude">★ {entry}</Text> : <Text color="suggestion">{entry}</Text>}
            {mode === 'fill' ? <Text color="subtle"> …</Text> : ''}
          </Button>,
        ])}
      </Box>
    )
  })
}
