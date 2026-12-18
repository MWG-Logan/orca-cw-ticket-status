// Wall-clock agent work per workspace, from Orca's agent status events.
//
// Each agent pane that goes `working` opens an interval; leaving `working` closes it. Several
// agents working at once in one workspace count once (the union), so the figure reads as
// "how long agents were busy on this ticket", comparable to a time entry.

export type Interval = [start: number, end: number]

/** A pane that is working right now. */
export interface OpenPane {
  workspaceId: string
  since: number
}

export interface AgentLog {
  /** Working panes by Orca pane key. */
  open: Record<string, OpenPane>
  /** Closed intervals by workspace id, oldest first. */
  closed: Record<string, Interval[]>
}

export const KEEP_MS = 45 * 24 * 60 * 60 * 1000

export function emptyLog(): AgentLog {
  return { open: {}, closed: {} }
}

/** Reads a stored log defensively: anything malformed starts over rather than throwing. */
export function readLog(value: unknown): AgentLog {
  const log = emptyLog()
  if (!value || typeof value !== 'object') return log
  const { open, closed } = value as Partial<AgentLog>
  if (open && typeof open === 'object') {
    for (const [pane, entry] of Object.entries(open)) {
      if (entry && typeof entry.workspaceId === 'string' && typeof entry.since === 'number') {
        log.open[pane] = { workspaceId: entry.workspaceId, since: entry.since }
      }
    }
  }
  if (closed && typeof closed === 'object') {
    for (const [workspace, list] of Object.entries(closed)) {
      if (!Array.isArray(list)) continue
      const valid = list.filter(
        (i): i is Interval =>
          Array.isArray(i) && typeof i[0] === 'number' && typeof i[1] === 'number' && i[1] >= i[0]
      )
      if (valid.length) log.closed[workspace] = valid.map(([s, e]) => [s, e])
    }
  }
  return log
}

/** Applies one agent status change. Returns the new log; the input is not changed. */
export function applyStatus(
  log: AgentLog,
  change: { paneKey: string; workspaceId: string | null; state: string; at: number }
): AgentLog {
  const next: AgentLog = { open: { ...log.open }, closed: { ...log.closed } }
  const current = next.open[change.paneKey]
  if (change.state === 'working') {
    if (current && current.workspaceId === change.workspaceId) return next
    if (current) closeInto(next, current, change.at)
    if (change.workspaceId) next.open[change.paneKey] = { workspaceId: change.workspaceId, since: change.at }
    else delete next.open[change.paneKey]
    return next
  }
  if (current) {
    closeInto(next, current, change.at)
    delete next.open[change.paneKey]
  }
  return next
}

function closeInto(log: AgentLog, pane: OpenPane, end: number): void {
  if (end <= pane.since) return
  log.closed[pane.workspaceId] = [...(log.closed[pane.workspaceId] ?? []), [pane.since, end]]
}

/**
 * Closes open panes at `at` (never before each one started): all of them, or only those in
 * `workspaceIds`. For panes whose `working` run ended without an event reaching the plugin:
 * Orca quit, the plugin was off, or the terminal closed.
 */
export function closeOpen(log: AgentLog, at: number, workspaceIds?: ReadonlySet<string>): AgentLog {
  const next: AgentLog = { open: { ...log.open }, closed: { ...log.closed } }
  for (const [pane, entry] of Object.entries(log.open)) {
    if (workspaceIds && !workspaceIds.has(entry.workspaceId)) continue
    closeInto(next, entry, Math.max(at, entry.since))
    delete next.open[pane]
  }
  return next
}

/** Drops intervals that ended before `before`, and workspaces left with none. */
export function prune(log: AgentLog, before: number): AgentLog {
  const closed: Record<string, Interval[]> = {}
  for (const [workspace, list] of Object.entries(log.closed)) {
    const kept = list.filter(([, end]) => end >= before)
    if (kept.length) closed[workspace] = kept
  }
  return { open: { ...log.open }, closed }
}

/** Milliseconds agents were working in a workspace between `from` and `to`, overlaps counted once. */
export function workedMs(log: AgentLog, workspaceId: string, from: number, to: number): number {
  const intervals: Interval[] = [...(log.closed[workspaceId] ?? [])]
  for (const pane of Object.values(log.open)) {
    if (pane.workspaceId === workspaceId) intervals.push([pane.since, to])
  }
  return unionLength(intervals, from, to)
}

/** Length of the union of `intervals`, clipped to [from, to]. */
export function unionLength(intervals: readonly Interval[], from: number, to: number): number {
  const clipped = intervals
    .map(([s, e]): Interval => [Math.max(s, from), Math.min(e, to)])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0])
  let total = 0
  let runStart = -Infinity
  let runEnd = -Infinity
  for (const [s, e] of clipped) {
    if (s > runEnd) {
      if (runEnd > runStart) total += runEnd - runStart
      runStart = s
      runEnd = e
    } else if (e > runEnd) {
      runEnd = e
    }
  }
  if (runEnd > runStart) total += runEnd - runStart
  return total
}
