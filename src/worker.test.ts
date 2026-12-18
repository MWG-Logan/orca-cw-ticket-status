// Runs src/worker.ts's activate(orca) over a mock host, with ConnectWise faked at the fetch seam.
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { http } from './cw'
import { opener } from './opener'
import * as main from './worker'

const NOW = Date.parse('2026-11-23T20:00:00Z')
const MIN = 60_000
const realFetch = http.fetch
const realOpen = opener.open

type Seen = { url: string; headers: Record<string, string> }

function fakeConnectWise(options: { status?: number; membersStatus?: number } = {}): Seen[] {
  const seen: Seen[] = []
  http.fetch = async (url, init) => {
    seen.push({ url, headers: init.headers as Record<string, string> })
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (options.status) return json({ message: 'nope' }, options.status)
    const path = new URL(url).pathname
    if (options.membersStatus && path.endsWith('/system/members')) return json({ message: 'denied' }, options.membersStatus)
    if (path.endsWith('/service/tickets/7654321')) {
      return json({ id: 7654321, summary: 'Printer queue cleanup', status: { name: 'Developing' }, company: { name: 'Acme Co' } })
    }
    if (path.endsWith('/time/entries')) {
      return json([{ timeStart: '2026-11-23T18:00:00Z', timeEnd: '2026-11-23T19:00:00Z', actualHours: 1 }])
    }
    if (path.endsWith('/system/members')) return json([{ identifier: 'JDoe', firstName: 'Jamie', lastName: 'Doe' }])
    return json({ message: 'not found' }, 404)
  }
  return seen
}

function host(
  extra: {
    secrets?: Record<string, string>
    settings?: Record<string, string | number>
    storage?: Record<string, unknown>
    context?: { workspaceId: string; branch: string; displayName: string; terminals: [] }
  } = {}
) {
  return mockHost({
    storage: (extra.storage ?? {}) as never,
    settings: {
      apiBaseUrl: 'https://api-na.myconnectwise.net/v4_6_release/apis/3.0',
      webUrl: 'https://na.myconnectwise.net',
      companyId: 'acme',
      memberIdentifier: 'JDoe',
      clientId: 'client-guid',
      refreshSeconds: 120,
      ...extra.settings
    },
    secrets: extra.secrets ?? { 'cw.publicKey': 'pub', 'cw.privateKey': 'priv' },
    results: {
      'workspace.readContext': extra.context ?? {
        workspaceId: 'w1',
        branch: 'ticket/7654321',
        displayName: 'Printer queue',
        terminals: []
      },
      'secrets.protection': { status: 'os-keyring' },
      'agent.launch': { terminalId: 't1' }
    }
  })
}

test('a run left open while Orca was closed ends at the last heartbeat', async () => {
  main.clock.now = () => NOW
  fakeConnectWise()
  // Working since 15:00, Orca last alive at 16:00, last time entry ended 19:00, now 20:00.
  const h = host({
    storage: {
      agentLog: { open: { p1: { workspaceId: 'w1', since: NOW - 5 * 60 * MIN } }, closed: {} },
      heartbeat: NOW - 4 * 60 * MIN
    }
  })
  const worker = await mountWorker(main, { host: h })
  await worker.command('cwTicket.refresh')
  assert.match(lastStatus(h).tooltip ?? '', /Agent work since last entry: 0 min/)
  assert.deepEqual(h.data().storage.agentLog, {
    open: {},
    closed: { w1: [[NOW - 5 * 60 * MIN, NOW - 4 * 60 * MIN]] }
  })
  await worker.deactivate()
})

test('a run survives a quick worker restart', async () => {
  main.clock.now = () => NOW
  fakeConnectWise()
  const h = host({
    storage: {
      agentLog: { open: { p1: { workspaceId: 'w1', since: NOW - 10 * MIN } }, closed: {} },
      heartbeat: NOW - MIN
    }
  })
  const worker = await mountWorker(main, { host: h })
  await worker.command('cwTicket.refresh')
  assert.match(lastStatus(h).tooltip ?? '', /Agent work since last entry: 10 min/)
  await worker.deactivate()
})

test('asks for setup even where the workspace has no ticket, and says so once', async () => {
  fakeConnectWise()
  const h = host({ secrets: {}, context: { workspaceId: 'w2', branch: 'main', displayName: 'scratch', terminals: [] } })
  const worker = await mountWorker(main, { host: h })
  await worker.command('cwTicket.refresh')
  assert.equal(lastStatus(h).text, 'ConnectWise: set up')
  assert.equal(h.callsOf('notifications.show').length, 1)
  await worker.command('cwTicket.open')
  assert.equal(h.callsOf('notifications.show').length, 2, 'clicking the item explains where setup is')
  await worker.deactivate()

  const again = await mountWorker(main, { host: h })
  await again.command('cwTicket.refresh')
  assert.equal(h.callsOf('notifications.show').length, 2, 'the start-up nudge is once only')
  await again.deactivate()
})

test('a workspace name that only looks like a ticket hides the item', async () => {
  fakeConnectWise()
  const h = host({ context: { workspaceId: 'w3', branch: 'main', displayName: '2026 roadmap', terminals: [] } })
  const worker = await mountWorker(main, { host: h })
  await worker.command('cwTicket.refresh')
  assert.equal(lastStatus(h).visible, false)
  await worker.deactivate()
})

test('setup works for a role that cannot read members', async () => {
  fakeConnectWise({ membersStatus: 403 })
  const h = host({ secrets: {} })
  const worker = await mountWorker(main, { host: h })
  const answer = await worker.request('setup.save', { companyId: 'acme', clientId: 'client-guid', memberIdentifier: 'JDoe', publicKey: 'p', privateKey: 'q' })
  assert.equal(answer.ok, true)
  assert.match(answer.message, /check that JDoe is your exact ConnectWise username/)
  await worker.deactivate()
})

function lastStatus(h: ReturnType<typeof host>) {
  const calls = h.callsOf('statusBar.update')
  return calls[calls.length - 1] as { text?: string; tooltip?: string; tone?: string; visible?: boolean }
}

afterEach(() => {
  http.fetch = realFetch
  opener.open = realOpen
  main.clock.now = () => Date.now()
})

test('shows the ticket, your time and agent work since your last entry', async () => {
  main.clock.now = () => NOW
  const seen = fakeConnectWise()
  const h = host()
  const worker = await mountWorker(main, { host: h })
  // An agent worked 19:30–19:50 (after the 19:00 entry ended), and one is working since 19:55.
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p1', state: 'working', receivedAt: NOW - 30 * MIN })
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p1', state: 'done', receivedAt: NOW - 10 * MIN })
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p2', state: 'working', receivedAt: NOW - 5 * MIN })
  await worker.command('cwTicket.refresh')
  const status = lastStatus(h)
  assert.equal(status.visible, true)
  assert.equal(status.text, '#7654321 · Developing · 1h')
  assert.match(status.tooltip ?? '', /Printer queue cleanup · Acme Co/)
  assert.match(status.tooltip ?? '', /You: 1h today, 1h total/)
  assert.match(status.tooltip ?? '', /Agent work since last entry: 25 min/)
  const auth = seen[0]?.headers
  assert.equal(auth?.clientId, 'client-guid')
  assert.equal(auth?.Authorization, `Basic ${btoa('acme+pub:priv')}`)
  const entries = seen.find((s) => s.url.includes('/time/entries'))
  assert.match(decodeURIComponent(entries?.url ?? ''), /member\/identifier="JDoe"/)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('asks for setup when keys are missing', async () => {
  fakeConnectWise()
  const h = host({ secrets: {} })
  const worker = await mountWorker(main, { host: h })
  await worker.command('cwTicket.refresh')
  const status = lastStatus(h)
  assert.equal(status.text, '#7654321 · ConnectWise: set up')
  assert.equal(status.tone, 'warning')
  const state = await worker.request('setup.get')
  assert.equal(state.configured, false)
  assert.deepEqual(state.missing, ['API keys'])
  await worker.deactivate()
})

test('shows a ConnectWise error on the item', async () => {
  fakeConnectWise({ status: 401 })
  const h = host()
  const worker = await mountWorker(main, { host: h })
  await worker.command('cwTicket.refresh')
  const status = lastStatus(h)
  assert.equal(status.text, '#7654321 · CW error')
  assert.equal(status.tone, 'danger')
  assert.match(status.tooltip ?? '', /401/)
  await worker.deactivate()
})

test('setup tests the keys before keeping them', async () => {
  fakeConnectWise({ status: 401 })
  const h = host({ secrets: {} })
  const worker = await mountWorker(main, { host: h })
  const bad = await worker.request('setup.save', { companyId: 'acme', clientId: 'client-guid', memberIdentifier: 'JDoe', publicKey: 'p', privateKey: 'q' })
  assert.equal(bad.ok, false)
  assert.match(bad.message, /401.*company ID, the client ID and both keys/)
  assert.deepEqual(h.data().secrets, {})

  fakeConnectWise()
  const good = await worker.request('setup.save', { companyId: 'acme', clientId: 'client-guid', memberIdentifier: 'JDoe', publicKey: 'p', privateKey: 'q' })
  assert.deepEqual(good, { ok: true, message: 'Connected as Jamie Doe.' })
  assert.deepEqual(h.data().secrets, { 'cw.publicKey': 'p', 'cw.privateKey': 'q' })
  await worker.deactivate()
})

test('opens the ticket in the browser and pins a ticket per workspace', async () => {
  fakeConnectWise()
  const opened: string[] = []
  opener.open = (url) => void opened.push(url)
  const h = host()
  const worker = await mountWorker(main, { host: h })
  await worker.command('cwTicket.open')
  assert.deepEqual(opened, [
    'https://na.myconnectwise.net/v4_6_release/services/system_io/Service/fv_sr100_request.rails?service_recid=7654321&companyName=acme'
  ])
  await worker.request('ticket.setOverride', { ticketId: 1234 })
  const state = await worker.request('setup.get')
  assert.equal(state.workspace?.ticketId, 1234)
  assert.equal(state.workspace?.source, 'override')
  await worker.deactivate()
})

test('hides the item when the workspace has no ticket', async () => {
  fakeConnectWise()
  const h = host()
  const worker = await mountWorker(main, { host: h })
  await worker.emit('workspace.changed', { context: { workspaceId: 'w2', branch: 'main', displayName: 'scratch', terminals: [] } })
  assert.equal(lastStatus(h).visible, false)
  await worker.deactivate()
})

test('Log time starts the agent in the workspace with the ticket filled in', async () => {
  fakeConnectWise()
  const h = host()
  const worker = await mountWorker(main, { host: h })
  const answer = await worker.request('ticket.logTime')
  assert.equal(answer.ok, true)
  assert.deepEqual(h.callsOf('agent.launch'), [{ workspaceId: 'w1', agent: 'claude', prompt: '/timesheet ticket 7654321' }])

  await worker.deactivate()
})

test("Log time uses someone else's agent and prompt from settings", async () => {
  fakeConnectWise()
  const h = host({ settings: { logTimeAgent: 'codex', logTimePrompt: 'Log my time on ConnectWise ticket {ticket} using $timesheet' } })
  const worker = await mountWorker(main, { host: h })
  assert.match(String(await worker.command('cwTicket.logTime')), /Started codex/)
  assert.deepEqual(h.callsOf('agent.launch'), [
    { workspaceId: 'w1', agent: 'codex', prompt: 'Log my time on ConnectWise ticket 7654321 using $timesheet' }
  ])
  await worker.deactivate()
})

test('Log time does nothing in a workspace with no ticket', async () => {
  fakeConnectWise()
  const h = host({ context: { workspaceId: 'w2', branch: 'main', displayName: 'scratch', terminals: [] } })
  const worker = await mountWorker(main, { host: h })
  const answer = await worker.request('ticket.logTime')
  assert.equal(answer.ok, false)
  assert.equal(h.callsOf('agent.launch').length, 0)
  await worker.deactivate()
})
