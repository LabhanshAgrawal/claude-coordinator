// The coordinator's PR watch, and each worker's branch sync: what changed on a PR goes to
// its worker in one message, and a branch GitHub rebased is brought into step locally.
import type { EngineInterface } from 'claude-code'

import type { PrActivity, PrInfo, Roster, RosterWorker } from '../types'
import { prKey, prsOf, repoOf } from './prs'
import type { Me } from './team'

/** Accounts whose comments ask nothing of a worker: deploy previews and release notes. */
const QUIET = /^(vercel|changeset-bot|github-actions|netlify|codecov)(\[bot\])?$/

const newer = (now: PrActivity[] = [], before: PrActivity[] = []) => {
  const last = before.reduce((m, a) => (a.at > m ? a.at : m), '')
  return now.filter(a => a.at > last)
}

/**
 * What changed on one PR between two fetches, worded for its worker; none on the
 * first fetch. Its author's own comments are left out: they are the worker's replies.
 */
export function prEvents(prev: PrInfo | undefined, next: PrInfo): string[] {
  if (!prev) return []
  if (prev.state !== next.state) return next.state === 'OPEN' ? ['reopened'] : [next.state === 'MERGED' ? 'merged' : 'closed']
  if (next.state !== 'OPEN') return []
  const events: string[] = []
  const others = (a: PrActivity) => a.by !== next.author && !QUIET.test(a.by)
  for (const r of newer(next.reviews, prev.reviews).filter(others)) {
    if (r.state === 'APPROVED') events.push(`approved by ${r.by}`)
    else if (r.state === 'CHANGES_REQUESTED') events.push(`changes requested by ${r.by}`)
  }
  const comments = newer(next.comments, prev.comments).filter(others)
  const reviewed = newer(next.reviews, prev.reviews).filter(others).filter(r => r.state === 'COMMENTED')
  const said = [...comments, ...reviewed]
  if (said.length) events.push(`${said.length} new comment${said.length > 1 ? 's' : ''} from ${[...new Set(said.map(c => c.by))].join(', ')}`)
  if (next.checks !== prev.checks && (next.checks === 'FAILURE' || next.checks === 'ERROR')) events.push(next.failing?.length ? `checks failed (${[...new Set(next.failing)].join(', ')})` : 'checks failed')
  if (next.checks === 'SUCCESS' && (prev.checks === 'FAILURE' || prev.checks === 'ERROR')) events.push('checks green again')
  if (next.mergeable === 'CONFLICTING' && prev.mergeable !== 'CONFLICTING') events.push(`conflicts with ${next.base}`)
  // A base that moved while the head stayed: a lower layer changed, and nothing rebased this one.
  if (prev.baseOid && next.baseOid !== prev.baseOid && next.headOid === prev.headOid && prev.base === next.base) {
    events.push(`its base ${next.base} moved: bring it in with gh pr update-branch ${next.number}, not a local merge or rebase and push, which dismisses the PR's reviews`)
  }
  return events
}

/** One message per worker whose PRs changed, keyed by the worker's session. */
export function workerNotices(roster: Roster, prev: Record<string, PrInfo>, next: Record<string, PrInfo>): Array<{ worker: RosterWorker; text: string }> {
  const out: Array<{ worker: RosterWorker; text: string }> = []
  for (const w of roster.workers) {
    if (w.status === 'retired' || w.status === 'failed') continue
    const repo = repoOf(roster, w)
    if (!repo) continue
    const lines = prsOf(w).flatMap(n => {
      const key = prKey(repo, n)
      const p = next[key]
      if (!p) return []
      const events = prEvents(prev[key], p)
      return events.length ? [`#${n}: ${events.join('; ')}.`] : []
    })
    if (lines.length) out.push({ worker: w, text: `[pr watch] ${lines.join(' ')}` })
  }
  return out
}

/** Sends each worker what changed on its PRs. Runs in the coordinator's session, after a PR fetch. */
/**
 * What the coordinator hears, in one line: the team's PRs that merged, closed or reopened
 * since the last fetch, and any change on a retired worker's open PR.
 */
export function coordinatorNotice(roster: Roster, prev: Record<string, PrInfo>, next: Record<string, PrInfo>): string | undefined {
  const lines: string[] = []
  for (const w of roster.workers) {
    const repo = repoOf(roster, w)
    if (!repo) continue
    for (const n of prsOf(w)) {
      const before = prev[prKey(repo, n)]
      const now = next[prKey(repo, n)]
      if (!before || !now) continue
      if (before.state !== now.state) {
        lines.push(`#${n} ${now.state === 'OPEN' ? 'reopened' : now.state.toLowerCase()} (${w.name})`)
        continue
      }
      // No session takes a retired worker's news: the coordinator starts a follow-up for it.
      if (w.status !== 'retired') continue
      const events = prEvents(before, now)
      if (events.length) lines.push(`#${n} (${w.name}, retired): ${events.join('; ')}: start a follow-up with team_start takeOver "${w.name}"`)
    }
  }
  return lines.length ? `[pr watch] ${lines.join('; ')}.` : undefined
}

export async function notifyWorkers($: EngineInterface, roster: Roster, prev: Record<string, PrInfo>, next: Record<string, PrInfo>): Promise<void> {
  // The coordinator's own session runs this: merges and closes come to it as a prompt.
  const mine = coordinatorNotice(roster, prev, next)
  if (mine) await $.prompt.submit({ text: mine }).catch(() => undefined)
  for (const { worker, text } of workerNotices(roster, prev, next)) {
    if (!worker.sessionId) continue
    await $.session.send({ to: { sessionId: worker.sessionId }, text }).catch(() => undefined)
  }
}

export type SyncPlan = 'none' | 'reset' | 'replay' | 'dirty' | 'detached'

/**
 * What to do with a worker's checkout once origin's branch moved: `reset` when it holds
 * nothing origin lacked before the move, `replay` its own commits onto the new head when
 * it does, and nothing while files are uncommitted or another branch is checked out.
 */
export function syncPlan(s: { moved: boolean; clean: boolean; onBranch: boolean; ownCommits: number }): SyncPlan {
  if (!s.moved) return 'none'
  if (!s.onBranch) return 'detached'
  if (!s.clean) return 'dirty'
  return s.ownCommits > 0 ? 'replay' : 'reset'
}

/** Heads this session already brought its checkout to, so a move is handled once. */
const synced = new Set<string>()

async function git($: EngineInterface, cwd: string, args: string[]) {
  const { exitCode, stdout, stderr } = await $.process.run(['git', '-C', cwd, ...args], { timeoutMs: 60_000 })
  return { ok: exitCode === 0, out: stdout.trim(), err: stderr.trim() }
}

/** The worktree that has `branch` checked out, from the repository at `cwd`. */
async function worktreeOf($: EngineInterface, cwd: string, branch: string): Promise<string | undefined> {
  const { ok, out } = await git($, cwd, ['worktree', 'list', '--porcelain'])
  if (!ok) return undefined
  for (const block of out.split('\n\n')) {
    const path = /^worktree (.+)$/m.exec(block)?.[1]
    if (path && block.includes(`\nbranch refs/heads/${branch}`)) return path
  }
  return undefined
}

/**
 * Brings a worker's checkout into step with its PR's branch on origin, after GitHub
 * rebased it (a stack layer below merged) or anyone else pushed it. Runs in the worker's
 * own session. It tells the worker only what it can't do itself.
 */
export async function syncBranch($: EngineInterface, me: Me, prs: Record<string, PrInfo>): Promise<void> {
  if (me.role !== 'worker' || !me.worker.branch) return
  const w = me.worker
  const branch = w.branch as string
  const repo = repoOf(me.roster, w)
  const pr = repo ? prsOf(w).map(n => prs[prKey(repo, n)]).find(p => p?.state === 'OPEN' && p.head === branch) : undefined
  if (!pr?.headOid || synced.has(pr.headOid)) return
  const tree = w.cwd ? await worktreeOf($, w.cwd, branch) : undefined
  if (!tree) return
  const before = (await git($, tree, ['rev-parse', `origin/${branch}`])).out
  if (before === pr.headOid) return void synced.add(pr.headOid)
  if (!(await git($, tree, ['fetch', 'origin', branch])).ok) return
  const local = (await git($, tree, ['rev-parse', 'HEAD'])).out
  const head = (await git($, tree, ['rev-parse', `origin/${branch}`])).out
  const onBranch = (await git($, tree, ['symbolic-ref', '--short', 'HEAD'])).out === branch
  const clean = (await git($, tree, ['status', '--porcelain'])).out === ''
  const ownCommits = Number((await git($, tree, ['rev-list', '--count', `${before}..${local}`])).out) || 0
  const plan = syncPlan({ moved: local !== head, clean, onBranch, ownCommits })
  synced.add(pr.headOid)
  const tell = (text: string) => void $.prompt.submit({ text: `[branch sync] ${text}` }).catch(() => undefined)
  if (plan === 'reset') {
    await git($, tree, ['reset', '--hard', `origin/${branch}`])
  } else if (plan === 'replay') {
    if ((await git($, tree, ['rebase', '--onto', `origin/${branch}`, before])).ok) {
      const pushed = await git($, tree, ['push', 'origin', branch])
      if (!pushed.ok) tell(`origin/${branch} moved; your ${ownCommits} commit(s) are replayed onto it, but the push failed: ${pushed.err.split('\n')[0]}`)
    } else {
      await git($, tree, ['rebase', '--abort'])
      tell(`origin/${branch} moved (GitHub rebased it). Your ${ownCommits} unpushed commit(s) conflict with it: rebase them with git rebase --onto origin/${branch} ${before.slice(0, 9)}, then push.`)
    }
  } else if (plan === 'dirty') {
    tell(`origin/${branch} moved (GitHub rebased it) while your checkout has uncommitted changes. Commit them, then git rebase --onto origin/${branch} ${before.slice(0, 9)}.`)
  }
}
