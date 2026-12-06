// Direct messages as conversations: who talked to whom, with short names and local times.
import type { EngineInterface } from 'claude-code'

import type { Roster } from '../types'
import { coordinatorsDir, type Logged } from './store'
import { teamName } from './team'

/** A report from before 0.6.3, which logged no kind: a status line a worker sent its coordinator. */
const OLD_REPORT = /^(working|blocked|done): /

export function isReport(m: Logged, roster: Roster): boolean {
  if (m.kind) return m.kind === 'report'
  return OLD_REPORT.test(m.text) && !roster.workers.some(w => w.name === m.to)
}

/**
 * A member's name, short: the team's prefix gone, words every name shares gone
 * ("data pattern"), and whoever coordinates is "coordinator".
 */
export function shortName(roster: Roster, name: string): string {
  const coord = roster.coordinator.name
  if (name === coord) return 'coordinator'
  const prefix = [`${teamName(roster)}: `, `${coord}: `].find(p => name.startsWith(p))
  let short = prefix ? name.slice(prefix.length) : name
  // A named team's members all start with its name: nothing more to strip.
  if (roster.team) return short.trim() || name
  const names = roster.workers.map(w => w.name)
  const words = (s: string) => s.toLowerCase().split(/\s+/)
  const common = names.length > 1 ? words(names[0] ?? '').filter(word => names.every(n => words(n).includes(word))) : []
  short = short
    .split(/\s+/)
    .filter(word => !common.includes(word.toLowerCase()))
    .join(' ')
    .replace(/:$/, '')
  // An earlier coordinator's name shrinks to its last word, e.g. "lead" or "coordinator".
  return short.trim() || name
}

export type Conversation = { key: string; a: string; b: string; messages: Logged[] }

/** A team's direct messages grouped by the pair who exchanged them, the latest conversation first. */
export async function conversations($: EngineInterface, roster: Roster): Promise<Conversation[]> {
  const dir = `${await coordinatorsDir($)}/${roster.slug}/dms`
  if (!(await $.fs.exists(dir))) return []
  const byPair = new Map<string, Conversation>()
  const names = (await $.fs.list(dir)).filter(f => f.kind === 'file').map(f => f.name).sort()
  for (const name of names) {
    let m: Logged
    try {
      m = JSON.parse(await $.fs.read(`${dir}/${name}`)) as Logged
    } catch {
      continue
    }
    if (isReport(m, roster)) continue
    const [a, b] = [shortName(roster, m.from), shortName(roster, m.to)].sort()
    const key = `${a}\u0000${b}`
    const c = byPair.get(key) ?? { key, a: a as string, b: b as string, messages: [] }
    c.messages.push(m)
    byPair.set(key, c)
  }
  return [...byPair.values()].sort((x, y) => (y.messages.at(-1)?.at ?? '').localeCompare(x.messages.at(-1)?.at ?? ''))
}

/** An ISO time as the reader's local hours and minutes. */
export function localTime(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
