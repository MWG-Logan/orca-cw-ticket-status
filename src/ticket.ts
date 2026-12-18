// Which ConnectWise ticket a workspace is for, read from its name or branch.

const NAME_PATTERN = /^#?(\d{3,9})(?!\d)/
const BRANCH_PATTERNS = [/(?:^|\/)ticket[/_-](\d{3,9})(?!\d)/i, /^(\d{3,9})[-_]/]

/**
 * The ticket id a workspace names: a manual override first, then a workspace name that starts
 * with the id (`7654321 Printer queue…`), then a `ticket/<id>` or `<id>-…` branch.
 */
export function ticketForWorkspace(
  name: string | null | undefined,
  branch: string | null | undefined,
  override?: number | null
): number | null {
  if (typeof override === 'number' && Number.isInteger(override) && override > 0) return override
  const fromName = name ? NAME_PATTERN.exec(name.trim()) : null
  if (fromName) return Number(fromName[1])
  for (const pattern of BRANCH_PATTERNS) {
    const match = branch ? pattern.exec(branch.trim()) : null
    if (match) return Number(match[1])
  }
  return null
}

/** Parses what a person typed as a ticket id; null when it is not one. */
export function parseTicketInput(text: string): number | null {
  const match = /^\s*#?(\d{1,9})\s*$/.exec(text)
  if (!match) return null
  const id = Number(match[1])
  return id > 0 ? id : null
}
