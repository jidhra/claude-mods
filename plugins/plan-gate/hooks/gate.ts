// The gate's decisions, with no engine calls, so tests can hold every branch.

/** The fields of `$.agent.list()` the gate reads. */
export type Agent = {
  id: string
  description: string
  status: string
  parentId?: string
  spawnedBy?: string
}

export type Row = {
  agentId?: string
  door: string
  origin: { kind: string }
  message: {
    type: string
    name?: string
    content: readonly { type: string; text?: string }[]
  }
}

export type Verdict = {
  /** Still working: never allowed through. */
  live: Agent[]
  /** Ended, report not here yet, still inside the grace period. */
  awaiting: Agent[]
  /** Ended and past the grace period with no report: allowed through, with a warning. */
  overdue: Agent[]
}

/** How long an ended agent's missing report holds a plan. Nothing can stop an agent that already ended. */
export const GRACE_MS = 10 * 60 * 1000

const LIVE = new Set(['pending', 'running', 'waiting'])
const NOTIFICATION = /<task-notification>\s*<task-id>([^<\s]+)<\/task-id>/g

/**
 * The agent ids a row reports on, when that row reaches the main conversation.
 *
 * A notification arrives one of two ways: as its own user row when the session
 * was idle, or as a `queued_command` attachment, origin `engine`, when delivered
 * into a running turn. Text anywhere else, such as the model quoting the tag or a
 * file holding it, is not a report. The `queue` door is only the queue's record.
 */
export function reportedIds(row: Row): string[] {
  if (row.agentId !== undefined || row.door === 'queue') return []
  const isNotification =
    row.origin.kind === 'task-notification' ||
    (row.message.type === 'attachment' && row.message.name === 'queued_command')
  if (!isNotification) return []

  const ids: string[] = []
  for (const block of row.message.content) {
    if (block.type !== 'text' || !block.text) continue
    for (const match of block.text.matchAll(NOTIFICATION)) ids.push(match[1])
  }
  return ids
}

/** Sorts the agents the main session's model started by what they mean for a plan. */
export function judge(
  agents: readonly Agent[],
  delivered: readonly string[],
  firstDenied: Readonly<Record<string, number>>,
  now: number,
): Verdict {
  const verdict: Verdict = { live: [], awaiting: [], overdue: [] }
  for (const agent of agents) {
    if (agent.parentId !== undefined || agent.spawnedBy !== undefined) continue
    if (LIVE.has(agent.status)) verdict.live.push(agent)
    else if (agent.status !== 'completed' && agent.status !== 'failed') continue
    else if (delivered.includes(agent.id)) continue
    else if (now - (firstDenied[agent.id] ?? now) >= GRACE_MS) verdict.overdue.push(agent)
    else verdict.awaiting.push(agent)
  }
  return verdict
}

/** The denial, which the model reads as its next instruction. */
export function denial(verdict: Verdict): string {
  const lines = ['Plan not finalized: not every agent has reported back.']
  if (verdict.live.length) lines.push(`Still running: ${names(verdict.live)}.`)
  if (verdict.awaiting.length) lines.push(`Finished, report not delivered yet: ${names(verdict.awaiting)}.`)
  lines.push(
    'You may keep drafting the plan file. Do not call ExitPlanMode again until each of these has',
    'reported and you have considered its output. To stop waiting on a running agent, stop it.',
  )
  return lines.join('\n')
}

export function names(agents: readonly Agent[]): string {
  return agents.map(agent => agent.description || agent.id).join(', ')
}
