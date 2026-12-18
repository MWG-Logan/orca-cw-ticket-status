// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

declare module 'orca' {
  interface SetupState {
    /** Everything needed to call ConnectWise is in place. */
    configured: boolean
    /** What setup still needs, in words (`API keys`, `company ID`, ...). */
    missing: string[]
    companyId: string
    /** Your organization's ConnectWise developer client ID. */
    clientId: string
    memberIdentifier: string
    hasKeys: boolean
    /** `os-keyring` when keys are encrypted at rest; `unavailable` when they cannot be stored. */
    keyProtection: string
    /** The focused workspace and the ticket it maps to; null when no workspace is focused. */
    workspace: {
      name: string
      ticketId: number | null
      source: 'override' | 'workspace' | null
      url: string | null
    } | null
    /** The last ConnectWise error, cleared by the next good read. */
    lastError: string | null
  }

  interface PluginRequests {
    'setup.get': { output: SetupState }
    /** Tests the details against ConnectWise and keeps them only when they work. Leave the keys
     *  out to keep the stored ones. */
    'setup.save': {
      input: { companyId: string; clientId: string; memberIdentifier: string; publicKey?: string; privateKey?: string }
      output: { ok: boolean; message: string }
    }
    /** Deletes the stored API keys. */
    'setup.disconnect': { output: { ok: true } }
    /** Pins the focused workspace to a ticket, or clears the pin with null. */
    'ticket.setOverride': { input: { ticketId: number | null }; output: { ok: true } }
    /** Starts the Log time agent in the focused workspace for its ticket. */
    'ticket.logTime': { output: { ok: boolean; message: string } }
  }

  interface PluginPanelEvents {
    /** Posted after anything the panel shows changes. */
    'setup.changed': SetupState
  }
}
