import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Roster, RosterView, RosterWorker } from '../types'

const PANE = 'coordinator-roster'
const TITLE = 'Roster'
const POLL_MS = 15_000

const EMPTY: RosterView = { rosters: [], live: {}, ownSessionId: '', updatedAt: 0, error: '' }
// Change the tag when RosterView's fields change: it declines what an earlier version stored.
const view = atom({ plugin: 'coordinator', key: 'view' } as const, EMPTY, { shape: 'view-1' })

/** Every coordinator's roster.json under <config dir>/coordinators/<slug>/. */
async function readRosters($: EngineInterface): Promise<Roster[]> {
  const configDir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${await $.env.get('HOME')}/.claude`
  const root = `${configDir}/coordinators`
  if (!(await $.fs.exists(root))) return []

  const rosters: Roster[] = []
  for (const entry of await $.fs.list(root)) {
    if (entry.kind !== 'dir') continue
    const path = `${root}/${entry.name}/roster.json`
    try {
      const parsed = JSON.parse(await $.fs.read(path)) as Omit<Roster, 'slug'>
      if (Array.isArray(parsed.workers) && parsed.coordinator) rosters.push({ ...parsed, slug: entry.name })
    } catch {
      // A roster mid-write, or not JSON: skip it until the next poll.
    }
  }
  return rosters
}

/** Live state per session, keyed by both the short id and the full session id. */
async function readLive($: EngineInterface): Promise<Record<string, string>> {
  const { exitCode, stdout } = await $.process.run(['claude', 'agents', '--json'], { timeoutMs: 20_000 })
  if (exitCode !== 0) throw new Error(`claude agents --json exited ${exitCode}`)
  const live: Record<string, string> = {}
  for (const s of JSON.parse(stdout) as Array<Record<string, unknown>>) {
    // Background sessions report `state`; interactive ones `status`.
    const state = String(s.state ?? s.status ?? 'unknown')
    if (typeof s.id === 'string') live[s.id] = state
    if (typeof s.sessionId === 'string') live[s.sessionId] = state
  }
  return live
}

/** The tint `/color` gives a coordinator, so it stands out in the agent view. */
const COORDINATOR_COLOR = 'purple'
let colored = false

/**
 * Tints this session once it owns an open roster. `$.command.run` queues the
 * command until the session is idle; it rejects while the session is starting,
 * so a rejection clears the flag and the next poll tries again.
 */
function colorIfCoordinator($: EngineInterface, rosters: Roster[], ownSessionId: string) {
  if (colored || !ownSessionId) return
  if (!rosters.some(r => r.coordinator.sessionId === ownSessionId && !r.closedAt)) return
  colored = true
  void $.command.run({ command: 'color', args: COORDINATOR_COLOR }).catch(() => {
    colored = false
  })
}

async function refresh($: EngineInterface, ownSessionId: string) {
  try {
    const [rosters, live] = await Promise.all([readRosters($), readLive($)])
    const updatedAt = await $.clock.now()
    await update($, view, () => ({ rosters, live, ownSessionId, updatedAt, error: '' }))
    colorIfCoordinator($, rosters, ownSessionId)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await update($, view, v => ({ ...v, ownSessionId, error: message }))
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
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'roster', description: "Show the coordinator's worker sessions in a pane" })

    const env = await $.process.hookEnv()
    const ownSessionId = env.CLAUDE_CODE_SESSION_ID ?? ''
    await refresh($, ownSessionId)
    $.clock.every(POLL_MS, () => refresh($, ownSessionId))

    // A coordinator opens its own roster without being asked.
    const v = await read($, view)
    if (v.rosters.some(r => r.coordinator.sessionId === ownSessionId)) void $.ui.open({ id: PANE, title: TITLE })

    return started
  })

  on('command.run', { command: 'roster' }, async $ => {
    const env = await $.process.hookEnv()
    await refresh($, env.CLAUDE_CODE_SESSION_ID ?? '')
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
