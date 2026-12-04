'use client'

import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useState } from 'react'

import { useLanguage } from '@/i18n/LanguageContext'
import { useSite } from '@/i18n/site'

import { CALENDAR_PUBLIC_URL, covers, DAY, dayKind, type Range, shiftMonth, today } from './dates'
import { MonthGrid } from './MonthGrid'

// Public occupancy: booked/free only, no sources or notes (the endpoint returns merged ranges).
// Renders nothing when NEXT_PUBLIC_CALENDAR_(PUBLIC_)URL is not set (e.g. production before go-live).
export function AvailabilityCalendar({ className = '' }: { className?: string }) {
  const c = useSite().calendar
  const { locale } = useLanguage()
  const lang = locale === 'de' ? 'de-DE' : 'en-GB'
  const [ranges, setRanges] = useState<Range[] | null>(null)
  const [failed, setFailed] = useState(false)
  const now = today()
  const first = { y: Number(now.slice(0, 4)), m: Number(now.slice(5, 7)) - 1 }
  const [offset, setOffset] = useState(0)

  useEffect(() => {
    if (!CALENDAR_PUBLIC_URL) return
    fetch(`${CALENDAR_PUBLIC_URL}/belegung`)
      .then((r) => r.json())
      .then((j) => (j?.ok ? setRanges(j.ranges) : setFailed(true)))
      .catch(() => setFailed(true))
  }, [])

  if (!CALENDAR_PUBLIC_URL) return null

  const a = shiftMonth(first, offset)
  const b = shiftMonth(first, offset + 1)
  const busy = (day: string) => !!ranges?.some((r) => covers(r, day))
  const dayClass = (day: string) => (day < now ? DAY.past : DAY[dayKind(busy, day)])
  const dayLabel = (day: string) => ({ free: c.free, busy: c.busy, arrival: c.arrival, departure: c.departure })[dayKind(busy, day)]
  const nav =
    'inline-flex size-10 items-center justify-center rounded-md border border-line text-ink hover:border-moss disabled:opacity-40 disabled:hover:border-line'

  return (
    <section className={className} aria-labelledby="belegung-titel">
      <h2 id="belegung-titel" className="font-display text-3xl text-ink">
        {c.title}
      </h2>
      <p className="mt-3 text-lg leading-relaxed text-ink-soft">{c.intro}</p>
      <div className="mt-6 rounded-lg border border-line bg-paper p-4 sm:p-6">
        {failed ? (
          <p className="text-ink-soft">{c.error}</p>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <button type="button" className={nav} onClick={() => setOffset((o) => o - 1)} disabled={offset === 0} aria-label={c.prev}>
                <ChevronLeft className="size-5" aria-hidden />
              </button>
              <p aria-live="polite" className="text-sm text-ink-soft">
                {ranges ? '' : c.loading}
              </p>
              <button type="button" className={nav} onClick={() => setOffset((o) => o + 1)} disabled={offset >= 16} aria-label={c.next}>
                <ChevronRight className="size-5" aria-hidden />
              </button>
            </div>
            <div className={`mt-2 grid gap-8 sm:grid-cols-2 ${ranges ? '' : 'opacity-50'}`}>
              <MonthGrid y={a.y} m={a.m} locale={lang} dayClass={dayClass} dayLabel={ranges ? dayLabel : undefined} />
              <div className="hidden sm:block">
                <MonthGrid y={b.y} m={b.m} locale={lang} dayClass={dayClass} dayLabel={ranges ? dayLabel : undefined} />
              </div>
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-ink-soft">
              <span className="flex items-center gap-2">
                <span className={`size-5 rounded ${DAY.free}`} aria-hidden />
                {c.free}
              </span>
              <span className="flex items-center gap-2">
                <span className={`size-5 rounded ${DAY.busy}`} aria-hidden />
                {c.busy}
              </span>
              <span className="flex items-center gap-2">
                <span className={`size-5 rounded ${DAY.half}`} aria-hidden />
                {c.halfLegend}
              </span>
              <span>{c.note}</span>
            </div>
          </>
        )}
      </div>
    </section>
  )
}
