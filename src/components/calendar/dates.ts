// Calendar days are ISO strings (YYYY-MM-DD) in UTC; ranges are [start, end) – the departure day stays free.
export type Range = { start: string; end: string }

export const iso = (d: Date) => d.toISOString().slice(0, 10)

export function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return iso(d)
}

export function today() {
  const d = new Date()
  return iso(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())))
}

export const nights = (r: Range) => Math.round((Date.parse(r.end) - Date.parse(r.start)) / 86_400_000)

export const covers = (r: Range, day: string) => r.start <= day && day < r.end

export const overlaps = (a: Range, b: Range) => a.start < b.end && b.start < a.end

export function formatDay(day: string, locale: string, opts: Intl.DateTimeFormatOptions = {}) {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(locale, { timeZone: 'UTC', ...opts })
}

// Monday-first grid with leading blanks (null).
export function monthDays(year: number, month: number): (string | null)[] {
  const first = new Date(Date.UTC(year, month, 1))
  const lead = (first.getUTCDay() + 6) % 7
  const count = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => iso(new Date(Date.UTC(year, month, i + 1))))]
}

export function weekdayNames(locale: string) {
  // 2024-01-01 was a Monday
  return Array.from({ length: 7 }, (_, i) => formatDay(addDays('2024-01-01', i), locale, { weekday: 'short' }))
}

export function shiftMonth(ym: { y: number; m: number }, n: number) {
  const d = new Date(Date.UTC(ym.y, ym.m + n, 1))
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() }
}

export const CALENDAR_URL = (process.env.NEXT_PUBLIC_CALENDAR_URL || '').replace(/\/$/, '')
