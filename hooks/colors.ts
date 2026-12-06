// Each member's color: the same in the agent view (its session's /color) and in the pane.
import type { Roster } from '../types'

/** The session colors `/color` takes, purple left out: it marks the coordinator. */
export const WORKER_COLORS = ['blue', 'green', 'yellow', 'orange', 'pink', 'cyan', 'red'] as const
export type SessionColor = (typeof WORKER_COLORS)[number] | 'purple'

/** How the pane draws each session color, close to the agent view's. */
const INK: Record<SessionColor, string> = {
  purple: 'magenta',
  blue: 'blue',
  green: 'green',
  yellow: 'yellow',
  orange: '#ff8700',
  pink: '#ff5faf',
  cyan: 'cyan',
  red: 'red',
}

/** FNV-1a: a small, stable hash, so a name keeps its color on every machine and after a restart. */
function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

/**
 * A member's session color. The coordinator is purple. A worker takes the color its
 * name hashes to, moved on to the next free one while an earlier worker holds it, so
 * neighbours differ until every color is taken; workers are only ever appended, so a
 * worker keeps its color. A name the roster no longer has (an old message) takes its hash.
 */
export function memberColor(roster: Roster, name: string): SessionColor | undefined {
  if (name === roster.coordinator.name) return 'purple'
  const index = roster.workers.findIndex(w => w.name === name)
  if (index < 0) return WORKER_COLORS[hash(name) % WORKER_COLORS.length]
  const taken = new Map<SessionColor, number>()
  let color: SessionColor = WORKER_COLORS[0]
  for (const w of roster.workers.slice(0, index + 1)) {
    const start = hash(w.name) % WORKER_COLORS.length
    // The least-used color, starting the search from the name's own.
    const fewest = Math.min(...WORKER_COLORS.map(c => taken.get(c) ?? 0))
    for (let k = 0; k < WORKER_COLORS.length; k++) {
      const c = WORKER_COLORS[(start + k) % WORKER_COLORS.length] as SessionColor
      if ((taken.get(c) ?? 0) === fewest) {
        color = c
        break
      }
    }
    taken.set(color, (taken.get(color) ?? 0) + 1)
  }
  return color
}

/** The color the pane draws a member's name in; none without a team, or for the person (`human`). */
export function inkColor(roster: Roster | undefined, name: string, human?: string): string | undefined {
  if (!roster || name === human) return undefined
  const c = memberColor(roster, name)
  return c ? INK[c] : undefined
}
