import { expect, test } from 'claude-code/testing'

const COORDINATOR = 'c0ffee00-0000-4000-8000-000000000000'
const REFUNDS = '08e480c2-1111-4000-8000-000000000000'
const RECEIPTS = '6dea818e-2222-4000-8000-000000000000'
const INVOICES = '7ec42277-ab11-5f33-b832-a24fdbd1ab7c'
const OTHER = 'abcdef12-5555-4000-8000-000000000000'

const ROOT = '/home/me/.claude/coordinators'

const ROSTER = {
  version: 2,
  coordinator: { name: 'payments migration', sessionId: COORDINATOR },
  workers: [
    { name: 'ENG-1401 refunds', id: '08e480c2', sessionId: REFUNDS, status: 'running', branch: 'feat/refunds' },
    { name: 'ENG-1402 receipts', id: '6dea818e', sessionId: RECEIPTS, status: 'running' },
    { name: 'ENG-1403 invoices', id: '7ec42277', sessionId: INVOICES, status: 'running' },
  ],
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type On = Parameters<Extract<Parameters<typeof test>[1], (...args: any) => any>>[1]

/** Fakes the engine on an in-memory disk for a session `own`; returns what it sent and the disk. */
function engine(on: On, own: string, extra: Record<string, string> = {}) {
  const sent: Array<{ to: unknown; text: string }> = []
  const disk = new Map<string, string>([[`${ROOT}/payments-migration/roster.json`, JSON.stringify(ROSTER)], ...Object.entries(extra)])
  const versions = new Map<string, number>()
  let now = 0
  on('command.register', () => ({ value: { command: 'roster' } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__coordinator__${e.name}` } }))
  on('ui.invalidate', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: own } }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/me' : e.name === 'USER' ? 'labhansh' : undefined }))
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
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: 0, mtimeMs: 0, isLink: false, version: versions.get(e.path) ?? (disk.has(e.path) ? 1 : 0) } }))
  on('fs.write', (_, e) => {
    const version = versions.get(e.path) ?? (disk.has(e.path) ? 1 : 0)
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    disk.set(e.path, e.text)
    versions.set(e.path, version + 1)
    return { value: { isSet: true, version: version + 1 } }
  })
  const agents = [COORDINATOR, REFUNDS, RECEIPTS, INVOICES, OTHER].map(s => ({ id: s.slice(0, 8), sessionId: s, state: 'idle' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(agents), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('clock.now', () => ({ value: (now += 1000) }))
  on('clock.every', () => ({ value: undefined }))
  on('command.run', () => ({ text: '' }))
  on('session.send', (_, e) => {
    sent.push({ to: e.to, text: e.text })
    return { isDelivered: true }
  })
  return { sent, disk }
}

const start = ($: Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[0]) =>
  $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

test('a post to #team reaches every teammate but the sender, and is kept', async ($, on) => {
  const fake = engine(on, REFUNDS)
  await start($)

  const posted = await $.tool.call({ tool: 'mcp__coordinator__channel_post', channel: '#team', text: 'develop moved; rebase before pushing.' })
  expect(JSON.stringify(posted)).toContain('reached 3')
  expect(fake.sent.map(s => s.to).sort()).toEqual([COORDINATOR, RECEIPTS, INVOICES].sort())
  expect(fake.sent[0]?.text).toBe('[#team] ENG-1401 refunds: develop moved; rebase before pushing.')

  const read = await $.tool.call({ tool: 'mcp__coordinator__channel_read', channel: 'team' })
  expect(JSON.stringify(read)).toContain('ENG-1401 refunds: develop moved')
})

test('a side channel reaches only its members, who are told when added', async ($, on) => {
  const fake = engine(on, REFUNDS)
  await start($)

  await $.tool.call({ tool: 'mcp__coordinator__channel_create', channel: 'Stack', description: 'Refunds and receipts layers', members: ['ENG-1402 receipts'] })
  expect(fake.sent).toEqual([{ to: RECEIPTS, text: '[payments-migration] You were added to #stack by ENG-1401 refunds: Refunds and receipts layers' }])

  await $.tool.call({ tool: 'mcp__coordinator__channel_post', channel: 'stack', text: 'Pushed b914d06.' })
  expect(fake.sent.slice(1)).toEqual([{ to: RECEIPTS, text: '[#stack] ENG-1401 refunds: Pushed b914d06.' }])

  await $.tool.call({ tool: 'mcp__coordinator__channel_add', channel: 'stack', member: 'invoices' })
  expect(fake.sent.at(-1)).toEqual({
    to: INVOICES,
    text: '[payments-migration] You were added to #stack by ENG-1401 refunds: Refunds and receipts layers. 1 earlier post(s); read with channel_read.',
  })
})

test("workers can't use #coordinators or archive, and long posts are refused", async ($, on) => {
  engine(on, REFUNDS)
  await start($)

  expect(JSON.stringify(await $.tool.call({ tool: 'mcp__coordinator__channel_post', channel: 'coordinators', text: 'hi' }))).toContain('for coordinators')
  expect(JSON.stringify(await $.tool.call({ tool: 'mcp__coordinator__channel_archive', channel: 'team' }))).toContain('not yours')
  expect(JSON.stringify(await $.tool.call({ tool: 'mcp__coordinator__channel_post', channel: 'team', text: 'x'.repeat(600) }))).toContain('Shorten it')
})

test('the pane has a tab per channel, and the person posts from it', async ($, on) => {
  const fake = engine(on, COORDINATOR)
  await start($)
  const ui = await $.ui.mount({
    plugin: 'coordinator',
    component: 'Pane',
    requestId: 'coordinator-roster',
    surface: 'terminal',
    props: { title: 'Roster', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
  })

  expect(await ui.find({ type: 'Button', key: 'tab-team' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'tab-dms' })).toBeDefined()
  await ui.press({ key: 'tab-team' })
  await ui.input({ key: 'post', text: 'Hold merges until 3pm.', kind: 'submit' })

  expect(fake.sent.map(s => s.to).sort()).toEqual([REFUNDS, RECEIPTS, INVOICES].sort())
  expect(fake.sent[0]?.text).toBe('[#team] labhansh: Hold merges until 3pm.')
  // The post shows under its sender's name; the person's name takes no team color.
  expect(await ui.find({ type: 'Text', text: 'Hold merges until 3pm.' })).toBeDefined()
  const sender = await ui.find({ type: 'Text', text: 'labhansh' })
  expect(sender).toBeDefined()
  expect(JSON.stringify(sender)).not.toContain('"color"')
  await ui.unmount()
})

test('the DMs tab lists conversations without reports, and opens one as a chat', async ($, on) => {
  const dm = (at: string, from: string, to: string, text: string, kind?: string) => [
    `${ROOT}/payments-migration/dms/${at}.json`,
    JSON.stringify({ at: `2026-12-05T${at}:00.000Z`, from, to, text, ...(kind ? { kind } : {}) }),
  ]
  engine(on, COORDINATOR, Object.fromEntries([
    dm('10:00', 'payments migration', 'ENG-1401 refunds', 'Rebase on develop, please.'),
    dm('10:05', 'ENG-1401 refunds', 'payments migration', 'Done; pushed b914d06.'),
    dm('10:06', 'ENG-1401 refunds', 'payments migration', 'working: green, waiting on review', 'report'),
    // A report logged before reports carried a kind.
    dm('10:07', 'ENG-1402 receipts', 'payments migration', 'blocked: needs a decision on refunds API'),
    dm('10:08', 'ENG-1402 receipts', 'ENG-1401 refunds', 'Is the refunds API final?'),
  ]))
  await start($)
  const ui = await $.ui.mount({
    plugin: 'coordinator',
    component: 'Pane',
    requestId: 'coordinator-roster',
    surface: 'terminal',
    props: { title: 'Roster', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
  })
  await ui.press({ key: 'tab-dms' })

  const rows = (await ui.findAll({ type: 'Button' })).map(b => b.text).filter(t => t.includes('↔'))
  expect(rows).toHaveLength(2)
  expect(rows[0]).toContain('ENG-1401 refunds ↔ ENG-1402 receipts')
  expect(rows[1]).toContain('ENG-1401 refunds ↔ coordinator  2 · ')

  await ui.press({ key: `dm-ENG-1401 refunds\u0000coordinator` })
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  expect(texts).toContain('Rebase on develop, please.')
  expect(texts).toContain('Done; pushed b914d06.')
  expect(texts.some(t => t.includes('working: green'))).toBe(false)
  // Each sender's name heads its messages, in its color: the coordinator purple.
  expect(JSON.stringify(await ui.find({ type: 'Text', text: 'coordinator' }))).toContain('magenta')
  expect(JSON.stringify(await ui.find({ type: 'Text', text: 'ENG-1401 refunds' }))).toMatch(/"color":"[^"]+"/)
  await ui.unmount()
})

test('#coordinators reaches every coordinator on the machine', async ($, on) => {
  const fake = engine(on, COORDINATOR, { [`${ROOT}/billing/roster.json`]: JSON.stringify({ coordinator: { name: 'billing', sessionId: OTHER }, workers: [] }) })
  await start($)

  const posted = await $.tool.call({ tool: 'mcp__coordinator__channel_post', channel: 'coordinators', text: 'Both teams edit codegen.ts; I go first.' })
  expect(JSON.stringify(posted)).toContain('reached 1')
  expect(fake.sent).toEqual([{ to: OTHER, text: '[#coordinators] payments migration: Both teams edit codegen.ts; I go first.' }])
})
