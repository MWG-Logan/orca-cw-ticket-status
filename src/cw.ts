// A small read-only ConnectWise PSA REST client: the ticket, and this member's time on it.
// Every call authenticates as the person whose API keys these are, so it sees what they see.

export interface CwConfig {
  apiBaseUrl: string
  webUrl: string
  companyId: string
  memberIdentifier: string
  clientId: string
  publicKey: string
  privateKey: string
}

export interface CwTicket {
  id: number
  kind: 'service' | 'project'
  summary: string
  status: string
  company: string
}

export interface CwTimeEntry {
  timeStart: number
  timeEnd: number | null
  actualHours: number
}

export class CwError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'CwError'
  }
}

/** Swappable in tests; Orca's worker runs on Node, which has a global fetch. */
export const http = {
  fetch: (url: string, init: RequestInit): Promise<Response> => fetch(url, init)
}

const MEMBER_ID = /^[A-Za-z0-9._@-]{1,30}$/

/** What is missing before the client can call ConnectWise; empty when ready. */
export function missingConfig(config: Partial<CwConfig>): string[] {
  const missing: string[] = []
  if (!config.companyId) missing.push('company ID')
  if (!config.memberIdentifier) missing.push('member identifier')
  if (!config.publicKey || !config.privateKey) missing.push('API keys')
  if (!config.clientId) missing.push('client ID')
  if (!config.apiBaseUrl) missing.push('API base URL')
  return missing
}

async function get<T>(config: CwConfig, path: string, query: Record<string, string> = {}): Promise<T> {
  const base = config.apiBaseUrl.replace(/\/+$/, '')
  const params = new URLSearchParams(query).toString()
  const url = `${base}${path}${params ? `?${params}` : ''}`
  const auth = btoa(`${config.companyId}+${config.publicKey}:${config.privateKey}`)
  let response: Response
  try {
    response = await http.fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Basic ${auth}`,
        clientId: config.clientId,
        Accept: 'application/json'
      }
    })
  } catch (error) {
    throw new CwError(`Could not reach ConnectWise (${(error as Error).message})`, 0)
  }
  if (!response.ok) {
    let detail = ''
    try {
      const body = (await response.json()) as { message?: string }
      detail = body?.message ? `: ${body.message}` : ''
    } catch {
      // Not JSON; the status says enough.
    }
    throw new CwError(`ConnectWise answered ${response.status}${detail}`, response.status)
  }
  return (await response.json()) as T
}

interface RawTicket {
  id: number
  summary?: string
  status?: { name?: string }
  company?: { name?: string }
}

/** A service ticket, or a project ticket when no service ticket has that id. */
export async function getTicket(config: CwConfig, id: number): Promise<CwTicket> {
  const fields = { fields: 'id,summary,status/name,company/name' }
  let raw: RawTicket
  let kind: CwTicket['kind'] = 'service'
  try {
    raw = await get<RawTicket>(config, `/service/tickets/${id}`, fields)
  } catch (error) {
    if (!(error instanceof CwError) || error.status !== 404) throw error
    raw = await get<RawTicket>(config, `/project/tickets/${id}`, fields)
    kind = 'project'
  }
  return {
    id: raw.id ?? id,
    kind,
    summary: raw.summary ?? '',
    status: raw.status?.name ?? '',
    company: raw.company?.name ?? ''
  }
}

interface RawEntry {
  timeStart?: string
  timeEnd?: string
  actualHours?: number
}

/** This member's time entries on a ticket, newest first. */
export async function getMyEntries(config: CwConfig, ticketId: number): Promise<CwTimeEntry[]> {
  if (!MEMBER_ID.test(config.memberIdentifier)) {
    throw new CwError('The member identifier has characters ConnectWise does not use', 0)
  }
  const raw = await get<RawEntry[]>(config, '/time/entries', {
    conditions:
      `chargeToId=${ticketId} AND chargeToType in ("ServiceTicket","ProjectTicket")` +
      ` AND member/identifier="${config.memberIdentifier}"`,
    fields: 'id,timeStart,timeEnd,actualHours',
    orderBy: 'timeStart desc',
    pageSize: '1000'
  })
  const entries: CwTimeEntry[] = []
  for (const entry of Array.isArray(raw) ? raw : []) {
    const start = entry.timeStart ? Date.parse(entry.timeStart) : NaN
    if (Number.isNaN(start)) continue
    const end = entry.timeEnd ? Date.parse(entry.timeEnd) : NaN
    const hours =
      typeof entry.actualHours === 'number'
        ? entry.actualHours
        : Number.isNaN(end)
          ? 0
          : (end - start) / 3_600_000
    entries.push({ timeStart: start, timeEnd: Number.isNaN(end) ? null : end, actualHours: hours })
  }
  return entries
}

/** Looks up the configured member, proving the keys, company and identifier all work. */
export async function checkMember(config: CwConfig): Promise<{ name: string }> {
  if (!MEMBER_ID.test(config.memberIdentifier)) {
    throw new CwError('The member identifier has characters ConnectWise does not use', 0)
  }
  const members = await get<{ firstName?: string; lastName?: string; identifier?: string }[]>(
    config,
    '/system/members',
    {
      conditions: `identifier="${config.memberIdentifier}"`,
      fields: 'id,identifier,firstName,lastName'
    }
  )
  const member = Array.isArray(members) ? members[0] : undefined
  if (!member) throw new CwError(`No ConnectWise member is named ${config.memberIdentifier}`, 404)
  const name = [member.firstName, member.lastName].filter(Boolean).join(' ')
  return { name: name || member.identifier || config.memberIdentifier }
}

/** Proves the keys can read this member's time entries, the read the status bar depends on. */
export async function probeTimeEntries(config: CwConfig): Promise<void> {
  if (!MEMBER_ID.test(config.memberIdentifier)) {
    throw new CwError('The member identifier has characters ConnectWise does not use', 0)
  }
  await get<unknown[]>(config, '/time/entries', {
    conditions: `member/identifier="${config.memberIdentifier}"`,
    fields: 'id',
    pageSize: '1'
  })
}

/** Where the ticket opens in the browser. Service and project tickets share this screen. */
export function ticketUrl(config: Pick<CwConfig, 'webUrl' | 'companyId'>, id: number): string {
  const base = config.webUrl.replace(/\/+$/, '')
  const company = encodeURIComponent(config.companyId)
  return `${base}/v4_6_release/services/system_io/Service/fv_sr100_request.rails?service_recid=${id}&companyName=${company}`
}

/** The figures the status bar shows, from this member's entries on the ticket. */
export function summarizeEntries(
  entries: readonly CwTimeEntry[],
  dayStart: number
): { todayHours: number; totalHours: number; lastEntryEnd: number | null } {
  let todayHours = 0
  let totalHours = 0
  let lastEntryEnd: number | null = null
  for (const entry of entries) {
    totalHours += entry.actualHours
    if (entry.timeStart >= dayStart) todayHours += entry.actualHours
    const end = entry.timeEnd ?? entry.timeStart + entry.actualHours * 3_600_000
    if (lastEntryEnd === null || end > lastEntryEnd) lastEntryEnd = end
  }
  return { todayHours, totalHours, lastEntryEnd }
}
