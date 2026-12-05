// Team channels: where they live, who is in them, and how a post reaches every member.
import type { EngineInterface } from 'claude-code'

import type { Roster } from '../types'
import { coordinatorsDir, seen } from './store'
import { MAX_MESSAGE, fullId, type Me } from './team'

/** Every team has #team; every coordinator on the machine is in #coordinators. */
export const TEAM = 'team'
export const COORDINATORS = 'coordinators'

export type ChannelMeta = { name: string; description: string; members: string[]; createdBy: string; archivedAt?: string | null }
export type Post = { at: string; from: string; text: string }

/** A channel name: lowercase words joined by hyphens, without its #. */
export function channelName(raw: string): string {
  return raw.trim().replace(/^#/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

/** Where a channel's files live: a team's under its folder, #coordinators under _channels. */
export async function channelDir($: EngineInterface, slug: string | undefined, name: string): Promise<string> {
  const root = await coordinatorsDir($)
  return name === COORDINATORS ? `${root}/_channels/${COORDINATORS}` : `${root}/${slug}/channels/${name}`
}

/** The members of a team: its coordinator and the workers not retired or failed. */
export function teamMembers(roster: Roster): string[] {
  return [roster.coordinator.name, ...roster.workers.filter(w => w.status !== 'retired' && w.status !== 'failed').map(w => w.name)]
}

/** A member's session id within its team, by name. */
export function sessionOf(roster: Roster, name: string): string | undefined {
  if (roster.coordinator.name === name) return roster.coordinator.sessionId
  const w = roster.workers.find(x => x.name === name)
  return w ? (w.sessionId ?? fullId(w.id, seen.live)) : undefined
}

export async function readMeta($: EngineInterface, roster: Roster | undefined, name: string): Promise<ChannelMeta | undefined> {
  if (name === TEAM && roster) return { name, description: 'Everyone on the team', members: teamMembers(roster), createdBy: roster.coordinator.name }
  if (name === COORDINATORS) {
    const members = seen.rosters.filter(r => !r.closedAt).map(r => r.coordinator.name)
    return { name, description: 'Every coordinator on this machine: cross-team issues', members, createdBy: 'plugin' }
  }
  if (!roster) return undefined
  try {
    return JSON.parse(await $.fs.read(`${await channelDir($, roster.slug, name)}/meta.json`)) as ChannelMeta
  } catch {
    return undefined
  }
}

export async function writeMeta($: EngineInterface, slug: string, meta: ChannelMeta, create: boolean): Promise<boolean> {
  const path = `${await channelDir($, slug, meta.name)}/meta.json`
  if (create) return (await $.fs.write(path, JSON.stringify(meta, null, 2), { ifVersion: 0 })).isSet
  await $.fs.write(path, JSON.stringify(meta, null, 2))
  return true
}

/** A team's channels, #team first; archived ones last. */
export async function listChannels($: EngineInterface, roster: Roster): Promise<ChannelMeta[]> {
  const out: ChannelMeta[] = []
  const team = await readMeta($, roster, TEAM)
  if (team) out.push(team)
  const dir = `${await coordinatorsDir($)}/${roster.slug}/channels`
  if (await $.fs.exists(dir)) {
    for (const entry of await $.fs.list(dir)) {
      if (entry.kind !== 'dir' || entry.name === TEAM) continue
      const meta = await readMeta($, roster, entry.name)
      if (meta) out.push(meta)
    }
  }
  return out.sort((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)))
}

/** The channels a member reads: its team's it belongs to, and #coordinators for a coordinator. */
export async function myChannels($: EngineInterface, me: Me): Promise<ChannelMeta[]> {
  const mine = (await listChannels($, me.roster)).filter(c => !c.archivedAt && c.members.includes(me.name))
  if (me.role === 'coordinator') {
    const coord = await readMeta($, me.roster, COORDINATORS)
    if (coord) mine.push(coord)
  }
  return mine
}

/** Keeps a post as its own file, so the log needs no lock. */
export async function appendPost($: EngineInterface, slug: string | undefined, name: string, from: string, text: string): Promise<Post> {
  const at = new Date(await $.clock.now()).toISOString()
  const post = { at, from, text }
  const file = `${await channelDir($, slug, name)}/${at.replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 8)}.json`
  await $.fs.write(file, JSON.stringify(post), { ifVersion: 0 })
  return post
}

/** A channel's posts, oldest first; the last `limit` of them. */
export async function readPosts($: EngineInterface, slug: string | undefined, name: string, limit = 30): Promise<{ posts: Post[]; total: number }> {
  const dir = await channelDir($, slug, name)
  if (!(await $.fs.exists(dir))) return { posts: [], total: 0 }
  const files = (await $.fs.list(dir)).filter(f => f.kind === 'file' && f.name.endsWith('.json') && f.name !== 'meta.json').map(f => f.name).sort()
  const posts: Post[] = []
  for (const name of files.slice(-limit)) {
    try {
      posts.push(JSON.parse(await $.fs.read(`${dir}/${name}`)) as Post)
    } catch {
      // A post mid-write: skip it.
    }
  }
  return { posts, total: files.length }
}

/** Where each member of a channel can be reached, across teams for #coordinators. */
export function recipients(roster: Roster | undefined, meta: ChannelMeta): Array<{ name: string; sessionId: string }> {
  if (meta.name === COORDINATORS) {
    return seen.rosters.filter(r => !r.closedAt && r.coordinator.sessionId).map(r => ({ name: r.coordinator.name, sessionId: r.coordinator.sessionId as string }))
  }
  if (!roster) return []
  return meta.members.flatMap(name => {
    const sessionId = sessionOf(roster, name)
    return sessionId ? [{ name, sessionId }] : []
  })
}

/**
 * Logs a post and pushes it to every member's session but the sender's.
 * Answers who it reached and who it couldn't.
 */
export async function post($: EngineInterface, roster: Roster | undefined, meta: ChannelMeta, from: string, text: string, fromSession?: string): Promise<{ reached: string[]; missed: string[] }> {
  await appendPost($, roster?.slug, meta.name, from, text)
  const reached: string[] = []
  const missed: string[] = []
  for (const r of recipients(roster, meta)) {
    if (r.sessionId === fromSession) continue
    const sent = await $.session.send({ to: { sessionId: r.sessionId }, text: `[#${meta.name}] ${from}: ${text}` }).catch(() => ({ isDelivered: false as const, reason: 'error' }))
    ;(sent.isDelivered ? reached : missed).push(r.name)
  }
  return { reached, missed }
}

export function tooLong(text: string): string | undefined {
  return text.length > MAX_MESSAGE ? `That is ${text.length} characters. Shorten it to under ${MAX_MESSAGE}: one fact or one ask, and link the details.` : undefined
}
