import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Roster, RosterView, RosterWorker } from '../types'
import { poll, seen } from './store'
import { registerTeam, registerTools } from './tools'

const PANE = 'coordinator-roster'
const TITLE = 'Roster'
const POLL_MS = 15_000

const EMPTY: RosterView = { rosters: [], live: {}, ownSessionId: '', updatedAt: 0, error: '' }
// Change the tag when RosterView's fields change: it declines what an earlier version stored.
const view = atom({ plugin: 'coordinator', key: 'view' } as const, EMPTY, { shape: 'view-1' })

/** The tint `/color` gives a coordinator, so it stands out in the agent view. */
const COORDINATOR_COLOR = 'purple'
/** What `/color` takes to clear the session's color. */
const DEFAULT_COLOR = 'default'
let colored = false
let role = ''
/** Whether the person opened the pane with /roster, rather than the coordinator role opening it. */
let askedForPane = false

/**
 * Tints this session once it coordinates an open team. `$.command.run` queues
 * the command until the session is idle; it rejects while the session is
 * starting, so a rejection clears the flag and the next poll tries again.
 */
function colorIfCoordinator($: EngineInterface) {
  if (colored || seen.me?.role !== 'coordinator') return
  colored = true
  void $.command.run({ command: 'color', args: COORDINATOR_COLOR }).catch(() => {
    colored = false
  })
}

/** Takes back the tint this plugin gave, once the session stops coordinating. A color the person set stays. */
function uncolor($: EngineInterface) {
  if (!colored) return
  colored = false
  void $.command.run({ command: 'color', args: DEFAULT_COLOR }).catch(() => {
    colored = true
  })
}

async function refresh($: EngineInterface) {
  try {
    await poll($)
    const updatedAt = await $.clock.now()
    await update($, view, () => ({ rosters: seen.rosters, live: seen.live, ownSessionId: seen.own, updatedAt, error: '' }))
    // A new role offers other tools: have the model's tool list asked for again.
    const now = seen.me ? `${seen.me.roster.slug}:${seen.me.role}` : ''
    if (now !== role) {
      const wasCoordinator = role.endsWith(':coordinator')
      role = now
      await $.ui.invalidate('tool.offer')
      // A coordinator that handed over or left closes the pane it opened; one /roster opened stays.
      if (wasCoordinator && seen.me?.role !== 'coordinator' && !askedForPane) await $.ui.close({ id: PANE }).catch(() => undefined)
    }
    if (seen.me?.role === 'coordinator') colorIfCoordinator($)
    else uncolor($)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await update($, view, v => ({ ...v, ownSessionId: seen.own, error: message }))
  }
}

function stateOf(worker: RosterWorker, live: Record<string, string>): string {
  if (worker.status === 'retired' || worker.status === 'failed' || worker.status === 'planned') return worker.status
  const hit = live[worker.id] ?? Object.entries(live).find(([key]) => key.startsWith(worker.id))?.[1]
  return hit ?? 'gone'
}

const COLOR: Record<string, string> = {
  working: 'green',
  busy: 'green',
  blocked: 'yellow',
  waiting: 'yellow',
  idle: 'cyan',
  done: 'cyan',
  gone: 'red',
  failed: 'red',
}

const STATE_WIDTH = 8

/** Pads `text` to `width`, or cuts it to fit with an ellipsis. */
function fit(text: string, width: number): string {
  return text.length <= width ? text.padEnd(width) : `${text.slice(0, width - 1)}…`
}

/** This session's own roster first when it is a coordinator; otherwise every open roster. */
function shown(v: RosterView): Roster[] {
  const own = v.rosters.filter(r => r.coordinator.sessionId && v.ownSessionId && r.coordinator.sessionId === v.ownSessionId)
  return own.length > 0 ? own : v.rosters.filter(r => !r.closedAt)
}

export const register: Register = on => {
  registerTeam(on)

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'roster', description: "Show the coordinator's worker sessions in a pane" })
    await registerTools($)

    const env = await $.process.hookEnv()
    seen.own = env.CLAUDE_CODE_SESSION_ID ?? ''
    await refresh($)
    $.clock.every(POLL_MS, () => refresh($))

    // A coordinator opens its own roster without being asked.
    if (seen.me?.role === 'coordinator') void $.ui.open({ id: PANE, title: TITLE })

    return started
  })

  on('command.run', { command: 'roster' }, async $ => {
    await refresh($)
    askedForPane = true
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'Roster pane opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const v = await read($, view)
    const rosters = shown(v)
    const cols = e.props.bodyColumns ?? 80

    return (
      <Box flexDirection="column">
        {v.error !== '' && <Text color="red">Could not refresh: {v.error}</Text>}
        {rosters.length === 0 && <Text dimColor>No coordinator rosters. /coordinate writes one.</Text>}
        {rosters.map(r => {
          const states = r.workers.map(w => stateOf(w, v.live))
          const count = (s: string) => states.filter(x => x === s).length
          const idWidth = Math.max(0, ...r.workers.map(w => w.id?.length ?? 0))
          const prWidth = Math.max(0, ...r.workers.map(w => (w.pr ? `#${w.pr}`.length : 0)))
          // ● + state column, then name, id and PR columns, one space apart.
          const fixed = 2 + STATE_WIDTH + 1 + (idWidth ? idWidth + 1 : 0) + (prWidth ? prWidth + 1 : 0)
          const nameWidth = Math.max(8, Math.min(Math.max(...r.workers.map(w => w.name.length)), cols - fixed))
          return (
            <Box key={r.slug} flexDirection="column" marginBottom={1}>
              <Text bold>{r.coordinator.name}</Text>
              {r.coordinator.goal && <Text dimColor>{r.coordinator.goal}</Text>}
              <Text dimColor>
                {r.workers.length} workers · {count('working') + count('busy')} working · {count('blocked') + count('waiting')} need you · {count('gone')} gone
              </Text>
              {r.workers.map((w, i) => {
                const state = states[i] ?? 'gone'
                return (
                  <Box key={w.id} flexDirection="column">
                    <Text>
                      <Text color={COLOR[state] ?? 'white'}>● {state.padEnd(STATE_WIDTH)}</Text> {fit(w.name, nameWidth)}
                      {idWidth ? <Text dimColor> {(w.id ?? '').padEnd(idWidth)}</Text> : null}
                      {prWidth ? <Text dimColor> {(w.pr ? `#${w.pr}` : '').padEnd(prWidth)}</Text> : null}
                    </Text>
                    {w.note ? <Text dimColor>{' '.repeat(2 + STATE_WIDTH + 1)}{w.note}</Text> : null}
                  </Box>
                )
              })}
            </Box>
          )
        })}
        {v.updatedAt > 0 && <Text dimColor>Updated {new Date(v.updatedAt).toLocaleTimeString()}</Text>}
      </Box>
    )
  })
}
