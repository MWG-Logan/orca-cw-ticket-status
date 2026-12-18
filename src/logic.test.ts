// Pure logic: ticket mapping, agent intervals, formatting, entry totals.
import { assert, test } from 'orca/testing'
import { applyStatus, closeOpen, emptyLog, prune, readLog, unionLength, workedMs } from './agentTime'
import { summarizeEntries, ticketUrl } from './cw'
import { formatHours, formatMinutes } from './format'
import { parseTicketInput, ticketForWorkspace } from './ticket'

const MIN = 60_000

test('maps a workspace to its ticket', () => {
  assert.equal(ticketForWorkspace('7654321 Printer queue cleanup', 'main'), 7654321)
  assert.equal(ticketForWorkspace('#7654321-printer', null), 7654321)
  assert.equal(ticketForWorkspace('printer-queue', 'ticket/7654321'), 7654321)
  assert.equal(ticketForWorkspace('printer-queue', 'feature/ticket-1234'), 1234)
  assert.equal(ticketForWorkspace('printer-queue', '7654321-printer'), 7654321)
  assert.equal(ticketForWorkspace('printer-queue', 'main'), null)
  assert.equal(ticketForWorkspace('2026 roadmap', 'main'), 2026, 'a leading number is taken as the ticket')
  assert.equal(ticketForWorkspace('7654321 x', 'main', 555), 555, 'an override wins')
})

test('parses a typed ticket number', () => {
  assert.equal(parseTicketInput(' #7654321 '), 7654321)
  assert.equal(parseTicketInput('abc'), null)
  assert.equal(parseTicketInput('0'), null)
})

test('counts overlapping agent work once', () => {
  assert.equal(unionLength([[0, 10], [5, 15], [20, 30]], 0, 100), 25)
  assert.equal(unionLength([[0, 10], [5, 15]], 8, 12), 4)
  assert.equal(unionLength([], 0, 10), 0)
})

test('tracks panes going working and back', () => {
  let log = emptyLog()
  log = applyStatus(log, { paneKey: 'a', workspaceId: 'w1', state: 'working', at: 0 })
  log = applyStatus(log, { paneKey: 'b', workspaceId: 'w1', state: 'working', at: 5 * MIN })
  log = applyStatus(log, { paneKey: 'a', workspaceId: 'w1', state: 'done', at: 10 * MIN })
  log = applyStatus(log, { paneKey: 'a', workspaceId: 'w1', state: 'waiting', at: 11 * MIN })
  // b still working at 20 min: union of [0,10] and [5,20] = 20 min.
  assert.equal(workedMs(log, 'w1', 0, 20 * MIN), 20 * MIN)
  // Since a last entry at 12 min: only b's open run counts.
  assert.equal(workedMs(log, 'w1', 12 * MIN, 20 * MIN), 8 * MIN)
  assert.equal(workedMs(log, 'w2', 0, 20 * MIN), 0)
  // A repeated working event does not restart the run.
  log = applyStatus(log, { paneKey: 'b', workspaceId: 'w1', state: 'working', at: 15 * MIN })
  assert.equal(log.open.b?.since, 5 * MIN)
})

test('closes open runs, all or by workspace, never before they started', () => {
  let log = emptyLog()
  log = applyStatus(log, { paneKey: 'a', workspaceId: 'w1', state: 'working', at: 10 })
  log = applyStatus(log, { paneKey: 'b', workspaceId: 'w2', state: 'working', at: 20 })
  const onlyW1 = closeOpen(log, 50, new Set(['w1']))
  assert.deepEqual(onlyW1.closed, { w1: [[10, 50]] })
  assert.deepEqual(Object.keys(onlyW1.open), ['b'])
  const all = closeOpen(log, 0)
  assert.deepEqual(all, { open: {}, closed: {} }, 'closing before a start adds nothing')
})

test('drops old intervals and reads bad storage safely', () => {
  let log = emptyLog()
  log = applyStatus(log, { paneKey: 'a', workspaceId: 'w1', state: 'working', at: 0 })
  log = applyStatus(log, { paneKey: 'a', workspaceId: 'w1', state: 'done', at: 10 })
  assert.deepEqual(prune(log, 100).closed, {})
  assert.deepEqual(readLog('nonsense'), emptyLog())
  assert.deepEqual(readLog({ open: { x: { workspaceId: 1 } }, closed: { w: [[5, 1], [1, 5]] } }), {
    open: {},
    closed: { w: [[1, 5]] }
  })
})

test('formats hours and minutes', () => {
  assert.equal(formatHours(0), '0h')
  assert.equal(formatHours(0.5), '30m')
  assert.equal(formatHours(1), '1h')
  assert.equal(formatHours(1.3), '1.25h')
  assert.equal(formatMinutes(0), '0 min')
  assert.equal(formatMinutes(12 * MIN), '12 min')
  assert.equal(formatMinutes(65 * MIN), '1h 5m')
})

test('totals this member\'s entries', () => {
  const day = Date.parse('2026-11-23T05:00:00Z')
  const summary = summarizeEntries(
    [
      { timeStart: day + 60 * MIN, timeEnd: day + 120 * MIN, actualHours: 1 },
      { timeStart: day - 24 * 60 * MIN, timeEnd: null, actualHours: 2 }
    ],
    day
  )
  assert.deepEqual(summary, { todayHours: 1, totalHours: 3, lastEntryEnd: day + 120 * MIN })
  assert.deepEqual(summarizeEntries([], day), { todayHours: 0, totalHours: 0, lastEntryEnd: null })
})

test('builds the ticket link', () => {
  assert.equal(
    ticketUrl({ webUrl: 'https://na.myconnectwise.net/', companyId: 'acme co' }, 42),
    'https://na.myconnectwise.net/v4_6_release/services/system_io/Service/fv_sr100_request.rails?service_recid=42&companyName=acme%20co'
  )
})
