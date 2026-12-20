/** One worker as a team's roster.json records it (skills/coordinate/roster.md). */
export type RosterWorker = {
  name: string
  /** The short id `claude --bg` printed: the first 8 characters of the session id. */
  id: string
  /** The full session id, once known. */
  sessionId?: string
  unit?: { title?: string; url?: string }
  type?: string
  mode?: string
  skill?: string
  cwd?: string
  /** Where the session runs; only `local` is supported. */
  host?: string
  branch?: string
  base?: string
  head?: string
  /** The worker's first PR (0.4 and earlier). */
  pr?: number
  /** Every PR the worker owns. */
  prs?: number[]
  repo?: string
  /** planned, running, blocked, done, retired or failed. */
  status?: string
  note?: string
  /** What the worker last reported as evidence with `team_report`. */
  evidence?: string
  /** The model and effort its session runs on (`claude --model`, `--effort`). */
  model?: string
  effort?: string
  /** What a follow-up worker needs, written by the worker when its PR waits on review. */
  handoff?: string
  /** The follow-up worker that took over this retired worker's PRs. */
  takenOverBy?: string
}

/** A question only the human can answer, kept until it is resolved. */
export type RosterDecision = { id: string; text: string; askedAt: string; askedBy: string }

export type Roster = {
  slug: string
  /** The team's name, which starts every member's session name ("payments migration: refunds"). */
  team?: string
  /** The team's color, which every member's session takes in the agent view (`/color`). */
  color?: string
  /** 1: written by hand (0.3); 2: written by the plugin's team tools. */
  version?: number
  coordinator: { name: string; sessionId?: string; goal?: string; source?: string }
  approvedAt?: string | null
  closedAt?: string | null
  /** The coordinator's short plan note, for a successor to pick up. */
  plan?: string
  decisions?: RosterDecision[]
  workers: RosterWorker[]
}

/** Someone's review or comment on a PR, as the PR watch compares it between fetches. */
export type PrActivity = { by: string; at: string; state?: string }

/** A PR as GitHub reports it: for the pane's PR column and stack, and for the coordinator's PR watch. */
export type PrInfo = {
  number: number
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  title: string
  base: string
  head: string
  /** The commits the base and head branches point at. */
  baseOid?: string
  headOid?: string
  /** Who opened it: the worker's replies come from this account, so the watch skips them. */
  author?: string
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  /** The head commit's checks, rolled up: SUCCESS, FAILURE, ERROR, PENDING or EXPECTED. */
  checks?: string
  /** The names of the head commit's failing checks. */
  failing?: string[]
  reviews?: PrActivity[]
  /** Conversation comments and the latest comment of each review thread. */
  comments?: PrActivity[]
}

/** What the pane draws: the rosters found, each worker's live state by id, and when it was read. */
export type RosterView = {
  rosters: Roster[]
  live: Record<string, string>
  /** PRs by `<owner/repo>#<number>`. */
  prs: Record<string, PrInfo>
  ownSessionId: string
  updatedAt: number
  error: string
}

declare module 'claude-code' {
  interface PluginState {
    coordinator: {
      view: Shaped<RosterView>
      /** The pane's open tab: `roster`, a channel name, or `dms`. */
      tab: Shaped<string>
      /** The conversation open in the DMs tab, or '' for the list of them. */
      dmThread: Shaped<string>
      /** Bumped after the person posts, so the pane redraws the channel. */
      posted: Shaped<number>
    }
  }
}
