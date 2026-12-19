// The team's PRs: their state from GitHub, and the stack they form.
import type { EngineInterface } from 'claude-code'

import type { PrInfo, Roster, RosterWorker } from '../types'

/** Every PR a worker owns, its first PR included. */
export function prsOf(w: RosterWorker): number[] {
  return [...new Set([...(w.prs ?? []), ...(w.pr ? [w.pr] : [])])].sort((a, b) => a - b)
}

export const prKey = (repo: string, n: number) => `${repo}#${n}`

/** The repository of a worker's PRs: its own, or the one most of its team names. */
export function repoOf(roster: Roster, w: RosterWorker): string | undefined {
  return w.repo ?? roster.workers.find(x => x.repo)?.repo
}

/** What the pane and the PR watch read of a PR. */
const PR_FIELDS = [
  'number state title baseRefName headRefName baseRefOid headRefOid mergeable author { login }',
  'commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 50) { nodes { ... on CheckRun { name conclusion } ... on StatusContext { context state } } } } } } }',
  'reviews(last: 10) { nodes { author { login } state submittedAt } }',
  'comments(last: 10) { nodes { author { login } createdAt } }',
  'reviewThreads(last: 30) { nodes { comments(last: 1) { nodes { author { login } createdAt } } } }',
].join(' ')

type Login = { login?: string } | null
type CheckNode = { name?: string; conclusion?: string | null; context?: string; state?: string }

/** A check run or status that failed. */
const FAILED = /^(FAILURE|ERROR|TIMED_OUT|CANCELLED|ACTION_REQUIRED|STARTUP_FAILURE)$/
type RawPr = {
  number: number
  state: PrInfo['state']
  title: string
  baseRefName: string
  headRefName: string
  baseRefOid?: string
  headRefOid?: string
  mergeable?: PrInfo['mergeable']
  author?: Login
  commits?: { nodes?: Array<{ commit?: { statusCheckRollup?: { state?: string; contexts?: { nodes?: Array<CheckNode | null> } } | null } }> }
  reviews?: { nodes?: Array<{ author?: Login; state?: string; submittedAt?: string }> }
  comments?: { nodes?: Array<{ author?: Login; createdAt?: string }> }
  reviewThreads?: { nodes?: Array<{ comments?: { nodes?: Array<{ author?: Login; createdAt?: string }> } }> }
}

export function toPrInfo(p: RawPr): PrInfo {
  const by = (a?: Login) => a?.login ?? 'someone'
  return {
    number: p.number,
    state: p.state,
    title: p.title,
    base: p.baseRefName,
    head: p.headRefName,
    baseOid: p.baseRefOid,
    headOid: p.headRefOid,
    author: p.author?.login,
    mergeable: p.mergeable,
    checks: p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state,
    failing: (p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []).flatMap(c =>
      c && FAILED.test(c.conclusion ?? c.state ?? '') ? [c.name ?? c.context ?? 'a check'] : [],
    ),
    reviews: (p.reviews?.nodes ?? []).map(r => ({ by: by(r.author), at: r.submittedAt ?? '', state: r.state })),
    comments: [
      ...(p.comments?.nodes ?? []).map(c => ({ by: by(c.author), at: c.createdAt ?? '' })),
      ...(p.reviewThreads?.nodes ?? []).flatMap(t => (t.comments?.nodes ?? []).map(c => ({ by: by(c.author), at: c.createdAt ?? '' }))),
    ],
  }
}

/** One GraphQL call per repository for each PR the rosters name: its state, branches, checks, reviews and comments. */
export async function fetchPrs($: EngineInterface, rosters: Roster[], skip: ReadonlySet<string> = new Set()): Promise<Record<string, PrInfo>> {
  const byRepo = new Map<string, Set<number>>()
  for (const r of rosters) {
    if (r.closedAt) continue
    for (const w of r.workers) {
      const repo = repoOf(r, w)
      if (!repo) continue
      for (const n of prsOf(w)) if (!skip.has(prKey(repo, n))) byRepo.set(repo, (byRepo.get(repo) ?? new Set()).add(n))
    }
  }
  const out: Record<string, PrInfo> = {}
  for (const [repo, numbers] of byRepo) {
    const [owner, name] = repo.split('/')
    if (!owner || !name) continue
    const fields = [...numbers].map(n => `p${n}: pullRequest(number: ${n}) { ${PR_FIELDS} }`).join(' ')
    const query = `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${fields} } }`
    const { exitCode, stdout } = await $.process.run(['gh', 'api', 'graphql', '-f', `query=${query}`], { timeoutMs: 30_000 })
    if (exitCode !== 0) continue
    try {
      const prs = (JSON.parse(stdout) as { data?: { repository?: Record<string, RawPr | null> } }).data?.repository ?? {}
      for (const p of Object.values(prs)) if (p) out[prKey(repo, p.number)] = toPrInfo(p)
    } catch {
      // gh answered something other than JSON: keep the last known states.
    }
  }
  return out
}

/** A PR title without its conventional-commit prefix: "refactor(BEX-1529): legal pages" → "legal pages". */
export function shortTitle(title: string): string {
  return title.replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '')
}

export type StackLine = { depth: number; text: string; pr?: PrInfo }

/**
 * The team's PRs as stacks, trunk first: each PR under the branch it is based on.
 * A chain stays at one depth; a branch point indents its children.
 */
export function stackLines(roster: Roster, prs: Record<string, PrInfo>): StackLine[] {
  const mine: PrInfo[] = []
  for (const w of roster.workers) {
    const repo = repoOf(roster, w)
    if (!repo) continue
    for (const n of prsOf(w)) {
      const p = prs[prKey(repo, n)]
      if (p && !mine.some(m => m.number === p.number)) mine.push(p)
    }
  }
  const heads = new Set(mine.filter(p => p.state === 'OPEN').map(p => p.head))
  const children = (base: string) => mine.filter(p => p.base === base && p.head !== base).sort((a, b) => a.number - b.number)
  const lines: StackLine[] = []
  const seen = new Set<number>()
  const walk = (base: string, depth: number) => {
    const kids = children(base).filter(k => !seen.has(k.number))
    for (const k of kids) {
      seen.add(k.number)
      lines.push({ depth, text: `#${k.number} ${shortTitle(k.title)}`, pr: k })
      // An open PR's own children continue the stack; a closed or merged one ends it.
      if (k.state === 'OPEN') walk(k.head, kids.length > 1 ? depth + 1 : depth)
    }
  }
  const trunks = [...new Set(mine.map(p => p.base).filter(b => !heads.has(b)))].sort()
  for (const trunk of trunks) {
    lines.push({ depth: 0, text: trunk })
    walk(trunk, 0)
  }
  return lines
}
