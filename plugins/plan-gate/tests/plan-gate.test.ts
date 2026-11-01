import { expect, test } from 'claude-code/testing'

import { GRACE_MS, judge, reportedIds } from '../hooks/gate'
import type { Agent, Row } from '../hooks/gate'

const agent = (id: string, status: string, extra: Partial<Agent> = {}): Agent => ({
  id,
  description: `agent ${id}`,
  status,
  ...extra,
})

// These two shapes are copied from a real session's transcript (2026-11-01).
const notification = (id: string) => `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>`
const idleRow = (id: string): Row => ({
  door: 'prompt',
  origin: { kind: 'task-notification' },
  message: { type: 'user', content: [{ type: 'text', text: notification(id) }] },
})
const midTurnRow = (id: string): Row => ({
  door: 'attachment',
  origin: { kind: 'engine' },
  message: { type: 'attachment', name: 'queued_command', content: [{ type: 'text', text: notification(id) }] },
})

// The hook, end to end: `on` here stands for the engine beneath the plugin.
const raise = async (
  $: any,
  on: any,
  agents: readonly Agent[],
): Promise<{ deny?: string; toasts: string[]; reachedEngine: boolean }> => {
  const toasts: string[] = []
  let reachedEngine = false
  on('agent.list', () => ({ value: agents }))
  on('clock.now', () => ({ value: 1000 }))
  on('ui.toast', (_: unknown, e: { text: string }) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('tool.call', () => {
    reachedEngine = true
    return { result: {} }
  })
  const ran = await $.tool.call({ tool: 'ExitPlanMode' })
  return { deny: ran.deny, toasts, reachedEngine }
}

test('a running agent is denied: the case the old hook never caught', async ($, on) => {
  const ran = await raise($, on, [agent('a1', 'running')])
  expect(ran.reachedEngine).toBe(false)
  expect(ran.deny).toContain('agent a1')
  expect(ran.deny).toContain('keep drafting')
})

test('an ended agent whose report has not arrived is denied', async ($, on) => {
  const ran = await raise($, on, [agent('a1', 'completed')])
  expect(ran.reachedEngine).toBe(false)
  expect(ran.deny).toContain('report not delivered')
})

test('no agents goes through', async ($, on) => {
  const ran = await raise($, on, [])
  expect(ran.deny).toBeUndefined()
  expect(ran.reachedEngine).toBe(true)
})

test('a killed agent goes through', async ($, on) => {
  const ran = await raise($, on, [agent('a1', 'killed')])
  expect(ran.reachedEngine).toBe(true)
})

test('agents a plugin or another agent started are ignored', async ($, on) => {
  const ran = await raise($, on, [
    agent('a1', 'running', { spawnedBy: 'some-mod' }),
    agent('a2', 'running', { parentId: 'a1' }),
  ])
  expect(ran.reachedEngine).toBe(true)
})

test('a broken gate allows the plan and says so', async ($, on) => {
  const toasts: string[] = []
  on('agent.list', () => {
    throw new Error('boom')
  })
  on('ui.toast', (_: unknown, e: { text: string }) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('tool.call', () => ({ result: {} }))
  const ran = await $.tool.call({ tool: 'ExitPlanMode' })
  expect(ran.deny).toBeUndefined()
  expect(toasts.join()).toContain('not checked')
})

// The stateful paths, end to end: each raises real rows and tool calls through the hooks.
const engine = (on: any, agents: () => readonly Agent[], time: () => number) => {
  const toasts: string[] = []
  on('agent.list', () => ({ value: agents() }))
  on('clock.now', () => ({ value: time() }))
  on('ui.toast', (_: unknown, e: { text: string }) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('tool.call', () => ({ result: {} }))
  return toasts
}
const deliver = ($: any, row: Row, uuid: string) =>
  $.session.append({ ...row, uuid }).catch(() => undefined) // the test has no transcript to store rows in

test('a report delivered while idle opens the gate', async ($, on) => {
  engine(on, () => [agent('a1', 'completed')], () => 1000)
  expect((await $.tool.call({ tool: 'ExitPlanMode' } as never)).deny).toBeDefined()
  await deliver($, idleRow('a1'), 'u1')
  expect((await $.tool.call({ tool: 'ExitPlanMode' } as never)).deny).toBeUndefined()
})

test('a report delivered into a running turn opens the gate', async ($, on) => {
  engine(on, () => [agent('a1', 'completed')], () => 1000)
  await deliver($, midTurnRow('a1'), 'u1')
  expect((await $.tool.call({ tool: 'ExitPlanMode' } as never)).deny).toBeUndefined()
})

test('one agent reporting does not open the gate for another', async ($, on) => {
  engine(on, () => [agent('a1', 'completed'), agent('a2', 'running')], () => 1000)
  await deliver($, idleRow('a1'), 'u1')
  const { deny } = await $.tool.call({ tool: 'ExitPlanMode' } as never)
  expect(deny).toContain('agent a2')
  expect(deny).not.toContain('agent a1')
})

test('a missing report holds the plan for the grace period, then warns', async ($, on) => {
  let now = 1000
  const toasts = engine(on, () => [agent('a1', 'completed')], () => now)

  expect((await $.tool.call({ tool: 'ExitPlanMode' } as never)).deny).toBeDefined()
  now += GRACE_MS - 1
  expect((await $.tool.call({ tool: 'ExitPlanMode' } as never)).deny).toBeDefined()
  now += 1
  expect((await $.tool.call({ tool: 'ExitPlanMode' } as never)).deny).toBeUndefined()
  expect(toasts.join()).toContain('agent a1')
})

test('messaging an agent that reported makes it report again', async ($, on) => {
  engine(on, () => [agent('a1', 'completed')], () => 1000)
  await deliver($, idleRow('a1'), 'u1')
  await $.tool.call({ tool: 'SendMessage', to: 'a1', message: 'one more thing' } as never)
  expect((await $.tool.call({ tool: 'ExitPlanMode' } as never)).deny).toBeDefined()
})

test('both real notification shapes count as delivered', () => {
  expect(reportedIds(idleRow('a1'))).toEqual(['a1'])
  expect(reportedIds(midTurnRow('a2'))).toEqual(['a2'])
})

test('text that only mentions a notification does not count', () => {
  const text = notification('a1')
  const asModel: Row = {
    door: 'response',
    origin: { kind: 'model' },
    message: { type: 'assistant', content: [{ type: 'text', text }] },
  }
  const asPerson: Row = {
    door: 'prompt',
    origin: { kind: 'user' },
    message: { type: 'user', content: [{ type: 'text', text }] },
  }
  const asOtherAttachment: Row = {
    door: 'attachment',
    origin: { kind: 'engine' },
    message: { type: 'attachment', name: 'nested_memory', content: [{ type: 'text', text }] },
  }
  const asQueueRecord: Row = { ...idleRow('a1'), door: 'queue' }
  const inSubagent: Row = { ...idleRow('a1'), agentId: 'a9' }

  for (const row of [asModel, asPerson, asOtherAttachment, asQueueRecord, inSubagent]) {
    expect(reportedIds(row)).toEqual([])
  }
})

test('judge sorts agents by what they mean for a plan', () => {
  const agents = [
    agent('live', 'waiting'),
    agent('here', 'completed'),
    agent('new', 'failed'),
    agent('old', 'completed'),
    agent('idle', 'idle'),
  ]
  const now = GRACE_MS + 100
  const verdict = judge(agents, ['here'], { new: now - 1, old: 100 }, now)

  expect(verdict.live.map(a => a.id)).toEqual(['live'])
  expect(verdict.awaiting.map(a => a.id)).toEqual(['new'])
  expect(verdict.overdue.map(a => a.id)).toEqual(['old'])
})
