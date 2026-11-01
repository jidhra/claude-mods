# Plan Gate

Stops Claude finalizing a plan until every subagent it started has finished and its report has reached the session. Drafting the plan file while agents run is still fine; only `ExitPlanMode` is held.

It replaces `~/.claude/hooks/wait-for-subagents.py`, which never blocked anything. That script counted an agent as finished once its launch receipt came back, which happens within milliseconds.

```
/plugin marketplace update claude-mods
/plugin install plan-gate@claude-mods
```

## What it does

When Claude calls `ExitPlanMode`, the gate looks at the agents the main session's model started:

| Agent | Result |
|---|---|
| `pending`, `running` or `waiting` | Denied |
| `completed` or `failed`, report not delivered yet | Denied, for up to 10 minutes after the first denial |
| `completed` or `failed`, report delivered | Allowed |
| `completed` or `failed`, no report after 10 minutes | Allowed, with a warning |
| `killed` or `idle` | Allowed |

Agents started by a plugin or by another agent don't count.

- **A hung agent:** stop it from the tasks list. A stopped agent no longer blocks.
- **If the gate itself breaks:** the plan goes through and a visible warning says it wasn't checked.
- **What it can't check:** that Claude actually weighed a report. It can only see that the report arrived. That half of the rule lives in `~/AGENTS.md`.

## How it knows

Agent status comes from `$.agent.list()`, so nothing parses transcripts.

Delivery comes from `session.append`. A report arrives in one of two shapes, and both count: a user row with origin `task-notification` when the session was idle, or a `queued_command` attachment with origin `engine` when delivered into a running turn. `hooks/gate.ts` holds these decisions, and `tests/plan-gate.test.ts` covers both shapes.

## Tools

| Command | What it does |
|---|---|
| `claude plugin validate plugins/plan-gate` | Checks the manifest and module |
| `claude plugin test plugins/plan-gate` | Runs the tests |
| `python3 plugins/plan-gate/tests/test_remove_old_hook.py` | Tests the removal script on throwaway copies |
| `plugins/plan-gate/scripts/remove-old-hook.py` | One-off, run by hand outside the sandbox after installing: removes the old hook from `settings.json` and deletes it and its staged copy. Refuses unless Plan Gate is enabled. Written 2026-11-01 |

## Live test

The unit tests alone aren't enough: the script this replaces had passing checks and never blocked. After installing, start a short-lived background agent and call `ExitPlanMode` while it runs. It must be denied. Once the agent's report arrives, the same call must go through.
