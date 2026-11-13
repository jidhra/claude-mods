import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { applyUpdate, asksUser, boardLine, boardStatus, describeBoard, GUIDE, TOOL, urlPins } from '../hooks/pinboard'

const SURFACES = ['terminal', 'desktop'] as const

const pane = (bodyColumns: number, placement: 'dock' | 'inline' = 'dock') => ({
  plugin: 'flightdeck',
  component: 'Pane' as const,
  requestId: 'flightdeck',
  props: {
    title: 'Flightdeck',
    isFocused: true,
    bodyColumns,
    placement,
    scroll: { offset: 0, bodyRows: 70 },
    view: {},
  },
})

const engine = (on: On) => {
  mock.clock(on)
  on('ui.status', () => ({ value: undefined }))
}

const texts = async (ui: { findAll: (q: { type: string }) => Promise<{ text: string }[]> }) =>
  (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')

describe('board', () => {
  test('updates add, check off, remove and decide by id', () => {
    let board = applyUpdate({ todos: [], decisions: [] }, { add_todos: ['Write it', 'Test it', 'Drop it'], open_decisions: ['Ship it?', 'Which owner?'] })
    expect(board.todos.map(t => t.id)).toEqual(['t1', 't2', 't3'])
    expect(board.decisions.map(d => d.id)).toEqual(['d1', 'd2'])
    board = applyUpdate(board, { done_todos: ['t1'], remove_todos: ['t3'], decide: [{ id: 'd1', answer: 'yes' }] })
    expect(board.todos).toEqual([
      { id: 't1', text: 'Write it', isDone: true },
      { id: 't2', text: 'Test it', isDone: false },
    ])
    expect(board.decisions).toEqual([{ id: 'd2', text: 'Which owner?' }])
    expect(applyUpdate(board, { add_todos: ['Ship it'] }).todos.at(-1)?.id).toBe('t3')
  })

  test('one todo is in progress at a time, and finishing it ends that', () => {
    let board = applyUpdate({ todos: [], decisions: [] }, { add_todos: ['a', 'b'], start_todo: 't1' })
    expect(board.todos.map(t => !!t.isActive)).toEqual([true, false])
    board = applyUpdate(board, { start_todo: 't2' })
    expect(board.todos.map(t => !!t.isActive)).toEqual([false, true])
    board = applyUpdate(board, { done_todos: ['t2'] })
    expect(board.todos.some(t => t.isActive)).toBe(false)
    expect(describeBoard(applyUpdate(board, { start_todo: 't1' }))).toBe('Pinboard now:\nt1 [>] a\nt2 [x] b')
  })

  test('the board reads back with ids', () => {
    expect(describeBoard({ todos: [], decisions: [] })).toBe('Pinboard is empty.')
    expect(describeBoard({ todos: [{ id: 't1', text: 'Write it', isDone: true }], decisions: [{ id: 'd1', text: 'Which owner?' }] })).toBe(
      'Pinboard now:\nt1 [x] Write it\nd1 [?] Which owner?',
    )
  })

  test('the mini line counts open todos and names the active one', () => {
    const b = applyUpdate({ todos: [], decisions: [] }, { add_todos: ['a', 'b'], start_todo: 't2', open_decisions: ['q?'] })
    expect(boardLine({ ...b, links: [] })).toBe('pinboard 2 todo · 1 decision · ▶ b')
  })

  test('a reply asks the user something when it ends on a question outside code', () => {
    expect(asksUser('Saved the draft.\n\nShould I delete it?')).toBe(true)
    expect(asksUser('Done.\n\n**Want me to go ahead?**')).toBe(true)
    expect(asksUser('Why did it fail? The cache was stale.\n\nFixed.\n\nTests pass.\n\nPushed.')).toBe(false)
    expect(asksUser('Run this:\n\n```\n[ -z "$x" ] && echo unset?\n```')).toBe(false)
    expect(asksUser('')).toBe(false)
  })

  test('URLs get short GitHub labels and lose trailing punctuation', () => {
    const pins = urlPins('See https://github.com/o/hivemind/pull/338, and https://mail.google.com/mail/#drafts/abc). Skip https://x.com/a@b')
    expect(pins).toEqual([
      { href: 'https://github.com/o/hivemind/pull/338', label: 'hivemind PR #338' },
      { href: 'https://mail.google.com/mail/#drafts/abc', label: 'mail.google.com/mail/#drafts/abc' },
    ])
  })
})

describe('status line', () => {
  test('decisions lead, then the todo in progress with the done count; nothing open is null', () => {
    expect(boardStatus({ todos: [], decisions: [] })).toBeNull()
    let b = applyUpdate({ todos: [], decisions: [] }, { add_todos: ['Write it', 'Test it', 'Ship it', 'Tag it'], done_todos: [] })
    b = applyUpdate(b, { done_todos: ['t1'], start_todo: 't2' })
    expect(boardStatus(b)).toBe('▸ Test it  ✓ 1/4')
    b = applyUpdate(b, { open_decisions: ['Which tag?'] })
    expect(boardStatus(b)).toBe('❓ 1 decision waiting · Which tag? · ▸ Test it  ✓ 1/4')
    b = applyUpdate(b, { open_decisions: ['Push now?'] })
    expect(boardStatus(b)).toBe('❓ 2 decisions waiting · oldest: Which tag? · ▸ Test it  ✓ 1/4')
    const allDone = applyUpdate({ todos: [], decisions: [] }, { add_todos: ['a'] })
    expect(boardStatus(applyUpdate(allDone, { done_todos: ['t1'] }))).toBeNull()
    expect(boardStatus(allDone)).toBe('✓ 0/1')
  })

  const watch = (on: On) => {
    const shown: (string | undefined)[] = []
    mock.clock(on)
    on('ui.status', (_$, e) => {
      shown.push(e.text)
      return { value: undefined }
    })
    return shown
  }

  test('with pinboardStatus on and statusLine off, the board alone drives the status', { options: { pinboardStatus: true, statusLine: false } }, async ($, on) => {
    const shown = watch(on)
    await $.tool.call({ tool: TOOL, add_todos: ['Write it', 'Test it'], start_todo: 't1' })
    expect(shown.at(-1)).toBe('▸ Write it  ✓ 0/2')
    await $.tool.call({ tool: TOOL, open_decisions: ['Ship it?'] })
    expect(shown.at(-1)).toBe('❓ 1 decision waiting · Ship it? · ▸ Write it  ✓ 0/2')
    await $.tool.call({ tool: TOOL, done_todos: ['t1', 't2'], decide: [{ id: 'd1', answer: 'yes' }] })
    expect(shown.at(-1)).toBeUndefined()
  })

  test('off by default: the board never reaches the status line', { options: { statusLine: false } }, async ($, on) => {
    const shown = watch(on)
    await $.tool.call({ tool: TOOL, add_todos: ['a'], start_todo: 't1', open_decisions: ['b?'] })
    expect(shown.every(t => t === undefined)).toBe(true)
  })
})

describe('in Flightdeck', () => {
  test('the guide names the Flightdeck tool and splits tasks by lifetime', () => {
    expect(TOOL).toBe('mcp__flightdeck__pinboard')
    expect(GUIDE).toContain(TOOL)
    expect(GUIDE).toContain('task_add')
    expect(GUIDE).toContain('outlive the session')
  })

  test('an empty board takes no room', async ($, on) => {
    engine(on)
    const ui = await $.ui.mount({ ...pane(64), surface: 'terminal' })
    const all = await texts(ui)
    expect(all).not.toContain('pinboard ·')
    expect(all).toContain('session log')
  })

  test('the tool fills the board, drawn just above the session log, and the prompt carries it', async ($, on) => {
    engine(on)
    on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'hi', scope: 'shared' }] }))
    const first = await $.tool.call({ tool: TOOL, add_todos: ['Write it', 'Test it', 'Ship it'], open_decisions: ['Should I ship it?', 'Which owner?'] })
    expect('result' in first && first.result).toContain('d2 [?] Which owner?')
    await $.tool.call({ tool: TOOL, done_todos: ['t1'], start_todo: 't2', decide: [{ id: 'd1', answer: 'yes' }] })
    for (const surface of SURFACES) {
      for (const cols of [64, 120]) {
        const ui = await $.ui.mount({ ...pane(cols), surface })
        const all = await texts(ui)
        expect(all).toContain('pinboard · 2 todo · 1 decision')
        expect(all).toContain('▰▰▰▱▱▱▱▱')
        expect(all).toContain('✓ ')
        expect(all).toContain('1 done')
        expect(all).not.toContain('Write it')
        const active = await ui.find({ type: 'Text', text: 'Test it' })
        expect(active?.props.color).toBe('claude')
        expect(active?.props.bold).toBe(true)
        expect(all).toContain('Ship it')
        expect(all).toContain('Which owner?')
        expect(all).not.toContain('Should I ship it?')
        // Directly above the session log, in both the narrow and the wide layout
        const board = all.indexOf('pinboard · 2 todo')
        const log = all.indexOf('session log')
        expect(board >= 0 && log > board).toBe(true)
        expect(all.slice(board, log)).toContain('Which owner?')
        expect(all.slice(board, log)).not.toContain('permissions')
        await ui.unmount()
      }
    }
    const { sections } = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] })
    expect(sections.map(s => s.id)).toEqual(['intro', 'flightdeck:pinboard-guide', 'flightdeck:pinboard-board'])
    expect(sections.at(-1)?.text).toBe('Pinboard now:\nt1 [x] Write it\nt2 [>] Test it\nt3 [ ] Ship it\nd2 [?] Which owner?')
  })

  test('inline, the board is one line of the summary', async ($, on) => {
    engine(on)
    await $.tool.call({ tool: TOOL, add_todos: ['a'], start_todo: 't1' })
    const ui = await $.ui.mount({ ...pane(80, 'inline'), surface: 'terminal' })
    expect(await ui.find({ text: 'pinboard 1 todo · 0 decisions · ▶ a' })).toBeDefined()
  })

  test('/clear empties the board', async ($, on) => {
    engine(on)
    on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
    await $.tool.call({ tool: TOOL, add_todos: ['a'] })
    await $.session.end({ reason: 'clear', sessionId: 's' } as never)
    const ui = await $.ui.mount({ ...pane(64), surface: 'terminal' })
    expect(await texts(ui)).not.toContain('pinboard ·')
  })

  test('subagents cannot write the board', async $ => {
    const ran = await $.tool.call({ tool: TOOL, add_todos: ['x'], agentId: 'a1' } as never)
    expect('deny' in ran && ran.deny).toContain('Only the main conversation')
  })

  test('a question left only in the reply sends Claude back once to pin it', async ($, on) => {
    on('classic.Stop', () => ({}))
    const asking = { stop_hook_active: false, last_assistant_message: 'Draft saved.\n\nShould I delete the old one?' }
    expect((await $.classic.Stop(asking)).block).toContain(TOOL)
    expect((await $.classic.Stop({ ...asking, stop_hook_active: true })).block).toBeUndefined()
    expect((await $.classic.Stop({ ...asking, last_assistant_message: 'Draft saved.' })).block).toBeUndefined()
    await $.tool.call({ tool: TOOL, open_decisions: ['Delete the old draft?'] })
    expect((await $.classic.Stop(asking)).block).toBeUndefined()
  })

  test('the tool call shows as one dim line in the transcript', async $ => {
    const ui = await $.ui.mount({
      plugin: 'flightdeck',
      surface: 'terminal',
      component: 'ToolUse',
      props: { tool_use_id: 'u1', tool: TOOL, input: { add_todos: ['a', 'b'], decide: [{ id: 'd1', answer: 'x' }] }, isRunning: false, isErrored: false, isInterrupted: false },
    })
    expect(await texts(ui)).toBe('Pinboard: +2 todo, 1 decided')
  })

  test('links come only from actions that make something, and l clears them', async ($, on) => {
    engine(on)
    on('tool.call', { tool: 'Bash' }, (_$, e) => {
      const url = e.command.startsWith('gh') ? 'https://github.com/o/repo/pull/12' : 'https://github.com/o/fixture/pull/99'
      return { result: { stdout: url + '\n', stderr: '', interrupted: false }, text: url + '\n' }
    })
    await $.tool.call({ tool: 'Bash', command: 'cat tests/fixtures.ts', tool_use_id: 'b1' } as never)
    await $.tool.call({ tool: 'Bash', command: 'gh pr create --fill', tool_use_id: 'b2' } as never)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...pane(64), surface })
      expect(await texts(ui)).toContain('links 1')
      const found = await ui.findAll({ type: 'Link' })
      expect(found.map(l => l.props.label)).toEqual(['repo PR #12'])
      await ui.unmount()
    }
    const ui = await $.ui.mount({ ...pane(64), surface: 'terminal' })
    await ui.press({ key: 'clear-links' })
    expect(await ui.find({ type: 'Link' })).toBeUndefined()
  })
})
