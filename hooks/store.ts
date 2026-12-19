// Reading and writing rosters, and what this session last read of them.
import type { EngineInterface } from 'claude-code'

import type { PrInfo, Roster } from '../types'
import { fetchPrs } from './prs'
import { whoAmI, type Me } from './team'

/** What the last poll found, for the hooks that answer between polls. */
export const seen: {
  rosters: Roster[]
  live: Record<string, string>
  prs: Record<string, PrInfo>
  /** The PRs as they stood before the last fetch, until the PR watch takes them. */
  prsBefore?: Record<string, PrInfo>
  own: string
  me?: Me
} = {
  rosters: [],
  live: {},
  prs: {},
  own: '',
}

/** How long one fetch of the PRs serves every session: GitHub's GraphQL budget is the person's, shared by all. */
const PR_TTL_MS = 60_000

/** When the shared PR file this session last took was fetched. */
let prsFetchedAt = 0

type PrCache = { fetchedAt: number; prs: Record<string, PrInfo> }

/**
 * The team's PRs, fetched once a minute by one session for all of them: the
 * session whose claim on prs.json lands fetches, and the rest read what it
 * wrote. A merged or closed PR is not fetched again, so once
 * every PR is merged or closed the fetch makes no GitHub call.
 */
export async function sharedPrs($: EngineInterface, rosters: Roster[]): Promise<PrCache> {
  const file = `${await coordinatorsDir($)}/prs.json`
  const now = await $.clock.now()
  const { version } = await $.fs.stat(file).catch(() => ({ version: 0 }))
  let cache: PrCache = { fetchedAt: 0, prs: {} }
  try {
    cache = JSON.parse(await $.fs.read(file)) as PrCache
  } catch {
    // No file yet, or not JSON: fetch afresh.
  }
  if ((cache.fetchedAt && now - cache.fetchedAt < PR_TTL_MS) || rosters.every(r => r.closedAt)) return cache
  const claimed = await $.fs.write(file, JSON.stringify({ ...cache, fetchedAt: now }), { ifVersion: version ?? 0 })
  if (!claimed.isSet) return cache
  const done = new Set(Object.keys(cache.prs).filter(k => cache.prs[k]?.state !== 'OPEN'))
  const prs = { ...cache.prs, ...(await fetchPrs($, rosters, done).catch(() => ({}))) }
  await $.fs.write(file, JSON.stringify({ fetchedAt: now, prs }))
  return { fetchedAt: now, prs }
}

export async function coordinatorsDir($: EngineInterface): Promise<string> {
  const configDir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${await $.env.get('HOME')}/.claude`
  return `${configDir}/coordinators`
}

/** Every team's roster.json under <config dir>/coordinators/<slug>/. */
export async function readRosters($: EngineInterface): Promise<Roster[]> {
  const root = await coordinatorsDir($)
  if (!(await $.fs.exists(root))) return []

  const rosters: Roster[] = []
  for (const entry of await $.fs.list(root)) {
    if (entry.kind !== 'dir' || entry.name.startsWith('_')) continue
    try {
      const parsed = JSON.parse(await $.fs.read(`${root}/${entry.name}/roster.json`)) as Omit<Roster, 'slug'>
      if (Array.isArray(parsed.workers) && parsed.coordinator) rosters.push({ ...parsed, slug: entry.name })
    } catch {
      // A roster mid-write, missing, or not JSON: skip it until the next poll.
    }
  }
  return rosters
}

/** Live state per session, keyed by both the short id and the full session id. */
export async function readLive($: EngineInterface): Promise<Record<string, string>> {
  const { exitCode, stdout } = await $.process.run(['claude', 'agents', '--json'], { timeoutMs: 20_000 })
  if (exitCode !== 0) throw new Error(`claude agents --json exited ${exitCode}`)
  const live: Record<string, string> = {}
  for (const s of JSON.parse(stdout) as Array<Record<string, unknown>>) {
    // A background session listed with no process is a stale entry: its session was killed.
    if (s.kind === 'background' && s.pid === null) continue
    // Background sessions report `state`; interactive ones `status`.
    const state = String(s.state ?? s.status ?? 'unknown')
    if (typeof s.id === 'string') live[s.id] = state
    if (typeof s.sessionId === 'string') live[s.sessionId] = state
  }
  return live
}

/** Re-reads rosters and live state, and works out this session's team and role. */
export async function poll($: EngineInterface): Promise<void> {
  const [rosters, live] = await Promise.all([readRosters($), readLive($)])
  seen.rosters = rosters
  seen.live = live
  seen.me = whoAmI(rosters, seen.own)
  const shared = await sharedPrs($, rosters).catch(() => undefined)
  if (shared && shared.fetchedAt !== prsFetchedAt) {
    prsFetchedAt = shared.fetchedAt
    const before = seen.prs
    seen.prs = { ...seen.prs, ...shared.prs }
    seen.prsBefore = before
  }
}

/**
 * Changes one roster with a compare-and-swap write, so two sessions never
 * clobber each other: read at a version, write only while it still stands.
 */
export async function changeRoster($: EngineInterface, slug: string, change: (r: Roster) => Roster | string): Promise<Roster | string> {
  const path = `${await coordinatorsDir($)}/${slug}/roster.json`
  for (let attempt = 0; attempt < 5; attempt++) {
    const { version } = await $.fs.stat(path)
    const current = { ...(JSON.parse(await $.fs.read(path)) as Omit<Roster, 'slug'>), slug }
    const next = change(JSON.parse(JSON.stringify(current)) as Roster)
    if (typeof next === 'string') return next
    const { slug: _slug, ...body } = { ...next, version: 2 }
    const { isSet } = await $.fs.write(path, `${JSON.stringify(body, null, 2)}\n`, { ifVersion: version ?? 0 })
    if (isSet) {
      const known = seen.rosters.some(r => r.slug === slug)
      seen.rosters = known ? seen.rosters.map(r => (r.slug === slug ? next : r)) : [...seen.rosters, next]
      seen.me = whoAmI(seen.rosters, seen.own)
      return next
    }
  }
  return 'The roster kept changing under this write; try again.'
}

/**
 * The full session id behind a short id, from its transcript's file name
 * (<config dir>/projects/<project>/<session id>.jsonl): a session that ended
 * is no longer listed live, but its conversation can still be resumed.
 */
export async function findSessionId($: EngineInterface, shortId: string): Promise<string | undefined> {
  if (!/^[0-9a-f]{8}$/.test(shortId)) return undefined
  const projects = `${(await coordinatorsDir($)).replace(/\/coordinators$/, '')}/projects`
  if (!(await $.fs.exists(projects))) return undefined
  for (const dir of await $.fs.list(projects)) {
    if (dir.kind !== 'dir') continue
    const hit = (await $.fs.list(`${projects}/${dir.name}`)).find(f => f.kind === 'file' && f.name.startsWith(shortId) && f.name.endsWith('.jsonl'))
    if (hit) return hit.name.slice(0, -'.jsonl'.length)
  }
  return undefined
}

/** A message kept in a team's dms/: a direct message, or a worker's status report to its coordinator. */
export type Logged = { at: string; from: string; to: string; text: string; kind?: 'dm' | 'report' }

/** Keeps one message as its own file, so the log needs no lock. */
export async function logMessage($: EngineInterface, slug: string, entry: Omit<Logged, 'at'>): Promise<void> {
  const at = new Date(await $.clock.now()).toISOString()
  const file = `${await coordinatorsDir($)}/${slug}/dms/${at.replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 8)}.json`
  await $.fs.write(file, JSON.stringify({ at, ...entry }), { ifVersion: 0 })
}
