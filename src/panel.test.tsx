// The setup panel over a stand-in worker.
import { assert, mockHost, mount, test } from 'orca/testing'
import type { SetupState } from 'orca'
import * as panel from './panel'

const unconfigured: SetupState = {
  configured: false,
  missing: ['client ID', 'API keys'],
  companyId: 'acme',
  clientId: '',
  memberIdentifier: 'JDoe',
  hasKeys: false,
  keyProtection: 'os-keyring',
  workspace: { name: 'Printer queue', ticketId: 7654321, source: 'workspace', url: 'https://na.myconnectwise.net/x' },
  lastError: null
}

test('first run asks for keys, then shows connected', async () => {
  let saved: unknown = null
  const host = mockHost({
    requests: {
      'setup.get': () => unconfigured,
      'setup.save': (input) => {
        saved = input
        return { ok: true, message: 'Connected as Jamie Doe.' }
      }
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /open My Account, then the API Keys tab/ }))
  await view.type({ label: 'Client ID' }, 'client-guid')
  await view.type({ label: 'Public key' }, 'pub')
  await view.type({ label: 'Private key' }, 'priv')
  await view.press({ text: 'Test and save' })
  assert.deepEqual(saved, { companyId: 'acme', clientId: 'client-guid', memberIdentifier: 'JDoe', publicKey: 'pub', privateKey: 'priv' })
  assert.ok(view.find({ text: 'Connected as Jamie Doe.' }))

  await view.post('setup.changed', { ...unconfigured, clientId: 'client-guid', configured: true, missing: [], hasKeys: true })
  assert.ok(view.find({ text: 'Remove keys' }))
  assert.ok(view.find({ text: '#7654321' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('pins a ticket to the workspace', async () => {
  let pinned: unknown = null
  const host = mockHost({
    requests: {
      'setup.get': () => ({ ...unconfigured, workspace: { name: 'scratch', ticketId: null, source: null, url: null } }),
      'ticket.setOverride': (input) => {
        pinned = input
        return { ok: true }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.type({ label: 'Ticket number' }, '#1234')
  await view.press({ text: 'Pin' })
  assert.deepEqual(pinned, { ticketId: 1234 })
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('Log time is offered for a ticket and says what it started', async () => {
  let asked = 0
  const host = mockHost({
    requests: {
      'setup.get': () => ({ ...unconfigured, configured: true, missing: [], hasKeys: true }),
      'ticket.logTime': () => {
        asked++
        return { ok: true, message: 'Started claude in a new terminal of this workspace to log time on #7654321.' }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Log time' })
  assert.equal(asked, 1)
  assert.ok(view.find({ text: 'Started claude in a new terminal of this workspace to log time on #7654321.' }))
  await view.post('setup.changed', { ...unconfigured, configured: true, missing: [], hasKeys: true, workspace: { name: 'scratch', ticketId: null, source: null, url: null } })
  assert.equal(view.find({ text: 'Log time' }), null, 'no ticket, no button')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
