// What the channel tools answer.
import type { EngineInterface } from 'claude-code'

import { COORDINATORS, TEAM, channelName, listChannels, myChannels, post, readMeta, readPosts, sessionOf, tooLong, writeMeta } from './channels'
import { seen } from './store'
import type { Me } from './team'

type Input = Record<string, unknown>
type Answer = { result: string } | { deny: string }

const ok = (text: string): Answer => ({ result: text })
const no = (text: string): Answer => ({ deny: text })

/** A channel this member may use: #coordinators for coordinators, else one of its team's it belongs to. */
async function memberChannel($: EngineInterface, me: Me, raw: unknown) {
  const name = channelName(String(raw ?? ''))
  if (!name) return 'Name a channel.'
  if (name === COORDINATORS && me.role !== 'coordinator') return '#coordinators is for coordinators. Ask yours with team_message.'
  const meta = await readMeta($, me.roster, name)
  if (!meta) return `No channel #${name}. channel_list shows yours.`
  if (meta.archivedAt) return `#${name} is archived.`
  if (!meta.members.includes(me.name)) return `You are not in #${name}. Ask a member to channel_add you.`
  return meta
}

/** A one-line notice to one teammate, from the plugin on behalf of `me`. */
async function tell($: EngineInterface, me: Me, member: string, text: string): Promise<void> {
  const sessionId = sessionOf(me.roster, member)
  if (sessionId && sessionId !== seen.own) await $.session.send({ to: { sessionId }, text: `[${me.roster.slug}] ${text}` }).catch(() => undefined)
}

export async function channelList($: EngineInterface, _i: Input, me: Me): Promise<Answer> {
  const lines: string[] = []
  for (const c of await myChannels($, me)) {
    const { total } = await readPosts($, me.roster.slug, c.name, 0)
    lines.push(`- #${c.name} (${c.members.length} members, ${total} posts): ${c.description}`)
  }
  return ok(lines.length ? lines.join('\n') : 'No channels.')
}

export async function channelPost($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  const meta = await memberChannel($, me, i.channel)
  if (typeof meta === 'string') return no(meta)
  const text = String(i.text ?? '').trim()
  if (!text) return no('Say something.')
  const long = tooLong(text)
  if (long) return no(long)
  const { reached, missed } = await post($, me.roster, meta, me.name, text, seen.own)
  return ok(`Posted to #${meta.name}; reached ${reached.length}.${missed.length ? ` Not reached: ${missed.join(', ')}.` : ''}`)
}

export async function channelRead($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  const meta = await memberChannel($, me, i.channel)
  if (typeof meta === 'string') return no(meta)
  const limit = typeof i.limit === 'number' && i.limit > 0 ? Math.min(i.limit, 200) : 30
  const { posts, total } = await readPosts($, me.roster.slug, meta.name, limit)
  if (!posts.length) return ok(`#${meta.name} has no posts.`)
  const head = total > posts.length ? `Latest ${posts.length} of ${total} posts in #${meta.name}:` : `#${meta.name}:`
  return ok([head, ...posts.map(p => `${p.at.slice(5, 16).replace('T', ' ')} ${p.from}: ${p.text}`)].join('\n'))
}

export async function channelCreate($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  const name = channelName(String(i.channel ?? ''))
  if (!name || name === TEAM || name === COORDINATORS) return no(`Pick another name than #${name || '?'}.`)
  const team = new Set([me.roster.coordinator.name, ...me.roster.workers.map(w => w.name)])
  const asked = Array.isArray(i.members) ? i.members.map(String) : []
  const unknown = asked.filter(m => !team.has(m))
  if (unknown.length) return no(`Not on the team: ${unknown.join(', ')}. Use exact names from team_list.`)
  const meta = { name, description: String(i.description ?? ''), members: [...new Set([me.name, ...asked])], createdBy: me.name, archivedAt: null }
  if (!(await writeMeta($, me.roster.slug, meta, true))) return no(`#${name} already exists.`)
  for (const m of asked) await tell($, me, m, `You were added to #${name} by ${me.name}: ${meta.description}`)
  return ok(`Created #${name} with ${meta.members.length} member(s).`)
}

export async function channelAdd($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  const meta = await memberChannel($, me, i.channel)
  if (typeof meta === 'string') return no(meta)
  if (meta.name === TEAM || meta.name === COORDINATORS) return no(`Everyone who belongs in #${meta.name} is already in it.`)
  const member = String(i.member ?? '').toLowerCase()
  const names = [me.roster.coordinator.name, ...me.roster.workers.filter(w => w.status !== 'retired').map(w => w.name)]
  const matches = names.filter(n => n.toLowerCase() === member || n.toLowerCase().includes(member))
  const known = matches.find(n => n.toLowerCase() === member) ?? (matches.length === 1 ? matches[0] : undefined)
  if (!known) return no(matches.length ? `"${member}" matches ${matches.join(', ')}. Be more specific.` : `No teammate matches "${member}".`)
  if (meta.members.includes(known)) return ok(`${known} is already in #${meta.name}.`)
  await writeMeta($, me.roster.slug, { ...meta, members: [...meta.members, known] }, false)
  const { total } = await readPosts($, me.roster.slug, meta.name, 0)
  await tell($, me, known, `You were added to #${meta.name} by ${me.name}: ${meta.description}. ${total} earlier post(s); read with channel_read.`)
  return ok(`Added ${known} to #${meta.name}.`)
}

export async function channelLeave($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  const meta = await memberChannel($, me, i.channel)
  if (typeof meta === 'string') return no(meta)
  if (meta.name === TEAM || meta.name === COORDINATORS) return no(`#${meta.name} cannot be left.`)
  await writeMeta($, me.roster.slug, { ...meta, members: meta.members.filter(m => m !== me.name) }, false)
  return ok(`Left #${meta.name}.`)
}

export async function channelArchive($: EngineInterface, i: Input, me: Me): Promise<Answer> {
  const name = channelName(String(i.channel ?? ''))
  if (name === TEAM || name === COORDINATORS) return no(`#${name} cannot be archived.`)
  const meta = (await listChannels($, me.roster)).find(c => c.name === name)
  if (!meta) return no(`No channel #${name}.`)
  await writeMeta($, me.roster.slug, { ...meta, archivedAt: new Date(await $.clock.now()).toISOString() }, false)
  return ok(`Archived #${name}; its posts stay readable.`)
}
