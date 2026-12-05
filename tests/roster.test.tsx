import { expect, test } from 'claude-code/testing'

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

const ROSTER = {
  version: 1,
  coordinator: { name: 'payments migration', sessionId: 'own-session', goal: 'Move checkout onto the new payments service' },
  workers: [
    { name: 'ENG-1401 refunds', id: '08e480c2', status: 'running', pr: 412, note: 'needs re-approval' },
    { name: 'ENG-1402 receipts', id: '6dea818e', status: 'running', pr: 413 },
    { name: 'ENG-1403 invoices', id: '7ec42277', status: 'running' },
    { name: 'ENG-1399 webhooks', id: 'aaaaaaaa', status: 'retired' },
  ],
}

const AGENTS = [
  { id: '08e480c2', name: 'ENG-1401 refunds', state: 'working' },
  { id: '6dea818e', name: 'ENG-1402 receipts', state: 'blocked' },
  // Interactive sessions carry no id, a full sessionId, and `status`.
  { sessionId: '7ec42277-ab11-5f33-b832-a24fdbd1ab7c', name: 'web-session', status: 'busy' },
]

test("a coordinator's pane shows each worker's live state", async ($, on) => {
  on('command.register', () => ({ value: { command: 'roster' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: 'own-session' } }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('fs.exists', () => ({ value: true }))
  on('fs.list', () => ({ value: [{ name: 'payments-migration', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] }))
  on('fs.read', () => ({ value: JSON.stringify(ROSTER) }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(AGENTS), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('clock.now', () => ({ value: 0 }))
  on('clock.every', () => ({ value: undefined }))
  const ran: Array<{ command: string; args: string }> = []
  on('command.run', (_, e) => {
    ran.push({ command: e.command, args: e.args })
    return { text: '' }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await ui.find({ type: 'Text', text: /^payments migration$/ }))?.text).toBe('payments migration')
  expect((await ui.find({ type: 'Text', text: /ENG-1401 refunds/ }))?.text).toContain('working')
  // Columns line up: names pad to the longest, so every id starts at the same column.
  const refunds = (await ui.find({ type: 'Text', text: /ENG-1401 refunds/ }))?.text ?? ''
  const invoices = (await ui.find({ type: 'Text', text: /ENG-1403 invoices/ }))?.text ?? ''
  expect(refunds).toContain('ENG-1401 refunds  08e480c2 #412')
  expect(refunds.indexOf('08e480c2')).toBe(invoices.indexOf('7ec42277'))
  expect((await ui.find({ type: 'Text', text: /ENG-1402 receipts/ }))?.text).toContain('blocked')
  expect((await ui.find({ type: 'Text', text: /ENG-1403 invoices/ }))?.text).toContain('busy')
  expect((await ui.find({ type: 'Text', text: /ENG-1399 webhooks/ }))?.text).toContain('retired')
  expect((await ui.find({ type: 'Text', text: /workers ·/ }))?.text).toBe('4 workers · 2 working · 1 need you · 0 gone')
  // The session owns this roster, so it tints itself once.
  expect(ran).toEqual([{ command: 'color', args: 'purple' }])
  await ui.unmount()
})
