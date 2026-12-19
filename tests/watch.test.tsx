import { expect, test } from 'claude-code/testing'

import type { PrInfo, Roster } from '../types'
import { coordinatorNotice, prEvents, syncPlan, workerNotices } from '../hooks/watch'

const pr = (over: Partial<PrInfo> = {}): PrInfo => ({
  number: 412,
  state: 'OPEN',
  title: 'feat(ENG-1401): refunds',
  base: 'main',
  head: 'feat/refunds',
  baseOid: 'b1',
  headOid: 'h1',
  author: 'labhansh',
  mergeable: 'MERGEABLE',
  checks: 'SUCCESS',
  reviews: [],
  comments: [{ by: 'coderabbitai', at: '2026-12-07T08:00:00Z' }],
  ...over,
})

test('the PR watch words each change for the worker, and says nothing on the first fetch', async () => {
  expect(prEvents(undefined, pr())).toEqual([])
  expect(prEvents(pr(), pr())).toEqual([])
  const next = pr({
    checks: 'FAILURE',
    mergeable: 'CONFLICTING',
    reviews: [{ by: 'kishorenuma', at: '2026-12-07T09:00:00Z', state: 'CHANGES_REQUESTED' }],
    comments: [
      { by: 'coderabbitai', at: '2026-12-07T08:00:00Z' },
      { by: 'Luifr', at: '2026-12-07T09:01:00Z' },
      // The worker's own reply, under the PR author's account, and a deploy bot: neither is news.
      { by: 'labhansh', at: '2026-12-07T09:02:00Z' },
      { by: 'vercel', at: '2026-12-07T09:03:00Z' },
    ],
  })
  expect(prEvents(pr(), next)).toEqual(['changes requested by kishorenuma', '1 new comment from Luifr', 'checks failed', 'conflicts with main'])
  expect(prEvents(pr(), pr({ state: 'MERGED' }))).toEqual(['merged'])
})

test('a base that moved under an unmoved head asks for a rebase; one GitHub rebased does not', async () => {
  expect(prEvents(pr({ base: 'feat/a' }), pr({ base: 'feat/a', baseOid: 'b2' }))[0]).toContain('its base feat/a moved')
  expect(prEvents(pr({ base: 'feat/a' }), pr({ base: 'feat/a', baseOid: 'b2' }))[0]).toContain('gh pr update-branch')
  // The layer below merged: GitHub retargets the PR and rebases its head, so nothing is asked.
  expect(prEvents(pr({ base: 'feat/a' }), pr({ base: 'main', baseOid: 'm9', headOid: 'h2' }))).toEqual([])
})

test("each worker gets one message for its PRs' changes", async () => {
  const roster = {
    slug: 'payments',
    coordinator: { name: 'payments: coordinator' },
    workers: [
      { name: 'payments: refunds', id: '08e480c2', sessionId: 's1', status: 'running', prs: [412], repo: 'acme/web' },
      { name: 'payments: receipts', id: '6dea818e', sessionId: 's2', status: 'running', prs: [413], repo: 'acme/web' },
    ],
  } as Roster
  const prev = { 'acme/web#412': pr(), 'acme/web#413': pr({ number: 413 }) }
  const next = { 'acme/web#412': pr({ state: 'MERGED' }), 'acme/web#413': pr({ number: 413 }) }
  const notices = workerNotices(roster, prev, next)
  expect(notices).toHaveLength(1)
  expect(notices[0]?.worker.name).toBe('payments: refunds')
  expect(notices[0]?.text).toBe('[pr watch] #412: merged.')
  // The coordinator hears of merges and closes, in one line, and of nothing else.
  expect(coordinatorNotice(roster, prev, next)).toBe('[pr watch] #412 merged (payments: refunds).')
  expect(coordinatorNotice(roster, prev, { ...next, 'acme/web#412': pr({ checks: 'FAILURE' }) })).toBeUndefined()
})

test("a retired worker's PR news goes to the coordinator, to start a follow-up", async () => {
  const roster = {
    slug: 'payments',
    coordinator: { name: 'payments: coordinator' },
    workers: [{ name: 'payments: refunds', id: '08e480c2', status: 'retired', prs: [412], repo: 'acme/web', handoff: 'x' }],
  } as Roster
  const prev = { 'acme/web#412': pr() }
  const next = { 'acme/web#412': pr({ checks: 'FAILURE', failing: ['lint'] }) }
  expect(workerNotices(roster, prev, next)).toHaveLength(0)
  expect(coordinatorNotice(roster, prev, next)).toBe('[pr watch] #412 (payments: refunds, retired): checks failed (lint): start a follow-up with team_start takeOver "payments: refunds".')
  expect(coordinatorNotice(roster, prev, prev)).toBeUndefined()
})

test('failing checks are named', async () => {
  expect(prEvents(pr({ checks: 'PENDING' }), pr({ checks: 'FAILURE', failing: ['lint', 'test', 'lint'] }))).toEqual(['checks failed (lint, test)'])
  expect(prEvents(pr({ checks: 'PENDING' }), pr({ checks: 'FAILURE' }))).toEqual(['checks failed'])
})

test('a checkout follows its rebased branch: reset with nothing of its own, replay its commits, never touch uncommitted work', async () => {
  expect(syncPlan({ moved: false, clean: true, onBranch: true, ownCommits: 0 })).toBe('none')
  expect(syncPlan({ moved: true, clean: true, onBranch: true, ownCommits: 0 })).toBe('reset')
  expect(syncPlan({ moved: true, clean: true, onBranch: true, ownCommits: 2 })).toBe('replay')
  expect(syncPlan({ moved: true, clean: false, onBranch: true, ownCommits: 0 })).toBe('dirty')
  expect(syncPlan({ moved: true, clean: true, onBranch: false, ownCommits: 0 })).toBe('detached')
})
