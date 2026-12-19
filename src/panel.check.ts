// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh host.
// No scenario has working keys, so none reaches ConnectWise.
import { defineCheck } from 'orca/testing'

const context = { workspaceId: 'w1', branch: 'ticket/7654321', displayName: 'Printer queue', terminals: [] }

export default defineCheck({
  firstRun: {
    settings: { companyId: '', memberIdentifier: '', clientId: '' },
    results: { 'workspace.readContext': context, 'secrets.protection': { status: 'os-keyring' } }
  },
  noTicket: {
    settings: { companyId: 'acme', memberIdentifier: 'JDoe', clientId: 'x' },
    results: {
      'workspace.readContext': { workspaceId: 'w2', branch: 'main', displayName: 'scratch', terminals: [] },
      'secrets.protection': { status: 'os-keyring' }
    }
  },
  // Answers the panel directly: connected, in a workspace named for its ticket.
  connected: {
    requests: {
      'setup.get': {
        configured: true,
        missing: [],
        companyId: 'acme',
        clientId: 'x',
        memberIdentifier: 'JDoe',
        hasKeys: true,
        keyProtection: 'os-keyring',
        workspace: {
          name: '7654321 Printer queue',
          ticketId: 7654321,
          source: 'workspace',
          url: 'https://na.myconnectwise.net/v4_6_release/services/system_io/Service/fv_sr100_request.rails?service_recid=7654321&companyName=acme'
        },
        lastError: null
      }
    }
  }
})
