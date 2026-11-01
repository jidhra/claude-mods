/** What the gate remembers across this session's hooks. */
export type GateState = {
  /** Agent ids whose report has reached the main conversation. */
  delivered: string[]
  /** When the gate first denied a plan over an agent that ended with no report, by agent id. */
  firstDenied: Record<string, number>
}

declare module 'claude-code' {
  interface PluginState {
    'plan-gate': { gate: Shaped<GateState> }
  }
}
