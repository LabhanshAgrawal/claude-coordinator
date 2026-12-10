import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { PrInfo, Roster, RosterView, RosterWorker } from '../types'
import { prKey, prsOf, repoOf, shortTitle, stackLines } from './prs'
import { COORDINATORS, listChannels, post, readMeta, readPosts, tooLong } from './channels'
import { inkColor, teamColor } from './colors'
import { conversations, localTime, shortName, type Conversation } from './dms'
import { poll, seen } from './store'
import { teamName } from './team'
import { registerTeam, registerTools } from './tools'
import { notifyWorkers, syncBranch } from './watch'

const PANE = 'coordinator-roster'
const TITLE = 'Roster'
const POLL_MS = 15_000

const EMPTY: RosterView = { rosters: [], live: {}, prs: {}, ownSessionId: '', updatedAt: 0, error: '' }
// Change the tag when RosterView's fields change: it declines what an earlier version stored.
const view = atom({ plugin: 'coordinator', key: 'view' } as const, EMPTY, { shape: 'view-2' })

/** How a PR number is drawn by its state: open plain, merged purple, closed red and struck through. */
const PR_STYLE: Record<PrInfo['state'], { color?: string; dimColor?: boolean; strikethrough?: boolean }> = {
  OPEN: {},
  MERGED: { color: 'magenta' },
  CLOSED: { color: 'red', dimColor: true, strikethrough: true },
}
const tab = atom({ plugin: 'coordinator', key: 'tab' } as const, 'roster', { shape: 'tab-1' })
/** The conversation open in the DMs tab, or '' for the list. */
const dmThread = atom({ plugin: 'coordinator', key: 'dmThread' } as const, '', { shape: 'dm-1' })
const posted = atom({ plugin: 'coordinator', key: 'posted' } as const, 0, { shape: 'posted-1' })

/** The Done tab's key: not a channel name, which never starts with `~`. */
const DONE = '~done'

/** A worker whose work is over: retired, or failed. */
function isFinished(w: RosterWorker): boolean {
  return w.status === 'retired' || w.status === 'failed'
}

/** The team's merged and closed PRs, the latest number first. */
function finishedPrs(r: Roster, prs: Record<string, PrInfo>): PrInfo[] {
  const seenPr = new Set<number>()
  const out: PrInfo[] = []
  for (const w of r.workers) {
    const repo = repoOf(r, w)
    if (!repo) continue
    for (const n of prsOf(w)) {
      const p = prs[prKey(repo, n)]
      if (p && p.state !== 'OPEN' && !seenPr.has(n)) {
        seenPr.add(n)
        out.push(p)
      }
    }
  }
  return out.sort((a, b) => b.number - a.number)
}

/** A conversation member's full name, from the short one the list shows. */
function fullOf(c: Conversation, short: string): string {
  return c.messages.flatMap(m => [m.from, m.to]).find(n => n === short || n.endsWith(`: ${short}`) || n.endsWith(` ${short}`)) ?? short
}

/** What the person's posts from the pane are signed with. */
let human = 'you'

/** Posts as the person from the pane: logged and pushed to every member, like a member's post. */
async function humanPost($: EngineInterface, roster: Roster | undefined, channel: string, value: string) {
  const text = value.trim()
  if (!text) return
  const long = tooLong(text)
  if (long) return void $.ui.toast(long)
  const meta = await readMeta($, roster, channel)
  if (!meta) return void $.ui.toast(`No channel #${channel}.`)
  // The session whose pane it is shows the post already; everyone else gets it pushed.
  const { missed } = await post($, roster, meta, human, text, seen.own)
  if (missed.length) void $.ui.toast(`Not reached: ${missed.join(', ')}`)
  await update($, posted, n => n + 1)
}


/** What `/color` takes to clear the session's color. */
const DEFAULT_COLOR = 'default'
/** The team color this session last gave itself, or '' for none. */
let colored = ''
let role = ''
/** Whether the person opened the pane with /roster, rather than the coordinator role opening it. */
let askedForPane = false

/**
 * Tints this session with its team's color, coordinator and workers alike, so a team
 * reads as one group in the agent view (the coordinator is the one pinned on top).
 * `$.command.run` queues the command until the session is idle; it rejects while the
 * session is starting, so a rejection clears the mark and the next poll tries again.
 */
function colorAsMember($: EngineInterface) {
  const color = seen.me ? teamColor(seen.me.roster) : ''
  if (!color || color === colored) return
  colored = color
  void $.command.run({ command: 'color', args: color }).catch(() => {
    colored = ''
  })
}

/** Takes back the tint this plugin gave, once the session leaves its team. A color the person set stays. */
function uncolor($: EngineInterface) {
  if (!colored) return
  const was = colored
  colored = ''
  void $.command.run({ command: 'color', args: DEFAULT_COLOR }).catch(() => {
    colored = was
  })
}

async function refresh($: EngineInterface) {
  try {
    await poll($)
    const updatedAt = await $.clock.now()
    await update($, view, () => ({ rosters: seen.rosters, live: seen.live, prs: seen.prs, ownSessionId: seen.own, updatedAt, error: '' }))
    // A new role offers other tools: have the model's tool list asked for again.
    const now = seen.me ? `${seen.me.roster.slug}:${seen.me.role}` : ''
    if (now !== role) {
      const wasCoordinator = role.endsWith(':coordinator')
      role = now
      await $.ui.invalidate('tool.offer')
      // A coordinator that handed over or left closes the pane it opened; one /roster opened stays.
      if (wasCoordinator && seen.me?.role !== 'coordinator' && !askedForPane) await $.ui.close({ id: PANE }).catch(() => undefined)
    }
    if (seen.me) colorAsMember($)
    else uncolor($)
    // After a PR fetch: the coordinator tells each worker what changed on its PRs, and a
    // worker brings its checkout into step with a branch GitHub rebased.
    const before = seen.prsBefore
    seen.prsBefore = undefined
    if (before && seen.me?.role === 'coordinator') await notifyWorkers($, seen.me.roster, before, seen.prs)
    if (before && seen.me?.role === 'worker') await syncBranch($, seen.me, seen.prs).catch(() => undefined)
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
    human = (await $.env.get('USER')) || 'you'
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
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const v = await read($, view)
    const rosters = shown(v)
    const cols = e.props.bodyColumns ?? 80
    const rows = Math.max(5, (e.props.scroll?.bodyRows ?? 30) - 4)
    await read($, posted)

    // Tabs: the roster, then the focused team's channels, #coordinators, and its direct messages.
    const focus = rosters[0]
    const channels = focus ? (await listChannels($, focus)).filter(c => !c.archivedAt).map(c => c.name) : []
    const hasDone = rosters.some(r => r.workers.some(isFinished) || finishedPrs(r, v.prs).length > 0)
    const tabs = ['roster', ...(hasDone ? [DONE] : []), ...channels, ...(seen.rosters.length > 0 ? [COORDINATORS] : []), ...(focus ? ['dms'] : [])]
    const current = tabs.includes(await read($, tab)) ? await read($, tab) : 'roster'
    const tabBar = (
      <Box flexDirection="row" gap={1}>
        {tabs.map(t => (
          <Button key={`tab-${t}`} plain dimColor={t !== current} onPress={() => void update($, tab, () => t)}>
            {t === 'roster' ? 'Roster' : t === DONE ? 'Done' : t === 'dms' ? 'DMs' : `#${t}`}
          </Button>
        ))}
      </Box>
    )

    if (current === DONE) {
      // What's finished: retired and failed workers, then merged and closed PRs, the latest first.
      return (
        <Box flexDirection="column">
          {tabBar}
          {rosters.map(r => {
            const gone = r.workers.filter(isFinished)
            const prs = finishedPrs(r, v.prs)
            return (
              <Box key={`done-${r.slug}`} flexDirection="column" marginBottom={1}>
                <Text bold>{teamName(r)}</Text>
                {gone.length > 0 && <Text dimColor>Workers</Text>}
                {gone.map(w => (
                  <Text key={`dw-${w.name}`} wrap="truncate">
                    {'  '}
                    <Text color={inkColor(r, w.name)}>{w.name}</Text>
                    <Text dimColor>
                      {' '}
                      {w.status}
                      {prsOf(w).length ? ` · ${prsOf(w).map(n => `#${n}`).join(' ')}` : ''}
                    </Text>
                  </Text>
                ))}
                {prs.length > 0 && <Text dimColor>PRs</Text>}
                {prs.map(p => (
                  <Text key={`dp-${p.number}`} wrap="truncate">
                    {'  '}
                    <Text {...PR_STYLE[p.state]}>#{p.number}</Text> {shortTitle(p.title)}
                    <Text dimColor> ({p.state.toLowerCase()})</Text>
                  </Text>
                ))}
              </Box>
            )
          })}
        </Box>
      )
    }

    if (current === 'dms' && focus) {
      const convs = await conversations($, focus)
      const thread = await read($, dmThread)
      const open = convs.find(c => c.key === thread)
      if (!open) {
        // The conversations, latest first: who, how many messages, and when the last one came.
        return (
          <Box flexDirection="column">
            {tabBar}
            {convs.length === 0 && <Text dimColor>No direct messages yet.</Text>}
            {convs.map(c => (
              <Button key={`dm-${c.key}`} plain onPress={() => void update($, dmThread, () => c.key)}>
                <Text color={inkColor(focus, fullOf(c, c.a), human)}>{c.a}</Text> ↔ <Text color={inkColor(focus, fullOf(c, c.b), human)}>{c.b}</Text>
                <Text dimColor>
                  {'  '}
                  {c.messages.length} · {localTime(c.messages.at(-1)?.at ?? '')}
                </Text>
              </Button>
            ))}
          </Box>
        )
      }
      // One conversation, as a chat: local time, the sender's short name, the message.
      return (
        <Box flexDirection="column">
          {tabBar}
          <Button key="dm-back" plain dimColor onPress={() => void update($, dmThread, () => '')}>
            ← {open.a} ↔ {open.b}
          </Button>
          {open.messages.slice(-rows).map((m, i, all) => (
            <Box key={`m${i}`} flexDirection="column" marginTop={i > 0 && all[i - 1]?.from !== m.from ? 1 : 0}>
              {all[i - 1]?.from !== m.from && (
                <Text>
                  <Text bold color={inkColor(focus, m.from, human)}>
                    {shortName(focus, m.from)}
                  </Text>
                  <Text dimColor> {localTime(m.at)}</Text>
                </Text>
              )}
              <Text wrap="wrap">{m.text}</Text>
            </Box>
          ))}
        </Box>
      )
    }

    if (current !== 'roster') {
      // A chat: each sender's run of posts under its name in its color, a blank line between runs.
      const posts = (await readPosts($, focus?.slug, current, rows)).posts
      return (
        <Box flexDirection="column">
          {tabBar}
          {posts.length === 0 && <Text dimColor>No messages yet.</Text>}
          {posts.map((p, i) => (
            <Box key={`m${i}`} flexDirection="column" marginTop={i > 0 && posts[i - 1]?.from !== p.from ? 1 : 0}>
              {posts[i - 1]?.from !== p.from && (
                <Text>
                  <Text bold color={inkColor(focus, p.from, human)}>
                    {focus ? shortName(focus, p.from) : p.from}
                  </Text>
                  <Text dimColor> {localTime(p.at)}</Text>
                </Text>
              )}
              <Text wrap="wrap">{p.text}</Text>
            </Box>
          ))}
          {current !== 'dms' && (
            <Input
              key="post"
              placeholder={`Post to #${current} as ${human}`}
              submitLabel="Post"
              onSubmit={value => void humanPost($, focus, current, value)}
            />
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        {tabBar}
        {v.error !== '' && <Text color="red">Could not refresh: {v.error}</Text>}
        {rosters.length === 0 && <Text dimColor>No coordinator rosters. /coordinate writes one.</Text>}
        {rosters.map(r => {
          // The Roster tab is the work in flight: finished workers and PRs are in the Done tab.
          const workers = r.workers.filter(w => !isFinished(w))
          const prState = (w: RosterWorker, n: number) => {
            const repo = repoOf(r, w)
            return repo ? v.prs[prKey(repo, n)]?.state : undefined
          }
          const openPrs = (w: RosterWorker) => prsOf(w).filter(n => (prState(w, n) ?? 'OPEN') === 'OPEN')
          const states = workers.map(w => stateOf(w, v.live))
          const count = (s: string) => states.filter(x => x === s).length
          const idWidth = Math.max(0, ...workers.map(w => w.id?.length ?? 0))
          // Every open PR a worker owns, in one column: "#412 #415".
          const prText = (w: RosterWorker) => openPrs(w).map(n => `#${n}`).join(' ')
          const prWidth = Math.max(0, ...workers.map(w => prText(w).length))
          const stack = stackLines(r, Object.fromEntries(Object.entries(v.prs).filter(([, p]) => p.state === 'OPEN')))
          // ● + state column, then name, id and PR columns, one space apart.
          const fixed = 2 + STATE_WIDTH + 1 + (idWidth ? idWidth + 1 : 0) + (prWidth ? prWidth + 1 : 0)
          const nameWidth = Math.max(8, Math.min(Math.max(...workers.map(w => w.name.length)), cols - fixed))
          const finished = r.workers.length - workers.length
          return (
            <Box key={r.slug} flexDirection="column" marginBottom={1}>
              <Text bold>{teamName(r)}</Text>
              {r.coordinator.goal && <Text dimColor>{r.coordinator.goal}</Text>}
              <Text dimColor>
                {workers.length} workers · {count('working') + count('busy')} working · {count('blocked') + count('waiting')} need you · {count('gone')} gone
                {finished ? ` · ${finished} finished` : ''}
              </Text>
              {workers.map((w, i) => {
                const state = states[i] ?? 'gone'
                return (
                  <Box key={w.id} flexDirection="column">
                    <Text>
                      <Text color={COLOR[state] ?? 'white'}>● {state.padEnd(STATE_WIDTH)}</Text> <Text color={inkColor(r, w.name)}>{fit(w.name, nameWidth)}</Text>
                      {idWidth ? <Text dimColor> {(w.id ?? '').padEnd(idWidth)}</Text> : null}
                      {openPrs(w).map(n => (
                        <Text key={`pr${n}`} {...PR_STYLE[prState(w, n) ?? 'OPEN']}>
                          {' '}#{n}
                        </Text>
                      ))}
                    </Text>
                    {w.note ? (
                      <Text dimColor>
                        {' '.repeat(2 + STATE_WIDTH + 1)}
                        {w.note}
                      </Text>
                    ) : null}
                  </Box>
                )
              })}
              {stack.length > 0 && (
                <Box flexDirection="column" marginTop={1}>
                  <Text bold>Stack</Text>
                  {stack.map((l, i) =>
                    l.pr ? (
                      <Text key={`st${i}`} wrap="truncate">
                        {'  '.repeat(l.depth + 1)}
                        <Text dimColor>↳ </Text>
                        <Text {...PR_STYLE[l.pr.state]}>{l.text}</Text>
                        {l.pr.state !== 'OPEN' && <Text dimColor> ({l.pr.state.toLowerCase()})</Text>}
                      </Text>
                    ) : (
                      <Text key={`st${i}`} dimColor>
                        {'  '.repeat(l.depth)}
                        {l.text}
                      </Text>
                    ),
                  )}
                </Box>
              )}
            </Box>
          )
        })}
        {v.updatedAt > 0 && <Text dimColor>Updated {new Date(v.updatedAt).toLocaleTimeString()}</Text>}
      </Box>
    )
  })
}
