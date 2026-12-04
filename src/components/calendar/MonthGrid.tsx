import { formatDay, monthDays, weekdayNames } from './dates'

// One month as a 7-column grid. `dayClass` decides the look of each day; `onDay` makes days tappable.
export function MonthGrid({
  y,
  m,
  locale,
  dayClass,
  dayLabel,
  onDay,
  size = 'md',
}: {
  y: number
  m: number
  locale: string
  dayClass: (day: string) => string
  dayLabel?: (day: string) => string
  onDay?: (day: string) => void
  size?: 'md' | 'lg'
}) {
  const title = new Date(Date.UTC(y, m, 1)).toLocaleDateString(locale, { timeZone: 'UTC', month: 'long', year: 'numeric' })
  const cell = size === 'lg' ? 'h-12 sm:h-11 text-base' : 'h-10 text-sm'
  return (
    <div>
      <h3 className="text-center font-display text-lg text-ink capitalize">{title}</h3>
      <div className="mt-3 grid grid-cols-7 gap-1 text-center">
        {weekdayNames(locale).map((w) => (
          <div key={w} className="pb-1 text-xs font-medium text-ink-soft" aria-hidden>
            {w}
          </div>
        ))}
        {monthDays(y, m).map((day, i) => {
          if (!day) return <div key={`b${i}`} aria-hidden />
          const label = `${formatDay(day, locale, { weekday: 'long', day: 'numeric', month: 'long' })}${dayLabel ? `: ${dayLabel(day)}` : ''}`
          const content = (
            <>
              <span aria-hidden>{Number(day.slice(8))}</span>
              <span className="sr-only">{label}</span>
            </>
          )
          return onDay ? (
            <button
              key={day}
              type="button"
              onClick={() => onDay(day)}
              className={`${cell} rounded-md tabular-nums focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-moss ${dayClass(day)}`}
            >
              {content}
            </button>
          ) : (
            <div key={day} className={`${cell} flex items-center justify-center rounded-md tabular-nums ${dayClass(day)}`}>
              {content}
            </div>
          )
        })}
      </div>
    </div>
  )
}
