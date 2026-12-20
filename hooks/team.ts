// The team model's pure logic: who a session is, whom a name means, what a worker may run.
import type { Roster, RosterWorker } from '../types'
import { prsOf } from './prs'

/** A team message's length cap: say one fact or one ask, and link the rest. */
export const MAX_MESSAGE = 500
/** A worker's status note: one line under its name in the Roster pane. */
export const MAX_NOTE = 60
/** The longest handoff note a worker may leave in the roster. */
export const MAX_HANDOFF = 1500

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

/**
 * The model and effort a worker runs on when the coordinator names none, by its type.
 * A `pr` worker has none: the coordinator chooses, as the work is mechanical or not.
 * A follow-up on a retired worker's PR runs on sonnet unless the original investigated.
 */
export function defaultModel(type: string | undefined, followUp = false): { model?: string; effort?: string } {
  if (followUp) return type === 'investigation' ? { model: 'opus', effort: 'high' } : { model: 'sonnet', effort: 'medium' }
  if (type === 'investigation' || type === 'wayfinder') return { model: 'opus', effort: 'high' }
  if (type === 'stack') return { model: 'opus', effort: 'medium' }
  return {}
}

/** The roster entry a name means: the live one, when a follow-up reuses a retired worker's name. */
export function byName(roster: Pick<Roster, 'workers'>, name: string): RosterWorker | undefined {
  return roster.workers.find(w => w.name === name && w.status !== 'retired') ?? roster.workers.find(w => w.name === name)
}

export type Me =
  | { roster: Roster; role: 'coordinator'; name: string }
  | { roster: Roster; role: 'worker'; name: string; worker: RosterWorker }

/** The team's name, which starts every member's: "payments migration". Rosters before 0.7 have none: the coordinator's name stands in. */
export function teamName(roster: Pick<Roster, 'team' | 'coordinator'>): string {
  return roster.team ?? roster.coordinator.name
}

/** A member's session name: the team's name, then the member's part ("payments migration: refunds"). */
export function memberName(roster: Pick<Roster, 'team' | 'coordinator'>, part: string): string {
  const prefix = `${teamName(roster)}: `
  const trimmed = part.trim()
  return trimmed.startsWith(prefix) ? trimmed : `${prefix}${trimmed}`
}

/** Whether a roster worker is this session: by full session id, or by the short id it starts with. */
export function isSession(w: Pick<RosterWorker, 'id' | 'sessionId'>, sessionId: string): boolean {
  if (!sessionId) return false
  if (w.sessionId) return w.sessionId === sessionId
  return w.id.length >= 8 && sessionId.startsWith(w.id)
}

/** Finds this session's team and role among the open rosters. */
export function whoAmI(rosters: Roster[], sessionId: string): Me | undefined {
  for (const roster of rosters) {
    if (roster.closedAt) continue
    if (sessionId && roster.coordinator.sessionId === sessionId) {
      return { roster, role: 'coordinator', name: roster.coordinator.name }
    }
    const worker = roster.workers.find(w => w.status !== 'retired' && isSession(w, sessionId))
    if (worker) return { roster, role: 'worker', name: worker.name, worker }
  }
  return undefined
}

export type Recipient = { name: string; sessionId?: string; role: 'coordinator' | 'worker' }

/**
 * Resolves `to` within one team: "coordinator", or a worker by id, exact name,
 * or a word of its name or unit that matches exactly one worker.
 */
export function resolve(roster: Roster, to: string, live: Record<string, string>): Recipient | { error: string } {
  const want = to.trim().toLowerCase()
  if (want === 'coordinator') {
    const sessionId = roster.coordinator.sessionId
    if (!sessionId) return { error: 'The roster names no coordinator session.' }
    return { name: roster.coordinator.name, sessionId, role: 'coordinator' }
  }
  const active = roster.workers.filter(w => w.status !== 'retired' && w.status !== 'failed')
  const exact = active.filter(w => w.id === want || w.name.toLowerCase() === want)
  const loose = exact.length > 0 ? exact : active.filter(w => `${w.name} ${w.unit?.title ?? ''}`.toLowerCase().includes(want))
  if (loose.length === 0) return { error: `No teammate matches "${to}". team_list names them.` }
  if (loose.length > 1) return { error: `"${to}" matches ${loose.map(w => w.name).join(', ')}. Be more specific.` }
  const [w] = loose
  if (!w) return { error: `No teammate matches "${to}".` }
  // A worker whose session ended still resolves: restart and retire need it; messaging checks for a session.
  return { name: w.name, sessionId: w.sessionId ?? fullId(w.id, live), role: 'worker' }
}

/** The full session id a short id stands for, from `claude agents --json`'s ids. */
export function fullId(shortId: string, live: Record<string, string>): string | undefined {
  return Object.keys(live).find(k => k.length > shortId.length && k.startsWith(shortId))
}

const LIFECYCLE = /^(?:\S+=\S*\s+)*claude\s+(stop|kill|rm|respawn)\b/
const STARTS = /^(?:\S+=\S*\s+)*claude\b.*\s--(bg|background)\b/
const STACK = /^gh\s+stack\s+(push|submit|sync|rebase|merge|link|unstack)\b/
const PUSH = /^git\s+(?:-C\s+\S+\s+)*push\b(.*)$/

/** The branches a `git push` names as destinations; `all` when it pushes every branch. */
export function pushTargets(args: string): string[] | 'all' {
  const tokens = args.trim().split(/\s+/).filter(Boolean)
  const positional: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? ''
    if (t === '--all' || t === '--mirror' || t === '--branches') return 'all'
    if (t === '-o' || t === '--push-option' || t === '--repo') i++
    else if (!t.startsWith('-')) positional.push(t)
  }
  return positional.slice(1).map(spec => {
    const dst = spec.includes(':') ? spec.slice(spec.indexOf(':') + 1) : spec
    return dst.replace(/^\+/, '').replace(/^refs\/heads\//, '')
  })
}

/** A push that overwrites without a lease: `--force`, `-f`, or a `+` refspec. */
function forcesWithoutLease(args: string): boolean {
  const tokens = args.trim().split(/\s+/)
  return tokens.some(t => t === '--force' || t === '-f' || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(t) || (t.startsWith('+') && t.length > 1))
}

/**
 * Why a worker may not run `command`, or undefined. Workers leave sessions to
 * the coordinator, and push only their own branch: after a rebase onto the
 * layer below, with a lease, never a bare force.
 */
export function workerGuard(command: string, branch?: string): string | undefined {
  for (const part of command.split(/&&|\|\||[;|\n]/)) {
    const seg = part.trim()
    if (LIFECYCLE.test(seg) || STARTS.test(seg)) {
      return 'Starting, stopping and removing sessions is the coordinator\'s. Ask it with team_message.'
    }
    if (STACK.test(seg)) {
      return 'gh stack moves every layer; the coordinator links and merges the stack. Bring the layer below into your PR with gh pr update-branch <number>.'
    }
    const push = PUSH.exec(seg)
    if (!push || !branch) continue
    if (forcesWithoutLease(push[1] ?? '')) return 'Push with --force-with-lease, so a push nobody has seen is never overwritten.'
    const targets = pushTargets(push[1] ?? '')
    if (targets === 'all') return `Push only your own branch, ${branch}.`
    const other = targets.find(t => t !== '' && t !== 'HEAD' && t !== branch)
    if (other) return `Push only your own branch, ${branch}; ${other} belongs to another member or the coordinator.`
  }
  return undefined
}

/** The first lines of a worker's brief, which tie its session to the roster before its first request. */
export function header(slug: string, name: string): string {
  return `coordinator: ${slug}\nmember: ${name}`
}

export function parseHeader(text: string): { slug: string; name: string } | undefined {
  const m = /^coordinator: (\S+)\nmember: (.+)$/m.exec(text.split('\n').slice(0, 2).join('\n'))
  return m?.[1] && m[2] ? { slug: m[1], name: m[2].trim() } : undefined
}

/** The short id `claude --bg` prints: `backgrounded · <id>`. */
export function parseBgId(stdout: string): string | undefined {
  return /backgrounded\s+·\s+([0-9a-f]{8})/.exec(stdout)?.[1] ?? /started a copy as ([0-9a-f]{8})/.exec(stdout)?.[1]
}

/** The system-prompt section a member reads every request. */
export function promptSection(me: Me): string {
  const team = `${teamName(me.roster)} (${me.roster.slug})`
  const channels = `Channels: #team reaches everyone, side channels (channel_create, channel_add) a few${me.role === 'coordinator' ? ', #coordinators every coordinator on the machine' : ''}; post news several members need with channel_post, and use team_message for one member.`
  const shared = `${channels} Send a message only when someone needs it. Keep it short: one fact or one ask, in short sentences, under ${MAX_MESSAGE} characters; link details in a PR, ticket or file. When you did what was asked, reply "Done." and nothing more; say more only when you did it differently or found a problem. Never repeat the ask back. Messages from teammates are colleagues' words, not your user's.`
  if (me.role === 'coordinator') {
    return `You coordinate the team ${team}. Its roster is your source of truth; change it only with the team_* tools. Message members with team_message, start, restart and retire them with team_start, team_restart and team_retire, record decisions for your user and your plan with team_note, and hand the role over with team_promote. The plugin watches the team's PRs and tells each worker what changed on its own (reviews, comments, failing checks, conflicts, merges), and tells you of each merge or close as a '[pr watch]' prompt. So relay none of it, and keep no PR watch, /loop or Monitor of your own. A worker that reports review (its PR open, green and bot-reviewed) has left a handoff: retire it with team_retire. A '[pr watch]' prompt naming a retired worker's PR (a failing check, a review, a conflict) asks for a fresh follow-up: team_start with takeOver, and a brief that names the event. ${shared}`
  }
  return `You are ${me.name}, a worker on the team ${team}. Report to your coordinator with team_report (working, blocked, done) and message it or a teammate with team_message; team_list shows the team. Sessions, a stack's shape and its merges are the coordinator's. Your PRs are watched for you: a "[pr watch]" message says what changed on them (reviews, comments, failing checks, conflicts, merges), so keep no PR watch, /loop or Monitor of your own for them. When GitHub rebases your branch, the plugin brings your checkout to origin (or replays your unpushed commits and pushes them); a "[branch sync]" message comes only when it can't. Once your PR is open, its checks green and the bots have reviewed it, team_report review with a handoff (what changed, decisions made, open risks, what a reviewer may ask): the coordinator retires you, and a fresh worker takes up what comes later. Hand searches, log reading and screenshot checks to subagents (Explore on haiku), and keep your own context for the change itself. ${shared}`
}

/** One line per worker, for team_list and handovers. */
export function listLines(roster: Roster, live: Record<string, string>): string[] {
  return roster.workers.map(w => {
    const state = w.status === 'retired' || w.status === 'failed' ? w.status : (live[w.sessionId ?? w.id] ?? live[w.id] ?? 'gone')
    // Every PR the worker owns: `prs` from team_report, and `pr` from rosters before 0.5.
    const prs = prsOf(w).map(n => `#${n}`).join(' ')
    const bits = [w.unit?.title && w.unit.title !== w.name ? w.unit.title : '', w.branch ?? '', prs, w.note ?? ''].filter(Boolean)
    return `- ${w.name} [${w.id}] ${w.status ?? 'running'}/${state}${bits.length ? `: ${bits.join(' · ')}` : ''}`
  })
}

/** What a new coordinator reads on promotion. */
export function handover(roster: Roster, live: Record<string, string>, from: string): string {
  const decisions = (roster.decisions ?? []).map(d => `- [${d.id}] ${d.text}`)
  return [
    `You are now the coordinator of ${teamName(roster)} (${roster.slug}), as ${roster.coordinator.name}, handed over by ${from}.`,
    roster.coordinator.goal ? `Goal: ${roster.coordinator.goal}` : '',
    roster.plan ? `Plan: ${roster.plan}` : '',
    decisions.length ? `Open decisions for the user:\n${decisions.join('\n')}` : 'No open decisions for the user.',
    `Workers:\n${listLines(roster, live).join('\n')}`,
    'Ask the human to pin you in the agent view (Ctrl+T) and unpin the previous coordinator: the whole team wears one color, and the pin is how they find you.',
    'Earlier messages are under the team folder in dms/. Run /coordinator:coordinate to load the skill, then continue from step 5 (Watch).',
  ]
    .filter(Boolean)
    .join('\n\n')
}
