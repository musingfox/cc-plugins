import { expect, test } from 'claude-code/testing'
import { mentionsIn, modeOf, normalized, ranked } from '../hooks/register'

const BAND = { plugin: 'quickbar', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false } } as any

const TYPED = { origin: { kind: 'composer' } } as any

async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function engine(on: any, runs: string[], prompts: string[], fills: string[] = []) {
  const store = new Map<string, unknown>()
  on('store.get', (_: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', (_: any, e: any) => { store.set(e.key, e.value); return { value: undefined } })
  on('command.register', () => ({ value: { command: 'quickbar' } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.run', (_: any, e: any) => { runs.push(e.command); return { text: '' } })
  on('prompt.fill', (_: any, e: any) => { fills.push(e.text); return { isFilled: true, text: e.text, cursor: e.text.length } })
  on('prompt.submit', (_: any, e: any) => { prompts.push(e.text); return { text: e.text } })
}

test('pins come first, then entries by use, at most ten', () => {
  const counts = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['/c' + i, i]))
  const order = ranked(counts, ['/rex'])
  expect(order.length).toBe(10)
  expect(order.slice(0, 3)).toEqual(['/rex', '/c11', '/c10'])
})

test('agent mentions and entries are read in both spellings', () => {
  expect(mentionsIn('@"Explore (agent)" read the docs')).toEqual(['@Explore'])
  expect(mentionsIn('ask @agent-Explore then @agent-method:probe, and @agent-Explore')).toEqual(['@Explore', '@method:probe'])
  expect(normalized('@agent-Explore')).toBe('@Explore')
  expect(normalized('/rex')).toBe('/rex')
  expect(normalized('rex')).toBe(null)
})

test('a typed command and a mention are counted and drawn as Buttons with letter hotkeys', async ($, on) => {
  const runs: string[] = []
  const prompts: string[] = []
  engine(on, runs, prompts)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await $.command.run({ ...TYPED, command: 'rex', args: '' })
  await $.command.run({ ...TYPED, command: 'rex', args: '' })
  await $.prompt.submit({ ...TYPED, text: 'use @agent-Explore here' })
  await settle()
  const ui = await $.ui.mount(BAND)
  const first = await ui.find({ type: 'Button', key: '/rex' })
  expect(first?.props.label).toBe('q /rex')
  expect(first?.props.hotkey).toBe('q')
  expect((await ui.find({ type: 'Button', key: '@Explore' }))?.props.label).toBe('w @Explore')
  await ui.unmount()
})

test('pressing a command runs it; pressing an agent puts its mention in the prompt box', async ($, on) => {
  const runs: string[] = []
  const prompts: string[] = []
  const fills: string[] = []
  engine(on, runs, prompts, fills)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await $.command.run({ ...TYPED, command: 'quickbar', args: 'pin /rex' })
  await $.command.run({ ...TYPED, command: 'quickbar', args: 'pin @agent-Explore' })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: '/rex' })
  await ui.press({ key: '@Explore' })
  await settle()
  expect(runs.filter((r) => r === 'rex').length).toBe(1)
  expect(fills).toEqual(['@"Explore (agent)" '])
  expect(prompts).toEqual([])
  await ui.unmount()
})

test('nothing recorded draws nothing of its own', async ($, on) => {
  engine(on, [], [])
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Button' })).toBe(undefined)
  await ui.unmount()
})

test('a command mostly typed with arguments fills the prompt, unless set otherwise; an agent always fills', () => {
  expect(modeOf('/commit', { '/commit': 3 }, { '/commit': 2 }, {})).toBe('fill')
  expect(modeOf('/rex', { '/rex': 4 }, { '/rex': 1 }, {})).toBe('run')
  expect(modeOf('/commit', { '/commit': 3 }, { '/commit': 2 }, { '/commit': 'run' })).toBe('run')
  expect(modeOf('@Explore', { '@Explore': 1 }, {}, {})).toBe('fill')
})

test('a command typed with arguments draws a fill Button that puts it in the prompt box', async ($, on) => {
  const runs: string[] = []
  const fills: string[] = []
  engine(on, runs, [], fills)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await $.command.run({ ...TYPED, command: 'commit', args: 'fix the band' })
  await settle()
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: '/commit' })
  await settle()
  expect(fills).toEqual(['/commit '])
  expect(runs).toEqual(['commit'])
  await $.command.run({ ...TYPED, command: 'quickbar', args: 'run /commit' })
  await settle()
  await ui.press({ key: '/commit' })
  await settle()
  expect(runs.filter((r) => r === 'commit').length).toBe(2)
  await ui.unmount()
})

test('forgetting a command also forgets that it was typed with arguments', async ($, on) => {
  const runs: string[] = []
  const fills: string[] = []
  engine(on, runs, [], fills)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await $.command.run({ ...TYPED, command: 'commit', args: 'fix the band' })
  await settle()
  await $.command.run({ ...TYPED, command: 'quickbar', args: 'forget /commit' })
  await settle()
  await $.command.run({ ...TYPED, command: 'commit', args: '' })
  await settle()
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: '/commit' })
  await settle()
  expect(fills).toEqual([])
  expect(runs).toEqual(['commit', 'commit', 'commit'])
  await ui.unmount()
})
