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
  }
})
