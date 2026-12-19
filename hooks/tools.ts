// The team tools, who is offered them, and the guard on what a worker runs.
import type { EngineInterface, Register } from 'claude-code'

import { pickTeamColor } from './colors'
import type { Roster, RosterWorker } from '../types'
import { channelAdd, channelArchive, channelCreate, channelLeave, channelList, channelPost, channelRead } from './channel-tools'
import { changeRoster, coordinatorsDir, findSessionId, logMessage, poll, seen } from './store'
import { prsOf } from './prs'
import {
  EFFORTS,
  MAX_HANDOFF,
  MAX_MESSAGE,
  MAX_NOTE,
  byName,
  defaultModel,
  fullId,
  handover,
  header,
  isSession,
  listLines,
  memberName,
  parseBgId,
  parseHeader,
  promptSection,
  resolve,
  teamName,
  workerGuard,
  type Me,
} from './team'

type On = Parameters<Register>[0]

const PREFIX = 'mcp__coordinator__'
const MEMBER_TOOLS = ['team_list', 'team_message', 'channel_list', 'channel_post', 'channel_read', 'channel_create', 'channel_add', 'channel_leave'] as const
const WORKER_TOOLS = ['team_report'] as const
const COORDINATOR_TOOLS = ['team_note', 'team_start', 'team_restart', 'team_retire', 'team_promote', 'team_cleanup', 'channel_archive'] as const

const str = (description: string) => ({ type: 'string', description })

const SPECS = [
  {
    name: 'team_create',
    description: 'Creates a team with this session as its coordinator, once the user approved the roster: writes its roster file. Then add workers with team_start.',
    inputSchema: {
      type: 'object',
      properties: { name: str('The team\'s name, e.g. "payments migration": it starts every member\'s session name, and you become "<name>: coordinator"'), goal: str('One line'), source: str('Link to the planning map, project or issue list') },
      required: ['name', 'goal'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_list',
    description: "Lists your team: its coordinator, each worker's unit, branch, PR, roster status and live state, and the decisions waiting on the user.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    isReadOnly: true as const,
  },
  {
    name: 'team_message',
    description: `Sends a short message to your coordinator ("coordinator") or a teammate (name, id, or a word of its unit). One fact or one ask, under ${MAX_MESSAGE} characters; link details.`,
    inputSchema: {
      type: 'object',
      properties: { to: str('"coordinator", or a teammate'), text: str(`The message, under ${MAX_MESSAGE} characters`) },
      required: ['to', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_report',
    description: 'Reports your status to your coordinator and records it in the roster: working, blocked (say on what), or done (give the evidence your done criterion asks).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['working', 'blocked', 'review', 'done'], description: 'review: your PR is open, green and bot-reviewed, and waits on people; give a handoff' },
        note: str(
          `What you're doing or waiting on, written to fit in ${MAX_NOTE} characters (e.g. "green, waiting on re-approval"). Leave out PR numbers and stack position: the Roster pane shows them.`,
        ),
        evidence: str('For done: links or facts that show it'),
        prs: { type: 'array', items: { type: 'number' }, description: 'Every PR you own, as they open; the pane shows each with its state' },
        branch: str('Your branch'),
        head: str('Your branch head after a push'),
        handoff: str(`For review: what a fresh worker taking up your PR needs, in ${MAX_HANDOFF} characters: what changed, decisions made, open risks, what a reviewer may ask`),
      },
      required: ['status', 'note'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_note',
    description: "Coordinator only. Sets the team's plan note, records a decision only the user can make, or resolves one by id.",
    inputSchema: {
      type: 'object',
      properties: { plan: str('The short plan a successor would need'), decide: str('A decision for the user'), resolve: str('The id of a decision now settled') },
      additionalProperties: false,
    },
  },
  {
    name: 'team_start',
    description: 'Coordinator only. Starts a worker: adds it to the roster, then starts a background session with your brief, tied to the team.',
    inputSchema: {
      type: 'object',
      properties: {
        name: str('The worker\'s part of its name, its unit in a few words ("refunds"); the team\'s name goes in front'),
        brief: str("The worker's whole context: unit, link, skill, done criterion, standing rules"),
        cwd: str('Absolute directory to start it in; with takeOver, the retired worker\'s'),
        model: str('Its model: opus, sonnet, or a full model name. Defaults by type: opus for investigation, wayfinder and stack; sonnet for a takeOver. A pr worker needs one: sonnet for mechanical work, opus where it needs design judgment'),
        effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'], description: 'Its effort. Defaults: high for investigation and wayfinder, medium otherwise' },
        takeOver: str("A retired worker whose PRs this one takes up after a PR event; its handoff, unit, branch and PRs carry over"),
        unit: str('Unit title'),
        url: str('Unit link'),
        type: str('wayfinder, pr, investigation or stack'),
        mode: str('AFK or HITL'),
        branch: str('Its branch, if known'),
        base: str('Its base: the trunk, or the branch it stacks on'),
      },
      required: ['name', 'brief'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_restart',
    description: 'Coordinator only. Restarts a worker with its conversation, under the same id, and sends it your prompt (say where to pick up and to re-arm its watches).',
    inputSchema: {
      type: 'object',
      properties: {
        member: str('The worker'),
        prompt: str('Where it picks up'),
        session: str("Optional: the session to use instead of the roster's, e.g. one resumed by hand (short or full id)"),
      },
      required: ['member', 'prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_retire',
    description: "Coordinator only. Retires a worker whose done criterion you verified: stops and removes its session. Keeps it if its worktree holds unpushed work.",
    inputSchema: { type: 'object', properties: { member: str('The worker') }, required: ['member'], additionalProperties: false },
  },
  {
    name: 'team_cleanup',
    description: "Coordinator only. Removes the team's sessions the roster no longer names: old ones a restart left stopped, and entries with no process. Conversations stay on disk; a worktree that may hold unsaved work is kept.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'team_promote',
    description: 'Coordinator only. Hands the coordinator role to a worker, which gets a handover summary. You leave the team unless keepAsWorker.',
    inputSchema: {
      type: 'object',
      properties: { member: str('The worker to promote'), keepAsWorker: { type: 'boolean' } },
      required: ['member'],
      additionalProperties: false,
    },
  },
  {
    name: 'channel_list',
    description: 'Lists your channels: #team (everyone), channels teammates made, and #coordinators (every coordinator on the machine) for a coordinator. Says how many posts each holds.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    isReadOnly: true as const,
  },
  {
    name: 'channel_post',
    description: `Posts to a channel you are in; every other member gets it. For news several members need. One fact or one ask, under ${MAX_MESSAGE} characters. Use team_message for one member.`,
    inputSchema: {
      type: 'object',
      properties: { channel: str('Channel name, e.g. team'), text: str(`Under ${MAX_MESSAGE} characters`) },
      required: ['channel', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'channel_read',
    description: "Reads a channel's latest posts. On joining a long channel, read it here or have a subagent summarise it.",
    inputSchema: {
      type: 'object',
      properties: { channel: str('Channel name'), limit: { type: 'number', description: 'How many of the latest posts (default 30)' } },
      required: ['channel'],
      additionalProperties: false,
    },
    isReadOnly: true as const,
  },
  {
    name: 'channel_create',
    description: 'Creates a channel for teammates working on related things, with a one-line description; you are in it. Add members now or with channel_add.',
    inputSchema: {
      type: 'object',
      properties: {
        channel: str('Name: lowercase words, e.g. stack'),
        description: str('One line: what it is for'),
        members: { type: 'array', items: { type: 'string' }, description: 'Teammates to add' },
      },
      required: ['channel', 'description'],
      additionalProperties: false,
    },
  },
  {
    name: 'channel_add',
    description: 'Adds a teammate to a channel you are in. It is told the description and how many earlier posts there are.',
    inputSchema: {
      type: 'object',
      properties: { channel: str('Channel name'), member: str('The teammate') },
      required: ['channel', 'member'],
      additionalProperties: false,
    },
  },
  {
    name: 'channel_leave',
    description: 'Leaves a channel you no longer need. #team and #coordinators cannot be left.',
    inputSchema: { type: 'object', properties: { channel: str('Channel name') }, required: ['channel'], additionalProperties: false },
  },
  {
    name: 'channel_archive',
    description: 'Coordinator only. Archives a channel; its posts stay readable.',
    inputSchema: { type: 'object', properties: { channel: str('Channel name') }, required: ['channel'], additionalProperties: false },
  },
]

// A registered tool's result is checked against an MCP tool's output shape: plain text passes.
const ok = (text: string) => ({ result: text })
const no = (text: string) => ({ deny: text })

/** Whether a role is offered a tool. */
export function offers(me: Me | undefined, tool: string): boolean {
  if (tool === 'team_create') return !me
  if (!me) return false
  if ((MEMBER_TOOLS as readonly string[]).includes(tool)) return true
  if ((WORKER_TOOLS as readonly string[]).includes(tool)) return me.role === 'worker'
  if ((COORDINATOR_TOOLS as readonly string[]).includes(tool)) return me.role === 'coordinator'
  return false
}

export async function registerTools($: EngineInterface): Promise<void> {
  for (const spec of SPECS) await $.tool.register({ ...spec, isDeferred: false })
}

function findWorker(roster: Roster, ref: string): RosterWorker | string {
  const hit = resolve(roster, ref, seen.live)
  if ('error' in hit) return hit.error
  if (hit.role !== 'worker') return 'That is the coordinator.'
  return byName(roster, hit.name) ?? `No worker named ${hit.name}.`
}

async function send($: EngineInterface, me: Me, to: string, text: string, kind: 'dm' | 'report' = 'dm'): Promise<string> {
  const hit = resolve(me.roster, to, seen.live)
  if ('error' in hit) return hit.error
  if (!hit.sessionId) return `${hit.name} has no live session to message; the coordinator can team_restart it.`
  if (hit.sessionId === seen.own) return 'That is you.'
  const sent = await $.session.send({ to: { sessionId: hit.sessionId }, text: `[${me.roster.slug}] ${me.name}: ${text}` })
  if (!sent.isDelivered) return `Not delivered to ${hit.name}: ${sent.reason}`
  await logMessage($, me.roster.slug, { from: me.name, to: hit.name, text, kind }).catch(() => undefined)
  return `Sent to ${hit.name}.`
}

async function run($: EngineInterface, argv: string[], cwd?: string) {
  const { exitCode, stdout, stderr } = await $.process.run(argv, { timeoutMs: 60_000, ...(cwd ? { cwd } : {}) })
  return { exitCode, out: `${stdout}\n${stderr}`.trim() }
}

/**
 * Waits until `claude agents --json` no longer lists a session, up to a minute.
 * The wait runs in a child process: a hook's own sleeps count against its time
 * budget, and a hook past it is cut off with no answer, while a process in flight
 * does not count.
 */
// A listed session with no process is a stale entry, and counts as gone.
const WAIT_GONE = 'for i in $(seq 10); do claude agents --json | jq -e --arg id "$1" \'any(.[]; .id == $id and .pid != null)\' >/dev/null || exit 0; sleep 2; done; exit 1'

/** Waits until a respawned session has a process again, so a message reaches it. */
const WAIT_LIVE = 'for i in $(seq 10); do claude agents --json | jq -e --arg id "$1" \'any(.[]; .id == $id and .pid != null)\' >/dev/null && exit 0; sleep 2; done; exit 1'

async function waitGone($: EngineInterface, id: string): Promise<boolean> {
  const { exitCode } = await $.process.run(['sh', '-c', WAIT_GONE, 'sh', id], { timeoutMs: 30_000 })
  await poll($)
  return exitCode === 0 && seen.live[id] === undefined
}

const STATUS = { working: 'running', blocked: 'blocked', review: 'review', done: 'done' } as const

/** The role the system prompt last carried, and the role a prompt's context last told. */
let composedRole = ''
let toldRole = ''
const roleKey = (me: Me) => `${me.roster.slug}:${me.role}:${me.name}`

/** The session name this session last gave itself, so each name is set once. */
let named = ''

/**
 * Keeps this session's name the roster's: "<team>: coordinator" after a team_create
 * or a handover, a worker's name after the roster renames it. Names are how people
 * find the team in the agent view.
 */
async function keepName($: EngineInterface, me: Me | undefined): Promise<void> {
  if (!me || me.name === named) return
  named = me.name
  await $.command.run({ command: 'rename', args: me.name }).catch(() => undefined)
}

export function registerTeam(on: On): void {
  // Each role sees its tools only; a call re-checks the role.
  on('tool.offer', async ($, e, next) => {
    if (!e.tool.startsWith(PREFIX)) return next(e)
    return { isOffered: offers(seen.me, e.tool.slice(PREFIX.length)), breakPromptCache: true }
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (!seen.me) return composed
    composedRole = roleKey(seen.me)
    return { sections: [...composed.sections, { id: 'coordinator:team', text: promptSection(seen.me), scope: 'session' as const }] }
  })

  // A worker's first prompt names its team and its name: tie the session to the roster before the first request.
  // The role line also rides on the first prompt after a role change, where a plugin ahead of this one
  // passes prompt.compose on without it.
  on('prompt.submit', async ($, e, next) => {
    const claim = parseHeader(e.text)
    if (claim && seen.own && seen.me?.name !== claim.name) {
      await changeRoster($, claim.slug, r => {
        const w = byName(r, claim.name)
        if (!w) return `No member ${claim.name}.`
        w.sessionId = seen.own
        w.id = seen.own.slice(0, 8)
        if (w.status === 'planned') w.status = 'running'
        return r
      }).catch(() => undefined)
      await $.ui.invalidate('tool.offer')
    }
    const me = seen.me
    if (!me || e.command || roleKey(me) === composedRole || roleKey(me) === toldRole) return next(e)
    toldRole = roleKey(me)
    return next({ ...e, context: [...(e.context ?? []), promptSection(me)] })
  })

  // A command can't run while a turn is held, so the session takes its roster name as each turn ends.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (!e.agentId) await keepName($, seen.me)
    return done
  })

  on('tool.call', { tool: 'Bash' }, ($, e, next) => {
    const me = seen.me
    if (me?.role !== 'worker') return next(e)
    const why = workerGuard(e.command, me.worker.branch)
    return why ? { deny: `coordinator: ${why}` } : next(e)
  })

  on('tool.run', { tool: `${PREFIX}team_create` }, async ($, e) => {
    if (!offers(seen.me, 'team_create')) return no(`This session already belongs to the team ${seen.me?.roster.slug}.`)
    return createTeam($, e as unknown as Input)
  })

  for (const tool of [...MEMBER_TOOLS, ...WORKER_TOOLS, ...COORDINATOR_TOOLS]) {
    on('tool.run', { tool: `${PREFIX}${tool}` }, async ($, e) => {
      const me = seen.me
      if (!offers(me, tool) || !me) return no(`${tool} is not yours: ${me ? `you are this team's ${me.role}` : 'this session is on no team'}.`)
      // A failure inside a tool comes back as its error, not as a call no hook answered.
      return answerTool($, tool, e as unknown as Input, me).catch((err: unknown) => no(`${tool} failed: ${err instanceof Error ? err.message : String(err)}`))
    })
  }
}

type Input = Record<string, unknown>
type Answer = ReturnType<typeof ok> | ReturnType<typeof no>

/** A team's slug: its name, lowercased and hyphenated. */
export function slugOf(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

async function createTeam($: EngineInterface, i: Input): Promise<Answer> {
  if (!seen.own) return no('This session has no id to coordinate from.')
  const team = String(i.name).trim().replace(/:\s*coordinator$/i, '')
  const slug = slugOf(team)
  if (!slug) return no('Give the team a name.')
  const at = new Date(await $.clock.now()).toISOString()
  const roster = {
    version: 2,
    team,
    color: pickTeamColor(seen.rosters, team),
    coordinator: { name: `${team}: coordinator`, sessionId: seen.own, goal: String(i.goal), ...(i.source ? { source: String(i.source) } : {}) },
    approvedAt: at,
    closedAt: null,
    plan: '',
    decisions: [],
    workers: [],
  }
  const { isSet } = await $.fs.write(`${await coordinatorsDir($)}/${slug}/roster.json`, `${JSON.stringify(roster, null, 2)}\n`, { ifVersion: 0 })
  if (!isSet) return no(`A team named ${slug} already exists. Pick another name.`)
  await poll($)
  await $.ui.invalidate('tool.offer')
  return ok(
    `Team ${slug} created; you coordinate it as ${roster.coordinator.name}. Every member's session wears ${roster.color} in the agent view; ask the human to pin you (Ctrl+T) so you stay on top. Start workers with team_start.`,
  )
}

async function answerTool($: EngineInterface, tool: string, i: Input, me: Me): Promise<Answer> {
  switch (tool) {
    case 'team_list':
      return teamList($, i, me)
    case 'team_message':
      return teamMessage($, i, me)
    case 'team_report':
      return teamReport($, i, me)
    case 'team_note':
      return teamNote($, i, me)
    case 'team_start':
      return teamStart($, i, me)
    case 'team_restart':
      return teamRestart($, i, me)
    case 'team_retire':
      return teamRetire($, i, me)
    case 'team_promote':
      return teamPromote($, i, me)
    case 'channel_list':
      return channelList($, i, me)
    case 'channel_post':
      return channelPost($, i, me)
    case 'channel_read':
      return channelRead($, i, me)
    case 'channel_create':
      return channelCreate($, i, me)
    case 'channel_add':
      return channelAdd($, i, me)
    case 'channel_leave':
      return channelLeave($, i, me)
    case 'channel_archive':
      return channelArchive($, i, me)
    case 'team_cleanup':
      return teamCleanup($, i, me)
    default:
      return no(`Unknown tool ${tool}.`)
  }
}

async function teamList(_$: EngineInterface, _i: Input, me: Me): Promise<Answer> {
  const r = me.roster
  const decisions = (r.decisions ?? []).map(d => `- [${d.id}] ${d.text}`)
  return ok(
    [
      `Team ${teamName(r)} (${r.slug}). You are ${me.role === 'coordinator' ? 'its coordinator' : me.name}.`,
      `Coordinator: ${r.coordinator.name}`,
      `Workers:\n${listLines(r, seen.live).join('\n')}`,
      decisions.length ? `Waiting on the user:\n${decisions.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  )
}

async function teamMessage($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  const text = String(i.text ?? '').trim()
  if (!text) return no('Say something.')
  if (text.length > MAX_MESSAGE) return no(`That is ${text.length} characters. Shorten it to under ${MAX_MESSAGE}: one fact or one ask, and link the details.`)
  const result = await send($, me, String(i.to ?? ''), text)
  return result.startsWith('Sent') ? ok(result) : no(result)
}

async function teamReport($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  if (me.role !== 'worker') return no('Only workers report.')
  const status = String(i.status) as keyof typeof STATUS
  const note = String(i.note ?? '').trim()
  const evidence = i.evidence ? String(i.evidence) : undefined
  const handoff = String(i.handoff ?? '').trim()
  if (status === 'review' && !handoff) return no('Give a handoff with review: what changed, decisions made, open risks, what a reviewer may ask.')
  if (handoff.length > MAX_HANDOFF) return no(`The handoff is ${handoff.length} characters. Rewrite it to fit in ${MAX_HANDOFF}; link the rest.`)
  if (note.length > MAX_NOTE) return no(`The note is ${note.length} characters. Rewrite it to fit in ${MAX_NOTE}: what you're doing or waiting on. Put detail in evidence.`)
  if (/#\d+/.test(note)) return no('Leave PR numbers out of the note: the Roster pane shows your PRs. Pass them in prs.')
  if (`${note} ${evidence ?? ''}`.length > MAX_MESSAGE) return no(`Shorten the note and evidence to under ${MAX_MESSAGE} characters; link the rest.`)
  const changed = await changeRoster($, me.roster.slug, r => {
    const w = r.workers.find(x => isSession(x, seen.own))
    if (!w) return 'You are not on this roster.'
    w.status = STATUS[status] ?? w.status
    w.note = note
    if (evidence) w.evidence = evidence
    if (handoff) w.handoff = handoff
    if (Array.isArray(i.prs)) w.prs = [...new Set([...(w.prs ?? []), ...(w.pr ? [w.pr] : []), ...i.prs.filter((n): n is number => typeof n === 'number')])]
    if (i.branch) w.branch = String(i.branch)
    if (i.head) w.head = String(i.head)
    w.sessionId ??= seen.own
    return r
  })
  if (typeof changed === 'string') return no(changed)
  const line = `${status}: ${note}${evidence ? ` (evidence: ${evidence})` : ''}${handoff ? ' (handoff in the roster)' : ''}`
  const sent = await send($, me, 'coordinator', line, 'report')
  return ok(`Recorded ${status}. ${sent}`)
}

async function teamNote($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  const at = new Date(await $.clock.now()).toISOString()
  const changed = await changeRoster($, me.roster.slug, r => {
    if (i.plan !== undefined) r.plan = String(i.plan)
    r.decisions ??= []
    if (i.decide) r.decisions.push({ id: `d${Date.parse(at).toString(36)}`, text: String(i.decide), askedAt: at, askedBy: me.name })
    if (i.resolve) r.decisions = r.decisions.filter(d => d.id !== String(i.resolve))
    return r
  })
  return typeof changed === 'string' ? no(changed) : ok(`Noted. ${(changed.decisions ?? []).length} decision(s) wait on the user.`)
}

async function teamStart($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  const name = memberName(me.roster, String(i.name))
  if (me.roster.workers.some(w => w.name === name && w.status !== 'retired')) return no(`${name} is already on the roster.`)
  // A follow-up takes up a retired worker's PRs, from its handoff rather than its whole conversation.
  const from = i.takeOver ? retiredWorker(me.roster, String(i.takeOver)) : undefined
  if (typeof from === 'string') return no(from)
  const cwd = i.cwd ? String(i.cwd) : from?.cwd
  if (!cwd) return no('Give cwd: the directory to start it in.')
  const type = i.type ? String(i.type) : from?.type
  const fallback = defaultModel(type, Boolean(from))
  const model = i.model ? String(i.model) : fallback.model
  if (!model) return no('Choose its model: sonnet for mechanical work (a pattern migration, a swap, copy, lint or type fixes), opus where it needs design judgment. Say which and why in the brief.')
  const effort = i.effort ? String(i.effort) : (fallback.effort ?? 'medium')
  if (!(EFFORTS as readonly string[]).includes(effort)) return no(`effort is one of ${EFFORTS.join(', ')}.`)
  const prs = from ? prsOf(from) : []
  const planned = await changeRoster($, me.roster.slug, r => {
    r.workers.push({
      name,
      id: '',
      status: 'planned',
      cwd,
      host: 'local',
      model,
      effort,
      ...(i.unit ? { unit: { title: String(i.unit), ...(i.url ? { url: String(i.url) } : {}) } } : from?.unit ? { unit: from.unit } : {}),
      ...(type ? { type } : {}),
      ...(i.mode ? { mode: String(i.mode) } : from?.mode ? { mode: from.mode } : {}),
      ...(i.branch ? { branch: String(i.branch) } : from?.branch ? { branch: from.branch } : {}),
      ...(i.base ? { base: String(i.base) } : from?.base ? { base: from.base } : {}),
      ...(from?.repo ? { repo: from.repo } : {}),
      ...(prs.length ? { prs } : {}),
    })
    // The PRs move to the follow-up, so their news reaches it and not the coordinator.
    const old = from && r.workers.find(x => x.status === 'retired' && x.name === from.name && x.id === from.id)
    if (old) Object.assign(old, { prs: [], pr: undefined, takenOverBy: name })
    return r
  })
  if (typeof planned === 'string') return no(planned)
  const carried = from
    ? `You take up ${prs.map(n => `#${n}`).join(', ') || 'the work'} from ${from.name}, retired once its PR waited on review.${from.branch ? ` Its branch is ${from.branch}: check it out in a worktree of your own.` : ''} Its handoff:\n\n${from.handoff ?? '(none left: read the PR)'}\n\n`
    : ''
  const started = await run($, ['claude', '--bg', '--model', model, '--effort', effort, '-n', name, `${header(me.roster.slug, name)}\n\n${carried}${String(i.brief)}`], cwd)
  const id = parseBgId(started.out)
  await changeRoster($, me.roster.slug, r => {
    const w = r.workers.find(x => x.name === name && x.status === 'planned')
    if (!w) return r
    if (id) Object.assign(w, { id, status: w.sessionId ? w.status : 'running' })
    else Object.assign(w, { status: 'failed', note: started.out.slice(0, 200) })
    return r
  })
  return id ? ok(`Started ${name} as ${id} on ${model}, ${effort} effort.`) : no(`claude --bg did not start ${name}:\n${started.out}`)
}

/** The latest retired worker a name or id means. */
function retiredWorker(roster: Roster, ref: string): RosterWorker | string {
  const name = memberName(roster, ref)
  const hit = roster.workers.filter(w => w.status === 'retired' && (w.name === name || w.name === ref || w.id === ref)).at(-1)
  if (!hit) return `No retired worker named ${ref}.`
  if (hit.takenOverBy) return `${hit.name}'s PRs went to ${hit.takenOverBy} already.`
  return hit
}

async function teamRestart($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  const w = findWorker(me.roster, String(i.member))
  if (typeof w === 'string') return no(w)
  // A session given by hand (one resumed outside the roster) replaces the roster's.
  const short = i.session ? String(i.session).slice(0, 8) : w.id
  const sessionId = (i.session && String(i.session).length > 8 ? String(i.session) : undefined) ?? (i.session ? undefined : w.sessionId) ?? fullId(short, seen.live) ?? (await findSessionId($, short))
  if (!sessionId) return no(`No session or transcript found for ${w.name} (${short}).`)
  const prompt = `${header(me.roster.slug, w.name)}\n\n${String(i.prompt)}`
  // `claude respawn` restarts a session, running or stopped, under the same id: no second
  // entry is left behind, and the session keeps its worktree.
  const respawned = await run($, ['claude', 'respawn', short])
  if (respawned.exitCode === 0) {
    await $.process.run(['sh', '-c', WAIT_LIVE, 'sh', short], { timeoutMs: 30_000 })
    await changeRoster($, me.roster.slug, r => {
      const x = byName(r, w.name)
      if (x) Object.assign(x, { id: short, sessionId, status: 'running' })
      return r
    })
    const sent = await $.session.send({ to: { sessionId }, text: prompt })
    return sent.isDelivered
      ? ok(`Restarted ${w.name} as ${short}.`)
      : no(`Respawned ${w.name} (${short}), but the prompt was not delivered: ${sent.reason}. Send it with team_message.`)
  }
  // A session the CLI no longer lists can't be respawned: resume it from its transcript.
  // Stop it whether or not it looks live: `claude agents` can keep listing a killed session, and
  // stopping one that ended is harmless. Then wait a little, and resume either way: a session
  // still listed is continued under a new id, and its old entry is removed below.
  await run($, ['claude', 'stop', short])
  await waitGone($, short)
  const tuned = [...(w.model ? ['--model', w.model] : []), ...(w.effort ? ['--effort', w.effort] : [])]
  const resumed = await run($, ['claude', '--bg', '--resume', sessionId, ...tuned, '-n', w.name, `${header(me.roster.slug, w.name)}\n\n${String(i.prompt)}`], w.cwd)
  const id = parseBgId(resumed.out)
  if (!id) return no(`Resume failed:\n${resumed.out}`)
  await changeRoster($, me.roster.slug, r => {
    const x = byName(r, w.name)
    if (x) Object.assign(x, { id, status: 'running', ...(id === short ? { sessionId } : { sessionId: undefined }) })
    return r
  })
  if (id === short) return ok(`Restarted ${w.name} as ${id}.`)
  // The conversation goes on under the new id: remove the old session, which `claude rm` keeps on disk.
  const removed = await run($, ['claude', 'rm', short])
  return ok(
    removed.exitCode === 0
      ? `Restarted ${w.name} as ${id}; removed its old session ${short}.`
      : `Restarted ${w.name} as ${id}; its old session ${short} stays: ${removed.out.split('\n')[0]}`,
  )
}

/**
 * Removes the team's sessions the roster no longer names: ones a restart replaced
 * and left stopped. `claude rm` keeps each conversation, and refuses a worktree
 * that may hold unsaved work.
 */
async function teamCleanup($: EngineInterface, _i: Input, me: Me): Promise<Answer> {
  const { exitCode, stdout } = await $.process.run(['claude', 'agents', '--json', '--all'], { timeoutMs: 20_000 })
  if (exitCode !== 0) return no('claude agents --json --all failed.')
  const names = new Set(me.roster.workers.map(w => w.name))
  const onRoster = new Set([...me.roster.workers.map(w => w.id), (me.roster.coordinator.sessionId ?? '').slice(0, 8)])
  const sessions = JSON.parse(stdout) as Array<{ id?: string; name?: string; state?: string; kind?: string; pid?: number | null }>
  const stale = sessions.filter(
    s => s.id && !onRoster.has(s.id) && s.name && (names.has(s.name) || s.name.startsWith(`${teamName(me.roster)}:`) || s.name.startsWith(`${me.roster.coordinator.name}:`)) && (s.state === 'stopped' || (s.kind === 'background' && s.pid === null)),
  )
  if (!stale.length) return ok('Nothing to clean up.')
  const lines: string[] = []
  for (const s of stale) {
    const removed = await run($, ['claude', 'rm', s.id as string])
    lines.push(removed.exitCode === 0 ? `removed ${s.id} (${s.name})` : `kept ${s.id} (${s.name}): ${removed.out.split('\n')[0]}`)
  }
  return ok(lines.join('\n'))
}

async function teamRetire($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  const w = findWorker(me.roster, String(i.member))
  if (typeof w === 'string') return no(w)
  await run($, ['claude', 'stop', w.id])
  const removed = await run($, ['claude', 'rm', w.id])
  const retired = removed.exitCode === 0
  await changeRoster($, me.roster.slug, r => {
    const x = byName(r, w.name)
    if (x) Object.assign(x, retired ? { status: 'retired' } : { status: 'done', note: `rm refused: ${removed.out.slice(0, 160)}` })
    return r
  })
  const bare = prsOf(w).length && !w.handoff ? ' It left no handoff: a follow-up would start from the PR alone.' : ''
  return retired ? ok(`Retired ${w.name}.${bare}`) : no(`Stopped ${w.name}, but claude rm refused, so it stays:\n${removed.out}`)
}

async function teamPromote($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  const w = findWorker(me.roster, String(i.member))
  if (typeof w === 'string') return no(w)
  const sessionId = w.sessionId ?? fullId(w.id, seen.live)
  if (!sessionId) return no(`${w.name} has no known session id.`)
  const keep = i.keepAsWorker === true
  const changed = await changeRoster($, me.roster.slug, r => {
    const old = r.coordinator
    // A named team keeps "<team>: coordinator" for whoever holds the role; the one stepping down
    // stays, if kept, as "<team>: previous coordinator". Older teams swap the names as they were.
    r.coordinator = { ...old, name: r.team ? old.name : w.name, sessionId }
    r.workers = r.workers.filter(x => x.name !== w.name)
    const stays = r.team ? memberName(r, 'previous coordinator') : old.name
    if (keep) r.workers.push({ name: stays, id: seen.own.slice(0, 8), sessionId: seen.own, status: 'running', host: 'local' })
    return r
  })
  if (typeof changed === 'string') return no(changed)
  await $.ui.invalidate('tool.offer')
  const sent = await $.session.send({ to: { sessionId }, text: handover(changed, seen.live, me.name) })
  return ok(`${w.name} now coordinates ${changed.slug}${keep ? '; you stay as a worker' : '; you have left the team'}. ${sent.isDelivered ? 'Handover sent.' : `Handover not delivered: ${sent.reason}`}`)
}
