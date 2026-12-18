// The plugin's worker. Orca keeps it running while the plugin is enabled (it owns a status bar
// item), so it can poll ConnectWise and keep the item current.
//
// - Which ticket: the focused workspace's override, else its name or branch (src/ticket.ts).
// - Your time: this member's ConnectWise time entries on that ticket (src/cw.ts).
// - Agent work: Orca's agent status events, kept per workspace in storage (src/agentTime.ts).
import type { OrcaWorkerApi } from 'orca/worker'
import type { SetupState } from 'orca'
import './protocol'
import {
  applyStatus,
  closeOpen,
  KEEP_MS,
  prune,
  readLog,
  workedMs,
  type AgentLog
} from './agentTime'
import {
  checkMember,
  CwError,
  getMyEntries,
  getTicket,
  missingConfig,
  probeTimeEntries,
  summarizeEntries,
  ticketUrl,
  type CwConfig,
  type CwTicket,
  type CwTimeEntry
} from './cw'
import { formatHours, formatMinutes, startOfLocalDay } from './format'
import { opener } from './opener'
import { ticketForWorkspace } from './ticket'

/** Swappable in tests. */
export const clock = { now: (): number => Date.now() }

const ITEM = 'ticket'
const SECRET_PUBLIC = 'cw.publicKey'
const SECRET_PRIVATE = 'cw.privateKey'
const LOG_KEY = 'agentLog'
const OVERRIDES_KEY = 'ticketOverrides'
const HEARTBEAT_KEY = 'heartbeat'
const NUDGED_KEY = 'setupNudged'
/** Ticks are a minute apart; a heartbeat older than this means the worker was not running. */
const STALE_MS = 3 * 60_000

type Context = {
  workspaceId?: string
  branch: string
  displayName: string
} | null

interface Fetched {
  at: number
  ticket: CwTicket
  entries: CwTimeEntry[]
}

let stopTimer: (() => void) | null = null

export function deactivate(): void {
  stopTimer?.()
  stopTimer = null
}

export default function activate(orca: OrcaWorkerApi): void {
  let context: Context = null
  let contextLoaded = false
  let lastError: string | null = null
  /** Settles once start-up (recovery, first draw, setup nudge) is done. */
  let started: Promise<void> = Promise.resolve()
  const cache = new Map<number, Fetched>()
  // Storage writes run one at a time so two quick agent events cannot lose an update.
  let writes: Promise<unknown> = Promise.resolve()
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = writes.then(task, task)
    writes = run.catch(() => undefined)
    return run
  }

  async function readConfig(): Promise<CwConfig> {
    const settings = (await orca.settings.get()) as Record<string, unknown>
    const text = (key: string): string => (typeof settings[key] === 'string' ? (settings[key] as string).trim() : '')
    return {
      apiBaseUrl: text('apiBaseUrl'),
      webUrl: text('webUrl'),
      companyId: text('companyId'),
      memberIdentifier: text('memberIdentifier'),
      clientId: text('clientId'),
      publicKey: (await orca.secrets.get(SECRET_PUBLIC)) ?? '',
      privateKey: (await orca.secrets.get(SECRET_PRIVATE)) ?? ''
    }
  }

  async function refreshSeconds(): Promise<number> {
    const value = await orca.settings.get('refreshSeconds')
    return typeof value === 'number' && value >= 30 ? value : 120
  }

  async function currentContext(): Promise<Context> {
    if (!contextLoaded) {
      context = (await orca.host.call('workspace.readContext')) as Context
      contextLoaded = true
    }
    return context
  }

  async function overrides(): Promise<Record<string, number>> {
    const value = await orca.storage.get(OVERRIDES_KEY)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, number>) : {}
  }

  async function agentLog(): Promise<AgentLog> {
    return readLog(await orca.storage.get(LOG_KEY))
  }

  async function workspaceTicket(ctx: Context): Promise<{ ticketId: number | null; source: 'override' | 'workspace' | null }> {
    if (!ctx?.workspaceId) return { ticketId: null, source: null }
    const override = (await overrides())[ctx.workspaceId]
    const ticketId = ticketForWorkspace(ctx.displayName, ctx.branch, override)
    if (ticketId === null) return { ticketId, source: null }
    return { ticketId, source: typeof override === 'number' && override === ticketId ? 'override' : 'workspace' }
  }

  async function fetchTicket(config: CwConfig, ticketId: number, maxAgeMs: number): Promise<Fetched> {
    const cached = cache.get(ticketId)
    if (cached && clock.now() - cached.at < maxAgeMs) return cached
    const [ticket, entries] = await Promise.all([getTicket(config, ticketId), getMyEntries(config, ticketId)])
    const fetched = { at: clock.now(), ticket, entries }
    cache.set(ticketId, fetched)
    return fetched
  }

  async function show(update: { text?: string; tooltip?: string; tone?: 'neutral' | 'warning' | 'danger'; visible: boolean }): Promise<void> {
    await orca.host.call('statusBar.update', { id: ITEM, ...update })
  }


  let generation = 0

  /** Redraws the status bar item. `force` skips the ConnectWise cache. */
  async function refresh(force = false): Promise<void> {
    // A slower, older refresh (say, one still waiting on ConnectWise when the focus moved) must
    // not overwrite a newer one, so only the latest refresh draws.
    const mine = ++generation
    const draw = async (update: Parameters<typeof show>[0]): Promise<void> => {
      if (mine === generation) await show(update)
    }
    const ctx = await currentContext()
    const { ticketId } = await workspaceTicket(ctx)
    const config = await readConfig()
    const missing = missingConfig(config)
    // Until setup is done the item always shows, so nobody has to find the panel on their own.
    if (missing.length) {
      await draw({
        visible: true,
        text: ticketId === null ? 'ConnectWise: set up' : `#${ticketId} · ConnectWise: set up`,
        tone: 'warning',
        tooltip: `Needs ${missing.join(', ')}. Open the ConnectWise panel in the right sidebar.`
      })
      return
    }
    if (!ctx?.workspaceId || ticketId === null) {
      await draw({ visible: false })
      return
    }
    let fetched: Fetched
    try {
      fetched = await fetchTicket(config, ticketId, force ? 0 : ((await refreshSeconds()) * 1000) - 5000)
      lastError = null
    } catch (error) {
      if (error instanceof CwError && error.status === 404) {
        // Neither a service nor a project ticket has this id: the workspace name only looked
        // like one (say, "2026 roadmap"). Not an error worth a red item.
        lastError = `No ConnectWise ticket #${ticketId}`
        await draw({ visible: false })
        return
      }
      lastError = error instanceof CwError ? error.message : `Unexpected error: ${(error as Error).message}`
      orca.log(`refresh #${ticketId}: ${lastError}`)
      await draw({
        visible: true,
        text: `#${ticketId} · CW error`,
        tone: 'danger',
        tooltip: `${lastError}\nClick to open in ConnectWise`
      })
      return
    }
    const now = clock.now()
    const { todayHours, totalHours, lastEntryEnd } = summarizeEntries(fetched.entries, startOfLocalDay(now))
    const log = await agentLog()
    const agentMs = workedMs(log, ctx.workspaceId, lastEntryEnd ?? 0, now)
    const { ticket } = fetched
    const head = [ticket.summary, ticket.company].filter(Boolean).join(' · ')
    const agentLabel = lastEntryEnd === null ? 'Agent work (no time entered yet)' : 'Agent work since last entry'
    await draw({
      visible: true,
      tone: 'neutral',
      text: [`#${ticket.id}`, ticket.status, formatHours(todayHours)].filter(Boolean).join(' · '),
      tooltip: [
        head,
        `You: ${formatHours(todayHours)} today, ${formatHours(totalHours)} total`,
        `${agentLabel}: ${formatMinutes(agentMs)}`,
        'Click to open in ConnectWise'
      ]
        .filter(Boolean)
        .join('\n')
    })
  }

  async function setupState(): Promise<SetupState> {
    const config = await readConfig()
    const ctx = await currentContext()
    const { ticketId, source } = await workspaceTicket(ctx)
    let keyProtection = 'unknown'
    try {
      const answer = (await orca.host.call('secrets.protection')) as { status?: string } | null
      keyProtection = answer?.status ?? 'unknown'
    } catch {
      // Older Orca: leave it unknown.
    }
    const missing = missingConfig(config)
    return {
      configured: missing.length === 0,
      missing,
      companyId: config.companyId,
      clientId: config.clientId,
      memberIdentifier: config.memberIdentifier,
      hasKeys: Boolean(config.publicKey && config.privateKey),
      keyProtection,
      workspace: ctx?.workspaceId
        ? {
            name: ctx.displayName,
            ticketId,
            source,
            url: ticketId !== null && config.webUrl && config.companyId ? ticketUrl(config, ticketId) : null
          }
        : null,
      lastError
    }
  }

  async function announce(): Promise<void> {
    orca.panels.post('setup.changed', await setupState())
  }

  const safely = (what: string, task: () => Promise<unknown>) => () =>
    void task().catch((error) => orca.log(`${what}: ${(error as Error).message}`))

  // --- Events ---------------------------------------------------------------------------------

  orca.events.on('workspace.changed', async (payload) => {
    context = payload.context
    contextLoaded = true
    await refresh()
    await announce()
  })

  orca.events.on('agent.status.changed', async (payload) => {
    await serial(async () => {
      const at = payload.receivedAt || clock.now()
      const next = prune(
        applyStatus(await agentLog(), {
          paneKey: payload.paneKey,
          workspaceId: payload.workspaceId,
          state: payload.state,
          at
        }),
        at - KEEP_MS
      )
      await saveLog(next)
    })
    if (payload.workspaceId && payload.workspaceId === context?.workspaceId) await refresh()
  })

  async function saveLog(log: AgentLog): Promise<void> {
    await orca.storage.set(LOG_KEY, log as unknown as Parameters<typeof orca.storage.set>[1])
  }

  /** On start: a working run left open while the worker was down ends at the last heartbeat. */
  async function recover(): Promise<void> {
    await serial(async () => {
      const now = clock.now()
      const heartbeat = await orca.storage.get(HEARTBEAT_KEY)
      const log = await agentLog()
      const wasDown = typeof heartbeat !== 'number' || now - heartbeat > STALE_MS
      if (Object.keys(log.open).length && wasDown) {
        await saveLog(closeOpen(log, typeof heartbeat === 'number' ? heartbeat : 0))
      }
      await orca.storage.set(HEARTBEAT_KEY, now)
    })
  }

  /** Each minute: record the heartbeat and end runs whose workspace has no working agent left. */
  async function tick(): Promise<void> {
    await serial(async () => {
      const now = clock.now()
      await orca.storage.set(HEARTBEAT_KEY, now)
      const log = await agentLog()
      const open = new Set(Object.values(log.open).map((pane) => pane.workspaceId))
      const idle = new Set<string>()
      for (const workspaceId of open) {
        try {
          const { agents } = (await orca.host.call('agents.list', { workspaceId })) as { agents: { state: string }[] }
          if (!agents.some((agent) => agent.state === 'working')) idle.add(workspaceId)
        } catch {
          idle.add(workspaceId) // The workspace is gone.
        }
      }
      if (idle.size) await saveLog(closeOpen(log, now, idle))
    })
    await refresh()
  }

  /** The first time the worker runs without setup, say where setup lives. Once only. */
  async function nudge(): Promise<void> {
    if (!missingConfig(await readConfig()).length || (await orca.storage.get(NUDGED_KEY))) return
    await orca.storage.set(NUDGED_KEY, true)
    await orca.host.call('notifications.show', {
      title: 'Set up ConnectWise Ticket Status',
      body: 'Open the ConnectWise panel in the right sidebar and add an API key from ConnectWise (My Account → API Keys).'
    })
  }

  /**
   * Log time: start an agent in the focused workspace with the configured prompt for its ticket.
   * The agent does the work (by default the /timesheet skill in ticket mode), so the plugin never
   * writes time itself and the skill stays the one place time entries are made.
   */
  async function logTime(): Promise<{ ok: boolean; message: string }> {
    const ctx = await currentContext()
    const { ticketId } = await workspaceTicket(ctx)
    if (!ctx?.workspaceId || ticketId === null) {
      return { ok: false, message: 'This workspace is not tied to a ConnectWise ticket.' }
    }
    const settings = (await orca.settings.get()) as Record<string, unknown>
    const text = (key: string, fallback: string): string =>
      typeof settings[key] === 'string' && (settings[key] as string).trim() ? (settings[key] as string).trim() : fallback
    const agent = text('logTimeAgent', 'claude')
    const prompt = text('logTimePrompt', '/timesheet ticket {ticket}').replaceAll('{ticket}', String(ticketId))
    try {
      await orca.host.call('agent.launch', { workspaceId: ctx.workspaceId, agent, prompt })
    } catch (error) {
      return { ok: false, message: `Could not start ${agent}: ${(error as Error).message}` }
    }
    return { ok: true, message: `Started ${agent} in a new terminal of this workspace to log time on #${ticketId}.` }
  }

  // --- Commands -------------------------------------------------------------------------------

  orca.commands.register('cwTicket.logTime', async () => (await logTime()).message)

  orca.commands.register('cwTicket.open', async () => {
    const config = await readConfig()
    if (missingConfig(config).length) {
      await orca.host.call('notifications.show', {
        title: 'ConnectWise is not set up',
        body: 'Open the ConnectWise panel in the right sidebar to add your company ID and API keys.'
      })
      return 'ConnectWise is not set up yet.'
    }
    const ctx = await currentContext()
    const { ticketId } = await workspaceTicket(ctx)
    if (ticketId === null) return 'This workspace is not tied to a ConnectWise ticket.'
    opener.open(ticketUrl(config, ticketId))
    return `Opened ticket #${ticketId} in ConnectWise.`
  })

  orca.commands.register('cwTicket.refresh', async () => {
    await started
    await refresh(true)
    await announce()
    return lastError ? `ConnectWise: ${lastError}` : 'Refreshed.'
  })

  // --- Panel requests -------------------------------------------------------------------------

  orca.panels.handle('setup.get', () => setupState())

  orca.panels.handle('ticket.logTime', () => logTime())

  orca.panels.handle('setup.save', async (input) => {
    const companyId = input.companyId.trim()
    const clientId = input.clientId.trim()
    const memberIdentifier = input.memberIdentifier.trim()
    const stored = await readConfig()
    const publicKey = input.publicKey?.trim() || stored.publicKey
    const privateKey = input.privateKey?.trim() || stored.privateKey
    const candidate: CwConfig = { ...stored, companyId, clientId, memberIdentifier, publicKey, privateKey }
    const missing = missingConfig(candidate)
    if (missing.length) return { ok: false, message: `Still needs ${missing.join(', ')}.` }
    let connected: string
    try {
      try {
        connected = `Connected as ${(await checkMember(candidate)).name}.`
      } catch (error) {
        // Some technician roles cannot read the member list. Prove the keys with the time entry
        // read the status bar needs anyway; the identifier then goes unchecked.
        if (!(error instanceof CwError) || error.status !== 403) throw error
        await probeTimeEntries(candidate)
        connected = `Connected. Your role cannot look up members, so check that ${memberIdentifier} is your exact ConnectWise username.`
      }
    } catch (error) {
      const message = error instanceof CwError ? error.message : (error as Error).message
      const hint =
        error instanceof CwError && error.status === 401
          ? ' Check the company ID, the client ID and both keys.'
          : error instanceof CwError && error.status === 403
            ? ' Your security role does not allow reading time entries; ask your ConnectWise admin.'
            : ''
      return { ok: false, message: `${message}.${hint}` }
    }
    try {
      if (input.publicKey?.trim()) await orca.secrets.set(SECRET_PUBLIC, publicKey)
      if (input.privateKey?.trim()) await orca.secrets.set(SECRET_PRIVATE, privateKey)
    } catch (error) {
      return { ok: false, message: `Orca could not store the keys securely: ${(error as Error).message}` }
    }
    await orca.settings.set('companyId', companyId)
    await orca.settings.set('clientId', clientId)
    await orca.settings.set('memberIdentifier', memberIdentifier)
    cache.clear()
    lastError = null
    await refresh(true)
    await announce()
    return { ok: true, message: connected }
  })

  orca.panels.handle('setup.disconnect', async () => {
    await orca.secrets.delete(SECRET_PUBLIC)
    await orca.secrets.delete(SECRET_PRIVATE)
    cache.clear()
    await refresh()
    await announce()
    return { ok: true as const }
  })

  orca.panels.handle('ticket.setOverride', async ({ ticketId }) => {
    const ctx = await currentContext()
    if (!ctx?.workspaceId) return { ok: true as const }
    const workspaceId = ctx.workspaceId
    await serial(async () => {
      const next = { ...(await overrides()) }
      if (ticketId === null) delete next[workspaceId]
      else next[workspaceId] = ticketId
      await orca.storage.set(OVERRIDES_KEY, next)
    })
    await refresh()
    await announce()
    return { ok: true as const }
  })

  // Settings changed in Orca's Settings screen: drop the cache and redraw.
  orca.settings.onDidChange(
    safely('settings change', async () => {
      cache.clear()
      await refresh()
    })
  )

  // --- Timer ----------------------------------------------------------------------------------

  // Agent minutes move every minute; ConnectWise is re-read at the configured interval (cached).
  deactivate()
  const timer = setInterval(safely('tick', tick), 60_000)
  // Never the reason the worker process stays alive; Orca keeps it running while enabled.
  ;(timer as unknown as { unref?: () => void }).unref?.()
  stopTimer = () => clearInterval(timer)
  started = (async () => {
    await recover()
    await refresh()
    await nudge()
  })().catch((error) => orca.log(`start: ${(error as Error).message}`))
}
