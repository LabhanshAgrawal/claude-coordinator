/** One worker as the coordinate skill's roster.json records it (roster.md). */
export type RosterWorker = {
  name: string
  id: string
  unit?: { title?: string; url?: string }
  type?: string
  mode?: string
  status?: string
  pr?: number
  base?: string
  note?: string
}

export type Roster = {
  slug: string
  coordinator: { name: string; sessionId?: string; goal?: string; source?: string }
  closedAt?: string | null
  workers: RosterWorker[]
}

/** What the pane draws: the rosters found, each worker's live state by id, and when it was read. */
export type RosterView = {
  rosters: Roster[]
  live: Record<string, string>
  ownSessionId: string
  updatedAt: number
  error: string
}

declare module 'claude-code' {
  interface PluginState {
    coordinator: { view: Shaped<RosterView> }
  }
}
