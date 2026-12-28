import { describe, expect, test } from 'claude-code/testing'
import { answer, BAND, BAND_LINES, CALENDARS, EVENTS, NOW, SESSION, world } from './fixtures/world.ts'

function stringsIn(node: any): string[] {
  if (typeof node === 'string') return [node]
  if (node?.type === 'Button') return [`[ ${node.props.label} ]`]
  if (!node || typeof node !== 'object') return []
  return [...(node.children ?? []), ...(node.props?.children ?? [])].flatMap(stringsIn)
}

function childrenOf(node: any): any[] {
  return node.props?.children ?? node.children
}

// The band's rows that show. The engine wraps each plugin's tree in a column Box tagged with
// its part and leaves an engine node where next(e) was; neither, nor an empty Box, takes a row.
function rowsOf(node: any): any[] {
  if (node?.type === 'engine') return []
  if (node?.type === 'Box' && node.props?.flexDirection === 'column') return childrenOf(node).flatMap(rowsOf)
  if (node?.type === 'Box' && !childrenOf(node)?.length) return []
  return [node]
}

// An event row is a row Box: its text, then its buttons, two cells apart.
function lineText(line: any): string {
  if (line?.type === 'Box' && line.props?.flexDirection === 'row')
    return childrenOf(line).map((part: any) => stringsIn(part).join('')).join('  ')
  return stringsIn(line).join('')
}

function linesOf(tree: any): string[] {
  return rowsOf(tree).map(lineText)
}

const BENEATH = { type: 'Text', children: ['beneath'], part: { plugin: 'test' } }


describe('/cal', () => {
  test('the band is off until /cal, and nothing is fetched while it is', async ($, on) => {
    const w = world(on, { beneath: BENEATH })
    await $.session.start(SESSION)
    await w.clock.settle()
    await w.clock.advance(900000)
    expect(await $.ui.render(BAND)).toEqual(BENEATH)
    expect(w.calls).toEqual([])
  })

  test('/cal shows the next 7 days of every calendar, answering nothing', async ($, on) => {
    const w = world(on)
    await $.session.start(SESSION)
    expect(await $.command.run({ command: 'cal' })).toEqual({})
    await w.clock.settle()
    expect(linesOf(await $.ui.render(BAND))).toEqual(BAND_LINES)
    const listed = w.calls.filter((c) => c.tool === 'list_events')
    expect(listed.map((c) => c.args.calendarId)).toEqual([
      'me@example.test',
      'family@group.example.test',
      'holiday@group.example.test',
    ])
    expect(w.calls[0]).toEqual({ server: 'claude.ai Google Calendar', tool: 'list_calendars', args: {} })
    expect(listed[0].args.startTime).toBe(new Date(NOW).toISOString())
    expect(listed[0].args.endTime).toBe(new Date(NOW + 7 * 86400000).toISOString())
  })

  test('/cal again turns the band off', async ($, on) => {
    const w = world(on, { beneath: BENEATH })
    await $.session.start(SESSION)
    await $.command.run({ command: 'cal' })
    await w.clock.settle()
    await $.command.run({ command: 'cal' })
    expect(await $.ui.render(BAND)).toEqual(BENEATH)
  })

  test('/cal N asks for N days and turns the band on', async ($, on) => {
    const w = world(on)
    await $.session.start(SESSION)
    await $.command.run({ command: 'cal' })
    await w.clock.settle()
    await $.command.run({ command: 'cal', args: '14' })
    await w.clock.settle()
    const last = w.calls.filter((c) => c.tool === 'list_events').at(-1)
    expect(last.args.endTime).toBe(new Date(NOW + 14 * 86400000).toISOString())
    expect(linesOf(await $.ui.render(BAND))).toEqual(BAND_LINES)
  })

  test('other arguments answer the usage line and fetch nothing', async ($, on) => {
    const w = world(on)
    await $.session.start(SESSION)
    for (const args of ['0', '32', 'refresh', '1.5']) {
      expect(await $.command.run({ command: 'cal', args })).toEqual({ text: 'usage: /cal [days], days 1–31' })
    }
    expect(w.calls).toEqual([])
  })

  test('the band and the day count are remembered by the next session', async ($, on) => {
    const w = world(on)
    await $.session.start(SESSION)
    await $.command.run({ command: 'cal', args: '3' })
    await $.session.start(SESSION)
    await w.clock.settle()
    const last = w.calls.filter((c) => c.tool === 'list_events').at(-1)
    expect(last.args.endTime).toBe(new Date(NOW + 3 * 86400000).toISOString())
    expect(linesOf(await $.ui.render(BAND))).toEqual(BAND_LINES)
  })

  test('a store that refuses leaves the band off at start and still toggles it', async ($, on) => {
    const w = world(on, { store: 'refuse', beneath: BENEATH })
    await $.session.start(SESSION)
    expect(await $.ui.render(BAND)).toEqual(BENEATH)
    await $.command.run({ command: 'cal' })
    await w.clock.settle()
    expect(linesOf(await $.ui.render(BAND))).toEqual([...BAND_LINES, 'beneath'])
  })
})

describe('fetching', () => {
  test('refetches every 15 minutes while the band is on', async ($, on) => {
    const w = world(on, { store: { band: true } })
    await $.session.start(SESSION)
    await w.clock.settle()
    const count = () => w.calls.filter((c) => c.tool === 'list_calendars').length
    expect(count()).toBe(1)
    await w.clock.advance(900000)
    expect(count()).toBe(2)
  })

  test('redraws every minute while the band is on, so countdowns move', async ($, on) => {
    const w = world(on, { store: { band: true } })
    await $.session.start(SESSION)
    await w.clock.settle()
    const before = w.invalidates
    await w.clock.advance(60000)
    expect(w.invalidates).toBe(before + 1)
    expect(linesOf(await $.ui.render(BAND))[0]).toContain('還有 3h 59m')
  })

  test('an unconnected connector shows why, and never throws', async ($, on) => {
    const w = world(on, { store: { band: true }, mcp: () => ({ deny: 'server not connected' }) })
    await $.session.start(SESSION)
    await w.clock.settle()
    expect(linesOf(await $.ui.render(BAND))).toEqual(['Unavailable: Google Calendar connector did not answer'])
  })

  test('a connector still connecting at session start is retried every 30 s, 10 times at most', async ($, on) => {
    let refusals = 3
    const calls: string[] = []
    const w = world(on, {
      store: { band: true },
      mcp: ($: any, e: any) => {
        calls.push(e.tool)
        if (refusals > 0 && e.tool === 'list_calendars') {
          refusals -= 1
          return { deny: 'no connected MCP tool' }
        }
        return { value: answer(e.tool === 'list_calendars' ? CALENDARS : (EVENTS[e.args.calendarId] ?? {})) }
      },
    })
    await $.session.start(SESSION)
    await w.clock.settle()
    expect(linesOf(await $.ui.render(BAND))).toEqual(['Unavailable: Google Calendar connector did not answer'])
    await w.clock.advance(90000)
    expect(linesOf(await $.ui.render(BAND)).slice(1)).toEqual(BAND_LINES.slice(1))
    const before = calls.length
    await w.clock.advance(60000)
    expect(calls.length).toBe(before)
  })

  test('a connector that never connects stops being retried after 10 tries', async ($, on) => {
    let tries = 0
    const w = world(on, {
      store: { band: true },
      mcp: () => {
        tries += 1
        return { deny: 'no connected MCP tool' }
      },
    })
    await $.session.start(SESSION)
    await w.clock.settle()
    await w.clock.advance(600000)
    expect(tries).toBe(11)
  })

  test('a calendar that cannot be read keeps the last rows and marks them stale', async ($, on) => {
    let broken = false
    const w = world(on, {
      store: { band: true },
      mcp: ($: any, e: any) => {
        if (e.tool === 'list_calendars')
          return { value: { content: [{ type: 'text', text: JSON.stringify({ calendars: [{ id: 'me@example.test', summary: 'Personal' }] }) }], isError: false } }
        if (broken) return { value: { content: [{ type: 'text', text: 'boom' }], isError: true } }
        return {
          value: {
            content: [{ type: 'text', text: JSON.stringify({ events: [{ id: 'e1', summary: 'Dentist', start: { dateTime: '2026-09-25T14:00:00+08:00' }, end: { dateTime: '2026-09-25T15:00:00+08:00' } }] }) }],
            isError: false,
          },
        }
      },
    })
    await $.session.start(SESSION)
    await w.clock.settle()
    broken = true
    await w.clock.advance(900000)
    expect(linesOf(await $.ui.render(BAND))).toEqual([
      'Stale: could not read Personal; showing data from 15m ago',
      '今天  14:00–15:00  Dentist  還有 3h 45m  [ 日曆 ]',
    ])
  })

  test('more rows than the band holds end in a count of the rest', async ($, on) => {
    const w = world(on, { store: { band: true } })
    await $.session.start(SESSION)
    await w.clock.settle()
    const tree = await $.ui.render({ ...BAND, props: { ...BAND.props, maxRows: 3 } })
    expect(linesOf(tree)).toEqual([BAND_LINES[0], BAND_LINES[1], '… 2 more'])
  })

  test('colors the day, marks the next event green, and dims its location', async ($, on) => {
    const w = world(on, { store: { band: true } })
    await $.session.start(SESSION)
    await w.clock.settle()
    const tree: any = await $.ui.render(BAND)
    const spans = (line: any) =>
      childrenOf(childrenOf(line)[0])
        .filter((span: any) => typeof span === 'object')
        .map((span: any) => [stringsIn(span).join(''), span.props.color ?? (span.props.dimColor ? 'dim' : '')])
    const lines = rowsOf(tree)
    expect(spans(lines[0])).toEqual([
      ['今天    ', '#5b9cf5'],
      ['Dentist', '#46a758'],
      ['  @Clinic', 'dim'],
      ['  還有 4h', '#46a758'],
    ])
    expect(spans(lines[3])).toEqual([
      ['09/28 一', '#5b9cf5'],
      ['  @Home', 'dim'],
    ])
  })

  test('the buttons open their page without drawing its URL', async ($, on) => {
    const w = world(on, { store: { band: true } })
    await $.session.start(SESSION)
    await w.clock.settle()
    const tree = await $.ui.render(BAND)
    expect(JSON.stringify(tree)).not.toContain('https://')
    for (const key of ['calendar-0', 'calendar-2', 'url-2']) {
      await $.ui.press({ plugin: 'calendar', key })
      await w.clock.settle()
    }
    expect(w.runs).toEqual([
      ['open', 'https://www.google.com/calendar/event?eid=ZTE'],
      ['open', 'https://calendar.google.com/calendar/r/day/2026/9/27'],
      ['open', 'https://zoom.example.test/j/123'],
    ])
  })

  test('a surface with no host commands draws the buttons as links', async ($, on) => {
    const w = world(on, { store: { band: true } })
    await $.session.start(SESSION)
    await w.clock.settle()
    const tree = await $.ui.render({ ...BAND, surface: 'desktop' })
    const links = (node: any): string[][] =>
      !node || typeof node !== 'object'
        ? []
        : [
            ...(node.type === 'Link' ? [[stringsIn(node).join(''), node.props.href]] : []),
            ...[...(node.children ?? []), ...(node.props?.children ?? [])].flatMap(links),
          ]
    expect(links(rowsOf(tree)[2])).toEqual([
      ['[ 日曆 ]', 'https://calendar.google.com/calendar/r/day/2026/9/27'],
      ['[ 連結 ]', 'https://zoom.example.test/j/123'],
    ])
  })

  test('yields to a survey holding the band', async ($, on) => {
    const w = world(on, { store: { band: true }, beneath: BENEATH })
    await $.session.start(SESSION)
    await w.clock.settle()
    expect(await $.ui.render({ ...BAND, props: { ...BAND.props, hasSurvey: true } })).toEqual(BENEATH)
  })

  test("stacks over another plugin's band instead of hiding it", async ($, on) => {
    const w = world(on, { store: { band: true }, beneath: BENEATH })
    await $.session.start(SESSION)
    await w.clock.settle()
    expect(linesOf(await $.ui.render(BAND))).toEqual([...BAND_LINES, 'beneath'])
  })
})
