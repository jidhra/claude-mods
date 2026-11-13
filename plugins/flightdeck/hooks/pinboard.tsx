// Pinboard, folded into Flightdeck: the session's todos, open decisions and the links Claude made.
// Ported from sirkitree/pinboard (MIT, see LICENSE-pinboard); its own pane is gone, and the board
// is drawn as a Flightdeck panel above the session log.
import { atom, read, update } from 'claude-code'
import type { ElementTable, EngineInterface, On, RenderChildren } from 'claude-code'

import type { Decision, Pin, Todo } from '../types'
import { gauge, shorten } from './core'
import type { Colors } from './core'

/** The tool as the model sees it: the engine prefixes a plugin's tools with `mcp__<plugin>__`. */
export const TOOL = 'mcp__flightdeck__pinboard'

const decisions = atom({ plugin: 'flightdeck', key: 'decisions' } as const, [] as Decision[])
const todos = atom({ plugin: 'flightdeck', key: 'todos' } as const, [] as Todo[])
const links = atom({ plugin: 'flightdeck', key: 'links' } as const, [] as Pin[])

export const DESCRIPTION = [
  "Keep the session's task list and open decisions on the user's Pinboard, a panel in the Flightdeck sidebar that stays in view while the transcript scrolls.",
  'Any question you end a reply on that needs the user to answer goes in open_decisions, however small the task, even a single yes/no.',
  'Use it in place of writing task lists or decision lists in your reply, whenever the work takes 2+ distinct steps or the user gives new instructions.',
  'add_todos: one action per item. start_todo: the todo id you are working on now; exactly one is in progress at a time. done_todos / remove_todos: todo ids.',
  'Update in real time; do not batch completions. Mark a todo done only after the work is actually done, including any verification it needs, never based on intent.',
  'If blocked or partly done, leave it in progress and add a follow-up todo describing the blocker.',
  'open_decisions: questions that need the user to choose. decide: close a decision by id once the user has answered.',
  'The current board, with ids, is at the end of your system prompt.',
  "It is session-only: work that must outlive the session goes to a durable tracker (kindex task_add) instead.",
].join(' ')

// Pinboard is the person's task tracker; this rides in the system prompt beside the board
export const GUIDE = [
  "Pinboard is the user's task tracker (a panel in the Flightdeck pane beside the transcript); keep it current instead of listing tasks in replies.",
  `For any job with 2+ steps, add the todos with ${TOOL} before starting work (load it with ToolSearch first if it is deferred).`,
  'start_todo as each one begins; done_todos as each one finishes, after verifying it.',
  'Put questions that need the user in open_decisions.',
  "Pinboard holds only this session's steps and questions (/clear empties it). Kindex task_add is for work that must outlive the session (follow-ups, deferred items), never for the steps of the current job.",
].join('\n')

const strings = { type: 'array', items: { type: 'string' } }
export const SCHEMA = {
  type: 'object',
  properties: {
    add_todos: strings,
    start_todo: { type: 'string' },
    done_todos: strings,
    remove_todos: strings,
    open_decisions: strings,
    decide: {
      type: 'array',
      items: { type: 'object', properties: { id: { type: 'string' }, answer: { type: 'string' } }, required: ['id', 'answer'] },
    },
  },
}

export type Update = {
  add_todos?: string[]
  start_todo?: string
  done_todos?: string[]
  remove_todos?: string[]
  open_decisions?: string[]
  decide?: { id: string; answer: string }[]
}

export type Board = { todos: Todo[]; decisions: Decision[] }

// The next id for a prefix: one past the highest in use
const nextId = (prefix: string, ids: string[]) =>
  prefix + (Math.max(0, ...ids.map(id => Number(id.slice(prefix.length)) || 0)) + 1)

export function applyUpdate(board: Board, change: Update): Board {
  let { todos: t, decisions: d } = board
  for (const text of change.add_todos ?? []) t = [...t, { id: nextId('t', t.map(x => x.id)), text, isDone: false }]
  for (const text of change.open_decisions ?? []) d = [...d, { id: nextId('d', d.map(x => x.id)), text }]
  const done = new Set(change.done_todos ?? [])
  const removed = new Set(change.remove_todos ?? [])
  const decided = new Set((change.decide ?? []).map(x => x.id))
  t = t.filter(x => !removed.has(x.id)).map(x => (done.has(x.id) ? { ...x, isDone: true } : x))
  // One todo in progress at a time; finishing it ends its turn too
  if (change.start_todo) t = t.map(x => ({ ...x, isActive: x.id === change.start_todo }))
  t = t.map(x => (x.isDone && x.isActive ? { ...x, isActive: false } : x))
  d = d.filter(x => !decided.has(x.id))
  return { todos: t, decisions: d }
}

export function describeBoard(board: Board): string {
  if (board.todos.length + board.decisions.length === 0) return 'Pinboard is empty.'
  return [
    'Pinboard now:',
    ...board.todos.map(t => `${t.id} [${t.isDone ? 'x' : t.isActive ? '>' : ' '}] ${t.text}`),
    ...board.decisions.map(d => `${d.id} [?] ${d.text}`),
  ].join('\n')
}

// A reply asks the user something when one of its last lines, outside code, ends in a question mark
export function asksUser(reply: string): boolean {
  const prose = reply.replace(/```[\s\S]*?```/g, '')
  const lines = prose.split('\n').map(l => l.trim()).filter(Boolean).slice(-3)
  return lines.some(l => /\?[*_`)"'\]]*$/.test(l))
}

const NUDGE =
  'Your reply ends on a question for the user, but the Pinboard has no open decision. ' +
  `Call ${TOOL} with open_decisions for it (close it with decide once answered), then end your turn. ` +
  'If it was rhetorical, end your turn as is.'

const MAKES_COMMAND = /\bgh\s+(?:(?:pr|issue|release|repo|gist)\s+create|(?:pr|issue)\s+comment)\b|\bgit\s+push\b/
const MAKES_MCP = /^mcp__.*(?:create|draft|send|publish|share|canvas|upload)/i

const URL = /https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9\-._~:/?#[\]!$&'()*+,;=%@]*)?/g

export const urlPins = (text: string): Pin[] =>
  [...new Set([...text.matchAll(URL)].map(m => m[0].replace(/[)\].,;:'!?*]+$/, '')))]
    .filter(href => !href.includes('@') && href.length <= 2048)
    .map(href => {
      const gh = /github\.com\/[^/]+\/([^/]+)\/(pull|issues)\/(\d+)/.exec(href)
      return { href, label: gh ? `${gh[1]} ${gh[2] === 'pull' ? 'PR' : 'issue'} #${gh[3]}` : href.slice(8) }
    })

// ---------------------------------------------------------------- the panel

export type Pinned = Board & { links: Pin[] }

export async function readBoard($: EngineInterface): Promise<Pinned> {
  const [d, t, l] = await Promise.all([read($, decisions), read($, todos), read($, links)])
  // Todos parsed from replies by older Pinboards have no id; drop anything malformed
  return { todos: (t ?? []).filter(x => typeof x?.id === 'string'), decisions: d ?? [], links: l ?? [] }
}

export const isBoardEmpty = (b: Pinned) => b.todos.length + b.decisions.length + b.links.length === 0

/** Rows the panel takes, about: its border and header, then one per item (wrapping ignored). */
export function boardRows(b: Pinned): number {
  if (isBoardEmpty(b)) return 0
  const open = b.todos.filter(t => !t.isDone).length
  const done = b.todos.length - open
  return 3 + open + (done > 0 ? 1 : 0) + b.decisions.length + (b.links.length > 0 ? 1 + b.links.length : 0)
}

/** The one-line form for Flightdeck's mini layout. */
export function boardLine(b: Pinned): string {
  const open = b.todos.filter(t => !t.isDone)
  const active = open.find(t => t.isActive)
  return [
    `pinboard ${open.length} todo`,
    `${b.decisions.length} decision${b.decisions.length === 1 ? '' : 's'}`,
    ...(active ? [`▶ ${active.text}`] : []),
  ].join(' · ')
}

/**
 * The status-line form: open decisions first (Claude is waiting on the person), then the todo
 * in progress with the done count. Null when there is nothing to say.
 */
export function boardStatus(b: Board): string | null {
  const parts: string[] = []
  const n = b.decisions.length
  if (n > 0) {
    const first = shorten(b.decisions[0]?.text ?? '', 60)
    parts.push(n === 1 ? `❓ 1 decision waiting · ${first}` : `❓ ${n} decisions waiting · oldest: ${first}`)
  }
  const done = b.todos.filter(t => t.isDone).length
  const active = b.todos.find(t => t.isActive && !t.isDone)
  const count = b.todos.length > 0 && done < b.todos.length ? `✓ ${done}/${b.todos.length}` : null
  if (active) parts.push(`▸ ${shorten(active.text, 50)}${count ? `  ${count}` : ''}`)
  else if (count) parts.push(count)
  return parts.length > 0 ? parts.join(' · ') : null
}

export function boardPanel($: EngineInterface, els: ElementTable, C: Colors, b: Pinned, w: number) {
  const { Box, Text, Button, Link } = els
  // The text area: the width less the border and one cell of padding each side
  const inner = w - 4
  const done = b.todos.filter(t => t.isDone).length
  const open = b.todos.length - done
  const g = gauge(b.todos.length ? (done / b.todos.length) * 100 : 0, 8)

  // The glyph stays in its own column, so wrapped lines indent under the text
  const item = (glyph: RenderChildren, text: string, props: { color?: string; bold?: boolean } = {}) => (
    <Box flexDirection="row" width={inner}>
      <Box width={2} flexShrink={0}>
        {glyph}
      </Box>
      <Box flexShrink={1} flexGrow={1}>
        <Text {...props} wrap="wrap">
          {text}
        </Text>
      </Box>
    </Box>
  )

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={C.amber} paddingX={1} width={w}>
      <Box justifyContent="space-between" width={inner}>
        <Text color={C.amber} bold wrap="truncate">
          {`pinboard · ${open} todo · ${b.decisions.length} ${b.decisions.length === 1 ? 'decision' : 'decisions'}`}
        </Text>
        {b.todos.length > 0 ? (
          <Text>
            <Text color={C.main}>{g.on}</Text>
            <Text color={C.faint}>{g.off}</Text>
            <Text dimColor>{` ${done}/${b.todos.length}`}</Text>
          </Text>
        ) : null}
      </Box>
      {b.todos
        .filter(t => !t.isDone)
        .map(t =>
          t.isActive
            ? item(<Text color={C.main} bold>{'▶ '}</Text>, t.text, { color: C.main, bold: true })
            : item(<Text dimColor>{'○ '}</Text>, t.text),
        )}
      {/* Finished todos fold into one line so open work stays on top */}
      {done > 0 ? (
        <Text>
          <Text color={C.gate}>{'✓ '}</Text>
          <Text dimColor>{`${done} done`}</Text>
        </Text>
      ) : null}
      {b.decisions.map(d => item(<Text color={C.amber} bold>{'? '}</Text>, d.text))}
      {b.links.length > 0 ? (
        <Box columnGap={1}>
          <Text dimColor>{`links ${b.links.length}`}</Text>
          <Button key="clear-links" label="clear" hotkey="l" plain dimColor onPress={() => update($, links, () => [])} />
        </Box>
      ) : null}
      {b.links.map(p => (
        <Text wrap="truncate-middle">
          <Link href={p.href} label={p.label} />
        </Text>
      ))}
    </Box>
  )
}

// ---------------------------------------------------------------- hooks

// Flightdeck's own session.start, session.end and tool.call hooks call these: a module hooks an
// event once without a matcher.

export async function startPinboard($: EngineInterface) {
  await $.tool.register({ name: 'pinboard', description: DESCRIPTION, inputSchema: SCHEMA })
}

/** /clear empties the board, as the guide promises. */
export async function clearBoard($: EngineInterface) {
  await update($, todos, () => [])
  await update($, decisions, () => [])
  await update($, links, () => [])
}

type CallInput = { tool: string; command?: unknown; agentId?: string }
type CallResult = { deny?: string; isError?: boolean; text?: string }

/** Links only from actions that make something; reads, fetches and test output just mention URLs. */
export async function captureLinks($: EngineInterface, e: CallInput, ran: CallResult) {
  const makes = e.tool === 'Bash' ? MAKES_COMMAND.test(String(e.command ?? '')) : MAKES_MCP.test(e.tool)
  if (e.agentId || !makes || ran.deny !== undefined || ran.isError || typeof ran.text !== 'string') return
  const found = urlPins(ran.text)
  if (found.length > 0 && found.length <= 3) {
    await update($, links, old => [...found, ...old.filter(p => !found.some(f => f.href === p.href))].slice(0, 12))
  }
}

export function registerPinboard(on: On) {

  // The board rides at the end of the system prompt, so it never has to be repeated in replies
  on('prompt.compose', async ($, e, next) => {
    const { sections } = await next(e)
    const b = await readBoard($)
    return {
      sections: [
        ...sections,
        { id: 'flightdeck:pinboard-guide', text: GUIDE, scope: 'session' },
        { id: 'flightdeck:pinboard-board', text: describeBoard(b), scope: 'session' },
      ],
    }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    if (e.agentId) return { deny: 'Only the main conversation updates the Pinboard.' }
    const b = applyUpdate(await readBoard($), e as Update)
    await update($, todos, () => b.todos)
    await update($, decisions, () => b.decisions)
    return { result: describeBoard(b) }
  })

  // A question left only in the reply scrolls away; send Claude back once to pin it
  on('classic.Stop', async ($, e, next) => {
    const ran = await next(e)
    if (ran.block || e.stop_hook_active || !asksUser(e.last_assistant_message ?? '')) return ran
    if ((await read($, decisions)).length > 0) return ran
    return { ...ran, block: NUDGE }
  })

  // An update is one dim line in the transcript; the board itself is in the pane
  on('ui.render', { component: 'ToolUse', props: { tool: TOOL } }, async ($, e) => {
    const { Text } = $.ui.resolve(e)
    const change = (e.props.input ?? {}) as Update
    const parts = [
      change.add_todos?.length && `+${change.add_todos.length} todo`,
      change.start_todo && `started ${change.start_todo}`,
      change.done_todos?.length && `${change.done_todos.length} done`,
      change.remove_todos?.length && `-${change.remove_todos.length} todo`,
      change.open_decisions?.length && `+${change.open_decisions.length} decision`,
      change.decide?.length && `${change.decide.length} decided`,
    ].filter(Boolean)
    return <Text dimColor>{'Pinboard: ' + (parts.join(', ') || 'no change')}</Text>
  })

  on('ui.render', { component: 'ToolResult', props: { tool: TOOL } }, async ($, e, next) =>
    e.props.isErrored ? next(e) : $.ui.resolve(e).Text({ children: [''] }),
  )
}
