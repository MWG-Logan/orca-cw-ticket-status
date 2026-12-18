// How hours and minutes read in the status bar and its tooltip.

/** `0` → `0h`, `0.5` → `30m`, `1` → `1h`, `1.25` → `1.25h`, `2.5` → `2.5h` (quarter hours). */
export function formatHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return '0h'
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`
  const quarters = Math.round(hours * 4) / 4
  return `${Number(quarters.toFixed(2))}h`
}

/** Whole minutes: `0 min`, `12 min`, `1h 5m` from an hour up. */
export function formatMinutes(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60000))
  if (minutes < 60) return `${minutes} min`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? `${h}h ${m}m` : `${h}h`
}

/** Local midnight of the day `now` falls on. */
export function startOfLocalDay(now: number): number {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
