import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { GateState } from '../types'
import { denial, judge, names, reportedIds } from './gate'
import type { Agent, Row } from './gate'

// Change the tag when GateState's fields change: it declines what an earlier version stored.
const EMPTY: GateState = { delivered: [], firstDenied: {} }
const gate = atom({ plugin: 'plan-gate', key: 'gate' } as const, EMPTY, { shape: 'gate-1' })

export const register: Register = on => {
  on('tool.call', { tool: 'ExitPlanMode' }, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)

    const agents = (await $.agent.list()) as readonly Agent[]
    const state = await read($, gate)
    const now = await $.clock.now()
    const verdict = judge(agents, state.delivered, state.firstDenied, now)

    if (verdict.live.length || verdict.awaiting.length) {
      const stamped = Object.fromEntries(verdict.awaiting.map(agent => [agent.id, now]))
      await update($, gate, s => ({ ...s, firstDenied: { ...stamped, ...s.firstDenied } }))
      return { deny: denial(verdict) }
    }

    if (verdict.overdue.length) {
      void $.ui.toast(`Plan Gate: allowing this plan with no report from ${names(verdict.overdue)}.`)
    }
    return next(e)
  }).catch(($, e, next) => {
    // A gate must not wedge plan mode, but it must not fail silently either.
    void $.ui.toast('Plan Gate failed, so this plan was not checked. Confirm every agent has reported.')
    return next(e)
  })

  on('session.append', async ($, e, next) => {
    const ids = reportedIds(e as unknown as Row)
    if (ids.length) {
      await update($, gate, s => ({ ...s, delivered: [...new Set([...s.delivered, ...ids])] }))
    }
    return next(e)
  }).catch(($, e, next) => next(e)) // Bookkeeping must never stop a row being stored.

  // A message resumes an ended agent under the same id, and it will report again.
  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    const target = ((await $.agent.list()) as readonly (Agent & { name?: string })[]).find(
      agent => agent.id === e.to || agent.name === e.to,
    )
    if (target) {
      await update($, gate, s => ({
        delivered: s.delivered.filter(id => id !== target.id),
        firstDenied: Object.fromEntries(Object.entries(s.firstDenied).filter(([id]) => id !== target.id)),
      }))
    }
    return next(e)
  }).catch(($, e, next) => next(e))
}
