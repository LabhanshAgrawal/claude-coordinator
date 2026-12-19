import { expect, test } from 'claude-code/testing'
import { SESSION_COLORS, WORKER_COLORS, memberColor, pickTeamColor, teamColor } from '../hooks/colors'
import type { RosterWorker } from '../types'

const PANE = {
  plugin: 'coordinator',
  component: 'Pane',
  requestId: 'coordinator-roster',
  props: {
    title: 'Roster',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const COORDINATOR = 'c0ffee00-0000-4000-8000-000000000000'
const REFUNDS = '08e480c2-1111-4000-8000-000000000000'
const RECEIPTS = '6dea818e-2222-4000-8000-000000000000'
/** A worker whose session ended: not live, but its transcript is on disk. */
const LEDGER = 'b0b0b0b0-4444-4000-8000-000000000000'

const ROSTER = {
  version: 1,
  coordinator: { name: 'payments migration', sessionId: COORDINATOR, goal: 'Move checkout onto the new payments service' },
  workers: [
    { name: 'ENG-1401 refunds', id: '08e480c2', status: 'running', pr: 412, branch: 'feat/refunds', note: 'needs re-approval' },
    { name: 'ENG-1402 receipts', id: '6dea818e', status: 'running', pr: 413, branch: 'feat/receipts' },
    { name: 'ENG-1403 invoices', id: '7ec42277', status: 'running' },
    { name: 'ENG-1399 webhooks', id: 'aaaaaaaa', status: 'retired' },
  ],
}

/** The color the team's sessions wear: its roster names none (before 0.9), so its name's hash. */
const TEAM_COLOR = teamColor(ROSTER)

const AGENTS = [
  { id: 'c0ffee00', sessionId: COORDINATOR, name: 'payments migration', state: 'working' },
  { id: '08e480c2', sessionId: REFUNDS, name: 'ENG-1401 refunds', state: 'working' },
  { id: '6dea818e', sessionId: RECEIPTS, name: 'ENG-1402 receipts', state: 'blocked' },
  // Interactive sessions report `status`.
  { sessionId: '7ec42277-ab11-5f33-b832-a24fdbd1ab7c', name: 'web-session', status: 'busy' },
  // A stale entry: a killed background session still listed, with no process.
  { id: 'b0b0b0b0', sessionId: LEDGER, name: 'ENG-1405 ledger', kind: 'background', pid: null, state: 'working' },
]

/** The exit code of the plugin's wait-until-stopped script: 1 when the session never leaves the list. */
let WAIT_EXIT = 0
/** Set when `claude respawn` should fail, as for a session the CLI dropped. */
let RESPAWN_FAILS = false

/** Sessions `claude agents --json --all` adds: a team worker's old stopped one, and another effort's. */
const OLD = [
  { id: 'deadbeef', sessionId: 'deadbeef-6666-4000-8000-000000000000', name: 'ENG-1401 refunds', kind: 'background', pid: null, state: 'stopped' },
  { id: 'feedface', sessionId: 'feedface-7777-4000-8000-000000000000', name: 'someone else', kind: 'background', pid: null, state: 'stopped' },
]

/** What GitHub answers for the team's PRs: refunds' first PR merged, receipts stacked on refunds. */
const GH = {
  p410: { number: 410, state: 'MERGED', title: 'feat(ENG-1401): refunds groundwork', baseRefName: 'main', headRefName: 'feat/refunds-groundwork' },
  p412: { number: 412, state: 'OPEN', title: 'feat(ENG-1401): refunds', baseRefName: 'main', headRefName: 'feat/refunds' },
  p413: { number: 413, state: 'OPEN', title: 'feat(ENG-1402): receipts', baseRefName: 'feat/refunds', headRefName: 'feat/receipts' },
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type On = Parameters<Extract<Parameters<typeof test>[1], (...args: any) => any>>[1]

/** Fakes the engine for a session `own`, with one team on disk; returns what the plugin wrote and sent. */
function engine(on: On, own: string) {
  const sent: Array<{ to: unknown; text: string }> = []
  const ran: Array<{ command: string; args: string }> = []
  // An in-memory disk: path → text, and a version per path.
  const ROSTER_PATH = '/home/me/.claude/coordinators/payments-migration/roster.json'
  const disk = new Map<string, string>([
    [ROSTER_PATH, JSON.stringify(ROSTER)],
    [`/home/me/.claude/projects/-home-me-code/${LEDGER}.jsonl`, '{}'],
  ])
  const versions = new Map<string, number>([[ROSTER_PATH, 1]])
  let now = 0
  on('command.register', () => ({ value: { command: 'roster' } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__coordinator__${e.name}` } }))
  on('ui.invalidate', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: own } }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('fs.exists', (_, e) => ({ value: [...disk.keys()].some(p => p === e.path || p.startsWith(`${e.path}/`)) }))
  on('fs.list', (_, e) => {
    const children = new Map<string, 'dir' | 'file'>()
    for (const p of disk.keys()) {
      if (!p.startsWith(`${e.path}/`)) continue
      const [head, ...rest] = p.slice(e.path.length + 1).split('/')
      if (head) children.set(head, rest.length ? 'dir' : 'file')
    }
    return { value: [...children].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: 0, isLink: false })) }
  })
  on('fs.read', (_, e) => {
    const text = disk.get(e.path)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: disk.get(e.path)?.length ?? 0, mtimeMs: 0, isLink: false, version: versions.get(e.path) ?? 0 } }))
  on('fs.write', (_, e) => {
    const version = versions.get(e.path) ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    disk.set(e.path, e.text)
    versions.set(e.path, version + 1)
    return { value: { isSet: true, version: version + 1 } }
  })
  const argvs: string[][] = []
  const stopped = new Set<string>()
  const removedIds = new Set<string>()
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    argvs.push(argv)
    if (argv[1] === 'stop' && argv[2]) stopped.add(argv[2])
    const listed = AGENTS.filter(a => !stopped.has(a.id ?? a.sessionId.slice(0, 8)))
    // Like the CLI: resuming a session that was stopped continues it under a new id.
    const resumed = argv[2] === '--resume' && stopped.has(argv[3]?.slice(0, 8) ?? '') ? 'c0c0c0c0' : argv[3]?.slice(0, 8)
    // --all also lists sessions that stopped: the team's old ones, and a stranger's.
    const all = [...listed, ...OLD.filter(o => !removedIds.has(o.id))]
    if (argv[1] === 'rm' && argv[2]) removedIds.add(argv[2])
    // Like the CLI: only a session it lists can be respawned.
    if (argv[1] === 'respawn') {
      const known = !RESPAWN_FAILS && all.some(a => (a.id ?? a.sessionId.slice(0, 8)) === argv[2])
      return { value: { exitCode: known ? 0 : 1, stdout: known ? `restarted ${argv[2]}` : '', stderr: known ? '' : `no session ${argv[2]}`, isStdoutTruncated: false, isStderrTruncated: false } }
    }
    const stdout =
      argv[1] === '--bg'
        ? `backgrounded · ${resumed ?? '00000000'}`
        : argv[0] === 'sh' || argv[1] === 'rm'
          ? ''
          : argv[0] === 'gh'
            ? JSON.stringify({ data: { repository: GH } })
            : JSON.stringify(argv.includes('--all') ? all : listed)
    const exitCode = argv[0] === 'sh' ? WAIT_EXIT : 0
    return { value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('clock.now', () => ({ value: (now += 1000) }))
  on('clock.every', () => ({ value: undefined }))
  on('command.run', (_, e) => {
    ran.push({ command: e.command, args: e.args })
    return { text: '' }
  })
  on('session.send', (_, e) => {
    sent.push({ to: e.to, text: e.text })
    return { isDelivered: true }
  })
  return { sent, ran, argvs, disk, roster: () => JSON.parse(disk.get(ROSTER_PATH) ?? '{}') as Omit<typeof ROSTER, 'workers'> & { coordinator: { sessionId: string }; workers: RosterWorker[] } }
}

test("a coordinator's pane shows each worker's live state, aligned", async ($, on) => {
  const fake = engine(on, COORDINATOR)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await ui.find({ type: 'Text', text: /^payments migration$/ }))?.text).toBe('payments migration')
  const refunds = (await ui.find({ type: 'Text', text: /ENG-1401 refunds/ }))?.text ?? ''
  const invoices = (await ui.find({ type: 'Text', text: /ENG-1403 invoices/ }))?.text ?? ''
  expect(refunds).toContain('working')
  expect(refunds).toContain('ENG-1401 refunds  08e480c2 #412')
  expect(refunds.indexOf('08e480c2')).toBe(invoices.indexOf('7ec42277'))
  expect((await ui.find({ type: 'Text', text: /ENG-1402 receipts/ }))?.text).toContain('blocked')
  expect(invoices).toContain('busy')
  // A retired worker leaves the Roster tab for the Done tab.
  expect(await ui.find({ type: 'Text', text: /ENG-1399 webhooks/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /workers ·/ }))?.text).toBe('3 workers · 2 working · 1 need you · 0 gone · 1 finished')
  // It is on this team, so it tints itself once, in the team's color.
  expect(fake.ran).toEqual([{ command: 'color', args: TEAM_COLOR }])
  await ui.unmount()
})

test('team_report refuses a note that is too long or names a PR, and records every PR', async ($, on) => {
  const fake = engine(on, REFUNDS)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(JSON.stringify(await $.tool.call({ tool: 'mcp__coordinator__team_report', status: 'working', note: 'x'.repeat(61) }))).toContain('fit in 60')
  expect(JSON.stringify(await $.tool.call({ tool: 'mcp__coordinator__team_report', status: 'working', note: '#412 green' }))).toContain('Leave PR numbers out')

  await $.tool.call({ tool: 'mcp__coordinator__team_report', status: 'working', note: 'green, waiting on re-approval', prs: [415] })
  const refunds = fake.roster().workers.find(w => w.name === 'ENG-1401 refunds') as { prs?: number[]; note?: string }
  expect(refunds.prs).toEqual([412, 415])
  expect(refunds.note).toBe('green, waiting on re-approval')
  // team_list shows every PR, the reported ones as well as the roster's first.
  expect(JSON.stringify(await $.tool.call({ tool: 'mcp__coordinator__team_list' }))).toContain('feat/refunds · #412 #415 · green, waiting on re-approval')
})

test('the pane lists each worker’s PRs by state, and the stack in order', async ($, on) => {
  const saved = ROSTER.workers[0]
  ROSTER.workers[0] = { ...saved, prs: [410, 412], repo: 'acme/web' } as unknown as (typeof ROSTER.workers)[number]
  engine(on, COORDINATOR)
  ROSTER.workers[0] = saved as (typeof ROSTER.workers)[number]
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  const row = (await ui.find({ type: 'Text', text: /ENG-1401 refunds/ }))?.text ?? ''
  // The Roster tab shows work in flight: open PRs only, in the row and the stack.
  expect(row).toContain('08e480c2 #412')
  expect(row).not.toContain('#410')
  const stack = (await ui.findAll({ type: 'Text', text: /↳ #|^main$/ })).map(t => t.text.trim())
  expect(stack).toEqual(['main', '↳ #412 refunds', '↳ #413 receipts'])

  // Merged PRs and retired workers are in the Done tab.
  await ui.press({ key: 'tab-~done' })
  expect((await ui.find({ type: 'Text', text: /^ #410$|#410/ }))?.text).toContain('#410 refunds groundwork (merged)')
  expect((await ui.find({ type: 'Text', text: /ENG-1399 webhooks/ }))?.text).toContain('retired')
  await ui.unmount()
})

test('a session takes the PRs another fetched within the minute, and never refetches a merged PR', async ($, on) => {
  const saved = ROSTER.workers[0]
  ROSTER.workers[0] = { ...saved, prs: [410, 412], repo: 'acme/web' } as unknown as (typeof ROSTER.workers)[number]
  const fake = engine(on, COORDINATOR)
  ROSTER.workers[0] = saved as (typeof ROSTER.workers)[number]
  const file = '/home/me/.claude/coordinators/prs.json'
  const graphql = () => fake.argvs.filter(a => a[0] === 'gh' && a[2] === 'graphql')
  const info = (n: number, state: string) => ({ number: n, state, title: `pr ${n}`, baseRefName: 'main', headRefName: `b${n}` })

  // Another session fetched a moment ago: this one reads its file, with no GitHub call.
  fake.disk.set(file, JSON.stringify({ fetchedAt: 1, prs: { 'acme/web#410': info(410, 'MERGED'), 'acme/web#412': info(412, 'OPEN') } }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(graphql()).toHaveLength(0)
  expect((await ui.find({ type: 'Text', text: /ENG-1401 refunds/ }))?.text).toContain('08e480c2 #412')
  await ui.unmount()
})

test('the session whose claim lands fetches for all, leaving out merged PRs', async ($, on) => {
  const saved = ROSTER.workers[0]
  ROSTER.workers[0] = { ...saved, prs: [410, 412], repo: 'acme/web' } as unknown as (typeof ROSTER.workers)[number]
  const fake = engine(on, COORDINATOR)
  ROSTER.workers[0] = saved as (typeof ROSTER.workers)[number]
  const file = '/home/me/.claude/coordinators/prs.json'
  const info = (n: number, state: string) => ({ number: n, state, title: `pr ${n}`, baseRefName: 'main', headRefName: `b${n}` })

  // The file is over a minute old and holds #410 as merged.
  fake.disk.set(file, JSON.stringify({ fetchedAt: -120_000, prs: { 'acme/web#410': info(410, 'MERGED') } }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const graphql = fake.argvs.filter(a => a[0] === 'gh' && a[2] === 'graphql')
  expect(graphql).toHaveLength(1)
  const query = graphql[0]?.find(a => a.startsWith('query=')) ?? ''
  expect(query).toContain('p412:')
  expect(query).not.toContain('p410:')
  // What it fetched is shared for the others.
  const shared = JSON.parse(fake.disk.get(file) ?? '{}') as { fetchedAt: number; prs: Record<string, { state: string }> }
  expect(shared.fetchedAt).toBeGreaterThan(0)
  expect(shared.prs['acme/web#412']?.state).toBe('OPEN')
  expect(shared.prs['acme/web#410']?.state).toBe('MERGED')
})

test('a worker messages its coordinator by role, and long messages are refused', async ($, on) => {
  const fake = engine(on, REFUNDS)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const sent = await $.tool.call({ tool: 'mcp__coordinator__team_message', to: 'coordinator', text: 'PR #412 is green.' })
  expect(sent.deny).toBeUndefined()
  // A registered tool's result must be plain text: the engine rejects an object in a live session.
  expect(typeof sent.result).toBe('string')
  expect(fake.sent).toEqual([{ to: COORDINATOR, text: '[payments-migration] ENG-1401 refunds: PR #412 is green.' }])

  const long = await $.tool.call({ tool: 'mcp__coordinator__team_message', to: 'receipts', text: 'x'.repeat(600) })
  expect(JSON.stringify(long)).toContain('Shorten it')
  expect(fake.sent).toHaveLength(1)
})

test('a worker is refused coordinator tools, other branches and session commands', async ($, on) => {
  engine(on, REFUNDS)
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false } }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(JSON.stringify(await $.tool.call({ tool: 'mcp__coordinator__team_start', name: 'x', brief: 'y', cwd: '/' }))).toContain('not yours')
  expect((await $.tool.call({ tool: 'Bash', command: 'git push origin feat/receipts' })).deny).toContain('Push only your own branch')
  expect((await $.tool.call({ tool: 'Bash', command: 'git fetch && claude stop 6dea818e' })).deny).toContain("coordinator's")
  expect((await $.tool.call({ tool: 'Bash', command: 'gh stack push' })).deny).toContain('gh pr update-branch')
  // A worker restacks its own layer: a rebase, then a push with a lease.
  expect((await $.tool.call({ tool: 'Bash', command: 'git rebase --onto abc123 def456 && git push --force-with-lease origin feat/refunds' })).deny).toBeUndefined()
  for (const force of ['git push --force origin feat/refunds', 'git push -f origin feat/refunds', 'git push origin +feat/refunds']) {
    expect((await $.tool.call({ tool: 'Bash', command: force })).deny).toContain('--force-with-lease')
  }
})

test('every member is told to message only when needed, and to answer a done task with "Done."', async ($, on) => {
  engine(on, REFUNDS)
  const contexts: Array<readonly string[] | undefined> = []
  on('prompt.submit', (_, e) => {
    contexts.push(e.context)
    return { text: e.text }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.prompt.submit({ text: 'Go on.', wait: true, origin: { kind: 'composer' } } as Parameters<typeof $.prompt.submit>[0])
  const line = contexts[0]?.join('\n') ?? ''
  expect(line).toContain('Send a message only when someone needs it')
  expect(line).toContain('reply "Done." and nothing more')
  expect(line).toContain('keep no PR watch, /loop or Monitor of your own')
})

test("a new worker's first prompt ties its session to its roster entry", async ($, on) => {
  const NEW = '5e55a0e5-3333-4000-8000-000000000000'
  ROSTER.workers.push({ name: 'ENG-1404 tax', id: '', status: 'planned' } as (typeof ROSTER.workers)[number])
  const fake = engine(on, NEW)
  ROSTER.workers.pop()
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.prompt.submit({ text: 'coordinator: payments-migration\nmember: ENG-1404 tax\n\nImplement ENG-1404.', wait: true, origin: { kind: 'composer' } } as Parameters<typeof $.prompt.submit>[0])
  const tax = fake.roster().workers.find(w => w.name === 'ENG-1404 tax') as { id: string; sessionId?: string; status: string }
  expect(tax.sessionId).toBe(NEW)
  expect(tax.id).toBe('5e55a0e5')
  expect(tax.status).toBe('running')
})

test('the role line rides on the next prompt when the system prompt did not carry it', async ($, on) => {
  engine(on, REFUNDS)
  const contexts: Array<readonly string[] | undefined> = []
  on('prompt.submit', (_, e) => {
    contexts.push(e.context)
    return { text: e.text }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const submit = (text: string) => $.prompt.submit({ text, wait: true, origin: { kind: 'composer' } } as Parameters<typeof $.prompt.submit>[0])
  await submit('Carry on.')
  await submit('And again.')
  expect(contexts[0]?.join('\n')).toContain('You are ENG-1401 refunds, a worker on the team')
  expect(contexts[1]?.join('\n') ?? '').not.toContain('a worker on the team')
})

test('team_restart resumes a worker from its transcript when it cannot be respawned', async ($, on) => {
  ROSTER.workers.push({ name: 'ENG-1405 ledger', id: 'b0b0b0b0', status: 'running', cwd: '/code' } as (typeof ROSTER.workers)[number])
  const fake = engine(on, COORDINATOR)
  ROSTER.workers.pop()
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  // `claude agents` may keep listing the killed session as live, so the wait never sees it go.
  WAIT_EXIT = 1
  RESPAWN_FAILS = true
  const restarted = await $.tool.call({ tool: 'mcp__coordinator__team_restart', member: 'ledger', prompt: 'Pick up #415.' })
  WAIT_EXIT = 0
  RESPAWN_FAILS = false
  // It resumes anyway, from the transcript's full id; the CLI continues it under a new id, and the old entry goes.
  const resume = fake.argvs.find(a => a[1] === '--bg')
  expect(resume?.slice(0, 6)).toEqual(['claude', '--bg', '--resume', LEDGER, '-n', 'ENG-1405 ledger'])
  expect(JSON.stringify(restarted)).toContain('Restarted ENG-1405 ledger as c0c0c0c0; removed its old session b0b0b0b0')
  expect(fake.roster().workers.find(w => w.name === 'ENG-1405 ledger')?.id).toBe('c0c0c0c0')
})

test('team_restart respawns a listed worker under the same id, then sends it the prompt', async ($, on) => {
  const fake = engine(on, COORDINATOR)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const restarted = await $.tool.call({ tool: 'mcp__coordinator__team_restart', member: 'refunds', prompt: 'Pick up #412.' })
  expect(JSON.stringify(restarted)).toContain('Restarted ENG-1401 refunds as 08e480c2.')
  const order = fake.argvs.map(a => a.slice(0, 2).join(' ')).filter(c => ['claude stop', 'claude respawn', 'sh -c', 'claude --bg', 'claude rm'].includes(c))
  // No stop, resume or rm: nothing is left behind.
  expect(order).toEqual(['claude respawn', 'sh -c'])
  expect(fake.sent.at(-1)?.text).toContain('Pick up #412.')
  expect(fake.roster().workers.find(w => w.name === 'ENG-1401 refunds')?.id).toBe('08e480c2')
})

test("team_cleanup removes the team's stopped sessions the roster no longer names, and nothing else", async ($, on) => {
  const fake = engine(on, COORDINATOR)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const cleaned = await $.tool.call({ tool: 'mcp__coordinator__team_cleanup' })
  expect(JSON.stringify(cleaned)).toContain('removed deadbeef (ENG-1401 refunds)')
  expect(fake.argvs.filter(a => a[1] === 'rm').map(a => a[2])).toEqual(['deadbeef'])
})

test("a new team's name starts every member's: the coordinator's, and each worker's", async ($, on) => {
  const own = 'abcabcab-9999-4000-8000-000000000000'
  const fake = engine(on, own)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const created = await $.tool.call({ tool: 'mcp__coordinator__team_create', name: 'checkout revamp', goal: 'New checkout' })
  expect(JSON.stringify(created)).toContain('as checkout revamp: coordinator')
  const roster = JSON.parse(fake.disk.get('/home/me/.claude/coordinators/checkout-revamp/roster.json') ?? '{}')
  expect(roster.team).toBe('checkout revamp')
  expect(roster.coordinator.name).toBe('checkout revamp: coordinator')
  // The session takes its roster name as the turn ends, so the agent view groups the team by it.
  await $.turn.complete({ answer: 'Created.', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  expect(fake.ran.some(r => r.command === 'rename' && r.args === 'checkout revamp: coordinator')).toBe(true)

  await $.tool.call({ tool: 'mcp__coordinator__team_start', name: 'cart', brief: 'Build the cart.', cwd: '/code', model: 'sonnet' })
  const nameOf = (a?: string[]) => a?.[a.indexOf('-n') + 1]
  expect(nameOf(fake.argvs.find(a => a[1] === '--bg'))).toBe('checkout revamp: cart')
  // A name given whole keeps its one prefix.
  await $.tool.call({ tool: 'mcp__coordinator__team_start', name: 'checkout revamp: payment', brief: 'Pay.', cwd: '/code', model: 'sonnet' })
  expect(nameOf(fake.argvs.filter(a => a[1] === '--bg').at(-1))).toBe('checkout revamp: payment')
})

test('team_promote hands the coordinator role to a worker', async ($, on) => {
  const fake = engine(on, COORDINATOR)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const promoted = await $.tool.call({ tool: 'mcp__coordinator__team_promote', member: 'refunds' })
  expect(promoted.deny).toBeUndefined()
  const roster = fake.roster()
  expect(roster.coordinator.sessionId).toBe(REFUNDS)
  expect(roster.coordinator.name).toBe('ENG-1401 refunds')
  expect(roster.workers.map(w => w.name)).not.toContain('ENG-1401 refunds')
  expect(roster.workers.map(w => w.name)).not.toContain('payments migration')
  expect(fake.sent[0]?.to).toBe(REFUNDS)
  expect(fake.sent[0]?.text).toContain('You are now the coordinator')
})

test('a coordinator that hands over closes the pane it opened and drops its tint', async ($, on) => {
  const fake = engine(on, COORDINATOR)
  const closed: string[] = []
  on('ui.close', (_, e) => {
    closed.push(e.id)
    return { value: undefined }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.tool.call({ tool: 'mcp__coordinator__team_promote', member: 'refunds' })
  // The next poll sees the role gone; /roster's refresh runs the same poll, but marks the pane as asked for.
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(closed).toEqual(['coordinator-roster'])
  // It also takes back the team color it gave itself.
  expect(fake.ran).toEqual([
    { command: 'color', args: TEAM_COLOR },
    { command: 'color', args: 'default' },
  ])
})

test('a new team takes the color the open teams wear least, and keeps it', async ($, on) => {
  const fake = engine(on, 'abcabcab-9999-4000-8000-000000000000')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__coordinator__team_create', name: 'checkout revamp', goal: 'New checkout' })
  const roster = JSON.parse(fake.disk.get('/home/me/.claude/coordinators/checkout-revamp/roster.json') ?? '{}')
  // payments migration is open and wears TEAM_COLOR, so the new team takes another.
  expect(SESSION_COLORS).toContain(roster.color)
  expect(roster.color).not.toBe(TEAM_COLOR)
  expect(pickTeamColor([], 'checkout revamp')).toBe(pickTeamColor([], 'checkout revamp'))
})

test('members get colors: the coordinator purple, workers spread over the rest and kept', async () => {
  const workers = Array.from({ length: 13 }, (_, i) => ({ name: `team: unit ${i}`, id: `${i}`.padStart(8, '0'), status: 'running' }))
  const roster = { slug: 'team', team: 'team', coordinator: { name: 'team: coordinator' }, workers }
  expect(memberColor(roster, 'team: coordinator')).toBe('purple')
  const colors = workers.map(w => memberColor(roster, w.name))
  // Every color is used before any is used a third time; none is purple.
  for (const c of WORKER_COLORS) expect(colors.filter(x => x === c).length).toBeGreaterThanOrEqual(1)
  for (const c of WORKER_COLORS) expect(colors.filter(x => x === c).length).toBeLessThanOrEqual(2)
  expect(colors).not.toContain('purple')
  // A worker appended later leaves the others' colors as they were.
  const more = { ...roster, workers: [...workers, { name: 'team: unit 13', id: '00000013', status: 'running' }] }
  expect(workers.map(w => memberColor(more, w.name))).toEqual(colors)
})

test("a worker's session wears its team's color, as the coordinator's does", async ($, on) => {
  const worker = engine(on, REFUNDS)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(worker.ran.filter(r => r.command === 'color')).toEqual([{ command: 'color', args: TEAM_COLOR }])
})

test("the Roster pane draws each worker's name in its color", async ($, on) => {
  engine(on, COORDINATOR)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const row = await ui.find({ type: 'Text', text: /^ENG-1401 refunds/ })
  expect(JSON.stringify(row)).toMatch(/"color":"[^"]+"/)
  await ui.unmount()
})

test('team_start runs each worker on a model and effort: chosen for a pr, by type otherwise', async ($, on) => {
  const fake = engine(on, COORDINATOR)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const flags = (a?: string[]) => [a?.[a.indexOf('--model') + 1], a?.[a.indexOf('--effort') + 1]]

  // A pr worker waits for the coordinator's choice.
  const unchosen = await $.tool.call({ tool: 'mcp__coordinator__team_start', name: 'swap', brief: 'Swap.', cwd: '/code', type: 'pr' })
  expect(JSON.stringify(unchosen)).toContain('Choose its model')
  expect(fake.argvs.some(a => a[1] === '--bg')).toBe(false)

  await $.tool.call({ tool: 'mcp__coordinator__team_start', name: 'swap', brief: 'Swap.', cwd: '/code', type: 'pr', model: 'sonnet' })
  expect(flags(fake.argvs.filter(a => a[1] === '--bg').at(-1))).toEqual(['sonnet', 'medium'])
  await $.tool.call({ tool: 'mcp__coordinator__team_start', name: 'why', brief: 'Find out.', cwd: '/code', type: 'investigation' })
  expect(flags(fake.argvs.filter(a => a[1] === '--bg').at(-1))).toEqual(['opus', 'high'])
  await $.tool.call({ tool: 'mcp__coordinator__team_start', name: 'layer', brief: 'Stack.', cwd: '/code', type: 'stack' })
  expect(flags(fake.argvs.filter(a => a[1] === '--bg').at(-1))).toEqual(['opus', 'medium'])
  const swap = fake.roster().workers.find(w => w.name.endsWith('swap'))
  expect([swap?.model, swap?.effort]).toEqual(['sonnet', 'medium'])
})

test("a follow-up takes up a retired worker's PRs from its handoff, on sonnet", async ($, on) => {
  ROSTER.workers.push({ name: 'ENG-1404 payouts', id: 'cccccccc', status: 'retired', cwd: '/code', type: 'pr', branch: 'feat/payouts', prs: [414], handoff: 'Moved payouts to the ledger API. Risk: rounding on JPY.' } as unknown as (typeof ROSTER.workers)[number])
  const fake = engine(on, COORDINATOR)
  ROSTER.workers.pop()
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.tool.call({ tool: 'mcp__coordinator__team_start', name: 'ENG-1404 payouts', brief: 'CodeRabbit asked for a JPY test.', takeOver: 'ENG-1404 payouts' })
  const start = fake.argvs.filter(a => a[1] === '--bg').at(-1) ?? []
  expect([start[start.indexOf('--model') + 1], start[start.indexOf('--effort') + 1]]).toEqual(['sonnet', 'medium'])
  expect(start.at(-1)).toContain('Risk: rounding on JPY.')
  expect(start.at(-1)).toContain('CodeRabbit asked for a JPY test.')
  const workers = fake.roster().workers.filter(w => w.name.endsWith('ENG-1404 payouts'))
  expect(workers.map(w => w.prs)).toEqual([[], [414]])
  expect(workers[0]?.status).toBe('retired')
  expect(workers[0]?.takenOverBy).toBe('payments migration: ENG-1404 payouts')
  expect(workers[1]?.branch).toBe('feat/payouts')
  // Its PRs went once.
  const again = await $.tool.call({ tool: 'mcp__coordinator__team_start', name: 'payouts again', brief: 'x', takeOver: 'ENG-1404 payouts' })
  expect(JSON.stringify(again)).toContain('went to payments migration: ENG-1404 payouts already')
})

test('a worker reports review only with a handoff, which the roster keeps', async ($, on) => {
  const fake = engine(on, REFUNDS)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const bare = await $.tool.call({ tool: 'mcp__coordinator__team_report', status: 'review', note: 'green, waiting on review' })
  expect(JSON.stringify(bare)).toContain('Give a handoff')
  await $.tool.call({ tool: 'mcp__coordinator__team_report', status: 'review', note: 'green, waiting on review', handoff: 'Refunds go through the new service; the old path stays behind a flag.' })
  const w = fake.roster().workers.find(x => x.name === 'ENG-1401 refunds')
  expect(w?.status).toBe('review')
  expect(w?.handoff).toContain('behind a flag')
})
