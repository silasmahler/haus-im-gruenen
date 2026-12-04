'use client'

import { ChevronLeft, ChevronRight, Lock } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { BrandMark } from '@/components/Brand'
import { addDays, CALENDAR_URL, covers, DAY, dayKind, formatDay, nights, overlaps, shiftMonth, today } from '@/components/calendar/dates'
import { MonthGrid } from '@/components/calendar/MonthGrid'

type Source = 'manuell' | 'booking' | 'traumferienwohnung'
type Booking = { id: string; source: Source; start: string; end: string; note?: string }
type ImportStatus = { configured: boolean; lastRun: string | null; ok: boolean | null; count: number | null; held?: boolean }
type AdminState = {
  bookings: Booking[]
  imports: Record<'booking' | 'traumferienwohnung', ImportStatus>
  exportUrls: Record<'booking' | 'traumferienwohnung', string>
}

const TOKEN_KEY = 'hig-verwaltung-token'
const PORTAL: Record<Source, string> = { manuell: 'Selbst eingetragen', booking: 'Booking.com', traumferienwohnung: 'Traum-Ferienwohnungen' }
const field =
  'site-field mt-1 block w-full rounded-md border border-[#847c6a] bg-white px-3 py-3 text-lg text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-moss'
const btn = 'site-btn inline-flex min-h-12 items-center justify-center rounded-md px-5 text-base font-medium'
const btnPrimary = `${btn} bg-moss text-white hover:bg-moss-dark disabled:opacity-50`
const btnSecondary = `${btn} border border-line bg-paper text-ink hover:border-moss`

const long = (d: string) => formatDay(d, 'de-DE', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })
const nightsText = (n: number) => (n === 1 ? '1 Nacht' : `${n} Nächte`)

const tooMany = 'Zu viele Versuche. Aus Sicherheitsgründen ist die Anmeldung für diese Adresse kurz gesperrt – bitte in einer Stunde noch einmal versuchen.'

async function api(path: string, init: RequestInit = {}, token?: string) {
  const r = await fetch(`${CALENDAR_URL}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  })
  const j = await r.json().catch(() => ({}))
  return { status: r.status, ...j } as { status: number; ok?: boolean; error?: string } & Record<string, unknown>
}

export function VerwaltungContent() {
  const [token, setToken] = useState<string | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    setToken(localStorage.getItem(TOKEN_KEY))
    setReady(true)
  }, [])

  const logout = useCallback(async () => {
    if (token) api('/logout', { method: 'POST' }, token).catch(() => {})
    localStorage.removeItem(TOKEN_KEY)
    setToken(null)
  }, [token])

  return (
    <div className="min-h-screen bg-cream">
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-3">
            <BrandMark className="h-10" />
            <div>
              <p className="font-display text-lg leading-tight text-ink">Haus im Grünen</p>
              <p className="text-sm text-ink-soft">Belegung verwalten</p>
            </div>
          </div>
          {token && (
            <button type="button" onClick={logout} className="text-base text-ink-soft underline underline-offset-4 hover:text-ink">
              Abmelden
            </button>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8">
        {!CALENDAR_URL ? (
          <p className="rounded-lg border border-line bg-paper p-6 text-lg text-ink-soft">Die Belegungsverwaltung ist hier noch nicht eingerichtet.</p>
        ) : !ready ? null : token ? (
          <Admin
            token={token}
            onExpired={() => {
              localStorage.removeItem(TOKEN_KEY)
              setToken(null)
            }}
          />
        ) : (
          <Login
            onToken={(t) => {
              localStorage.setItem(TOKEN_KEY, t)
              setToken(t)
            }}
          />
        )}
      </main>
    </div>
  )
}

function Login({ onToken }: { onToken: (t: string) => void }) {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function requestCode(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const r = await api('/login/code', { method: 'POST', body: JSON.stringify({ email }) }).catch(() => null)
    setBusy(false)
    if (r?.ok) setStep('code')
    else if (r?.status === 429) setError(tooMany)
    else setError('Das hat gerade nicht geklappt. Bitte prüfen Sie die Adresse und versuchen Sie es noch einmal.')
  }

  async function login(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const r = await api('/login', { method: 'POST', body: JSON.stringify({ email, code }) }).catch(() => null)
    setBusy(false)
    if (r?.ok && typeof r.token === 'string') onToken(r.token)
    else if (r?.status === 429) setError(tooMany)
    else setError('Der Code stimmt nicht oder ist abgelaufen. Bitte noch einmal versuchen oder einen neuen Code anfordern.')
  }

  return (
    <div className="rounded-lg border border-line bg-paper p-6 sm:p-8">
      <h1 className="font-display text-3xl text-ink">Anmelden</h1>
      {step === 'email' ? (
        <form onSubmit={requestCode} className="mt-6">
          <p className="text-lg text-ink-soft">Geben Sie Ihre E-Mail-Adresse ein. Wir schicken Ihnen einen Code zum Anmelden – ein Passwort brauchen Sie nicht.</p>
          <label className="mt-6 block text-base font-medium text-ink">
            E-Mail-Adresse
            <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={field} />
          </label>
          <button type="submit" disabled={busy} className={`${btnPrimary} mt-6 w-full sm:w-auto`}>
            {busy ? 'Einen Moment …' : 'Code anfordern'}
          </button>
        </form>
      ) : (
        <form onSubmit={login} className="mt-6">
          <p className="text-lg text-ink-soft">
            Wenn <strong className="text-ink">{email}</strong> freigeschaltet ist, kommt gleich eine E-Mail mit einem 6-stelligen Code. Er gilt 10 Minuten.
          </p>
          <label className="mt-6 block text-base font-medium text-ink">
            Code aus der E-Mail
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,7}"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={`${field} tracking-[0.3em]`}
            />
          </label>
          <div className="mt-6 flex flex-col gap-3 sm:flex-row">
            <button type="submit" disabled={busy} className={btnPrimary}>
              {busy ? 'Einen Moment …' : 'Anmelden'}
            </button>
            <button type="button" onClick={() => (setStep('email'), setCode(''), setError(''))} className={btnSecondary}>
              Andere Adresse / neuer Code
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-4 text-base text-[#8a2f1d]">
          {error}
        </p>
      )}
    </div>
  )
}

function Admin({ token, onExpired }: { token: string; onExpired: () => void }) {
  const [state, setState] = useState<AdminState | null>(null)
  const [loadError, setLoadError] = useState(false)
  const now = today()
  const [ym, setYm] = useState({ y: Number(now.slice(0, 4)), m: Number(now.slice(5, 7)) - 1 })
  const [start, setStart] = useState<string | null>(null)
  const [end, setEnd] = useState<string | null>(null)
  const [selected, setSelected] = useState<Booking | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const load = useCallback(async () => {
    const r = await api('/admin', {}, token).catch(() => null)
    if (r?.status === 401) return onExpired()
    if (r?.ok) {
      setState(r as unknown as AdminState)
      setLoadError(false)
    } else setLoadError(true)
  }, [token, onExpired])

  useEffect(() => {
    load()
  }, [load])

  const bookings = state?.bookings ?? []
  const at = (day: string) => bookings.find((b) => covers(b, day))
  const draft = start && end ? { start, end } : null
  const clash = draft ? bookings.some((b) => overlaps(b, draft)) : false

  function reset() {
    setStart(null)
    setEnd(null)
    setNote('')
    setSelected(null)
    setConfirmDelete(false)
  }

  function onDay(day: string) {
    setMessage(null)
    const hit = at(day)
    if (!start) {
      if (hit) return (setSelected(hit), setConfirmDelete(false))
      if (day < now) return
      setSelected(null)
      setStart(day)
      return
    }
    if (end || day <= start) {
      // restart the selection
      setEnd(null)
      if (hit || day < now) return (setStart(null), hit && setSelected(hit))
      setStart(day)
      return
    }
    setEnd(day)
  }

  async function save() {
    if (!draft || clash) return
    setBusy(true)
    const r = await api('/admin/bookings', { method: 'POST', body: JSON.stringify({ ...draft, note }) }, token).catch(() => null)
    setBusy(false)
    if (r?.status === 401) return onExpired()
    if (r?.ok) {
      setMessage({ kind: 'ok', text: `Gespeichert: ${long(draft.start)} bis ${long(draft.end)} ist jetzt belegt.` })
      reset()
      load()
    } else
      setMessage({
        kind: 'error',
        text: r?.error === 'overlap' ? 'In diesem Zeitraum ist schon etwas eingetragen.' : 'Speichern hat nicht geklappt. Bitte noch einmal versuchen.',
      })
  }

  async function remove(b: Booking) {
    setBusy(true)
    const r = await api(`/admin/bookings/${b.id}`, { method: 'DELETE' }, token).catch(() => null)
    setBusy(false)
    if (r?.status === 401) return onExpired()
    if (r?.ok) {
      setMessage({ kind: 'ok', text: `Gelöscht: ${long(b.start)} bis ${long(b.end)} ist wieder frei.` })
      reset()
      load()
    } else setMessage({ kind: 'error', text: 'Löschen hat nicht geklappt. Bitte noch einmal versuchen.' })
  }

  const dayClass = (day: string) => {
    const hit = at(day)
    const inDraft = start && (end ? day >= start && day < end : day === start)
    if (inDraft) return DRAFT
    if (selected && covers(selected, day)) return SELECTED
    if (hit && hit.source !== 'manuell' && dayKind((d) => !!at(d), day) === 'busy') return PORTAL_BUSY
    if (!hit && day < now) return DAY.past
    const kind = dayKind((d) => !!at(d), day)
    return kind === 'free' ? `${DAY.free} hover:bg-[#166534]` : DAY[kind]
  }
  const dayLabel = (day: string) => {
    const hit = at(day)
    if (hit) return `${hit.start === day && !at(addDays(day, -1)) ? 'Anreisetag, ' : ''}belegt (${PORTAL[hit.source]})`
    return at(addDays(day, -1)) ? 'Abreisetag, frei für die nächste Anreise' : 'frei'
  }

  const upcoming = bookings.filter((b) => b.end > now)
  const nav = 'inline-flex size-12 items-center justify-center rounded-md border border-line bg-paper text-ink hover:border-moss disabled:opacity-40'
  const first = { y: Number(now.slice(0, 4)), m: Number(now.slice(5, 7)) - 1 }
  const atFirst = ym.y === first.y && ym.m === first.m

  return (
    <div className="space-y-8">
      <section className="rounded-lg border border-line bg-paper p-4 sm:p-6">
        <h1 className="font-display text-3xl text-ink">Belegung</h1>
        <p className="mt-2 text-lg text-ink-soft">
          {start && !end
            ? 'Jetzt den Abreisetag antippen.'
            : 'Zum Eintragen erst den Anreisetag, dann den Abreisetag antippen. Zum Löschen einen belegten Tag antippen.'}
        </p>

        <div className="mt-5 flex items-center justify-between">
          <button type="button" className={nav} onClick={() => setYm((v) => shiftMonth(v, -1))} disabled={atFirst} aria-label="Vorheriger Monat">
            <ChevronLeft className="size-6" aria-hidden />
          </button>
          <button type="button" className={nav} onClick={() => setYm((v) => shiftMonth(v, 1))} aria-label="Nächster Monat">
            <ChevronRight className="size-6" aria-hidden />
          </button>
        </div>
        <div className={`mt-2 ${state ? '' : 'opacity-50'}`}>
          <MonthGrid y={ym.y} m={ym.m} locale="de-DE" size="lg" dayClass={dayClass} dayLabel={state ? dayLabel : undefined} onDay={onDay} />
        </div>
        <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm text-ink-soft">
          <Legend className={DAY.free} text="frei" />
          <Legend className={DAY.busy} text="belegt (selbst eingetragen)" />
          <Legend className={PORTAL_BUSY} text="belegt (über ein Portal)" />
          <Legend className={DAY.half} text="An- oder Abreisetag" />
          <Legend className={DRAFT} text="neuer Eintrag (noch nicht gespeichert)" />
        </div>
        {loadError && (
          <p role="alert" className="mt-4 text-base text-[#8a2f1d]">
            Die Belegung konnte nicht geladen werden.{' '}
            <button type="button" onClick={load} className="underline underline-offset-4">
              Noch einmal versuchen
            </button>
          </p>
        )}
      </section>

      <div aria-live="polite">
        {message && (
          <p className={`rounded-lg border p-4 text-lg ${message.kind === 'ok' ? 'border-sage bg-sage-light text-ink' : 'border-[#d9a99b] bg-[#f7e6e0] text-[#8a2f1d]'}`}>
            {message.text}
          </p>
        )}

        {start && (
          <section className="rounded-lg border-2 border-moss bg-paper p-4 sm:p-6">
            <h2 className="font-display text-2xl text-ink">Neuer Eintrag</h2>
            <dl className="mt-3 grid gap-1 text-lg text-ink">
              <div>
                <dt className="inline text-ink-soft">Anreise: </dt>
                <dd className="inline">{long(start)}</dd>
              </div>
              <div>
                <dt className="inline text-ink-soft">Abreise: </dt>
                <dd className="inline">{end ? `${long(end)} (${nightsText(nights({ start, end }))})` : 'bitte im Kalender antippen'}</dd>
              </div>
            </dl>
            {end && !clash && (
              <p className="mt-2 text-base text-ink-soft">Am Abreisetag kann der nächste Gast wieder anreisen.</p>
            )}
            {clash && (
              <p role="alert" className="mt-3 text-base text-[#8a2f1d]">
                In diesem Zeitraum ist schon etwas eingetragen. Bitte einen anderen Zeitraum wählen.
              </p>
            )}
            {end && !clash && (
              <label className="mt-4 block text-base font-medium text-ink">
                Notiz (freiwillig, nur für Sie sichtbar)
                <textarea value={note} maxLength={500} rows={2} onChange={(e) => setNote(e.target.value)} className={field} />
              </label>
            )}
            <div className="mt-5 flex flex-col gap-3 sm:flex-row">
              {end && !clash && (
                <button type="button" onClick={save} disabled={busy} className={btnPrimary}>
                  {busy ? 'Wird gespeichert …' : 'Als belegt speichern'}
                </button>
              )}
              <button type="button" onClick={reset} className={btnSecondary}>
                Abbrechen
              </button>
            </div>
          </section>
        )}

        {selected && !start && (
          <section className="rounded-lg border-2 border-wood bg-paper p-4 sm:p-6">
            <h2 className="font-display text-2xl text-ink">{long(selected.start)} bis {long(selected.end)}</h2>
            <p className="mt-2 text-lg text-ink-soft">
              {nightsText(nights(selected))} · {PORTAL[selected.source]}
            </p>
            {selected.note && <p className="mt-2 text-lg whitespace-pre-line text-ink">Notiz: {selected.note}</p>}
            {selected.source === 'manuell' ? (
              <div className="mt-5 flex flex-col gap-3 sm:flex-row">
                {confirmDelete ? (
                  <>
                    <button type="button" onClick={() => remove(selected)} disabled={busy} className={`${btn} bg-[#8a2f1d] text-white hover:bg-[#6f2416]`}>
                      {busy ? 'Wird gelöscht …' : 'Ja, wirklich löschen'}
                    </button>
                    <button type="button" onClick={() => setConfirmDelete(false)} className={btnSecondary}>
                      Nein, behalten
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" onClick={() => setConfirmDelete(true)} className={btnSecondary}>
                      Eintrag löschen
                    </button>
                    <button type="button" onClick={reset} className={btnSecondary}>
                      Schließen
                    </button>
                  </>
                )}
              </div>
            ) : (
              <>
                <p className="mt-3 flex items-start gap-2 text-base text-ink-soft">
                  <Lock className="mt-1 size-4 shrink-0" aria-hidden />
                  Diese Buchung kommt automatisch von {PORTAL[selected.source]}. Ändern oder stornieren Sie sie bitte dort – hier wird sie dann von selbst angepasst.
                </p>
                <button type="button" onClick={reset} className={`${btnSecondary} mt-5`}>
                  Schließen
                </button>
              </>
            )}
          </section>
        )}
      </div>

      <section className="rounded-lg border border-line bg-paper p-4 sm:p-6">
        <h2 className="font-display text-2xl text-ink">Kommende Belegungen</h2>
        {upcoming.length === 0 ? (
          <p className="mt-3 text-lg text-ink-soft">{state ? 'Noch nichts eingetragen.' : 'Wird geladen …'}</p>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {upcoming.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  onClick={() => (setStart(null), setEnd(null), setSelected(b), setConfirmDelete(false), setYm({ y: Number(b.start.slice(0, 4)), m: Number(b.start.slice(5, 7)) - 1 }))}
                  className="flex w-full items-center justify-between gap-3 py-3 text-left hover:bg-cream"
                >
                  <span>
                    <span className="block text-lg text-ink">
                      {formatDay(b.start, 'de-DE', { day: 'numeric', month: 'short' })} – {formatDay(b.end, 'de-DE', { day: 'numeric', month: 'short', year: 'numeric' })}
                    </span>
                    <span className="block text-sm text-ink-soft">
                      {nightsText(nights(b))} · {PORTAL[b.source]}
                      {b.note ? ` · ${b.note}` : ''}
                    </span>
                  </span>
                  {b.source !== 'manuell' && <Lock className="size-4 shrink-0 text-ink-soft" aria-label="schreibgeschützt" />}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {state && (
        <details className="rounded-lg border border-line bg-paper p-4 sm:p-6">
          <summary className="cursor-pointer font-display text-xl text-ink">Verbindung zu Booking.com und Traum-Ferienwohnungen</summary>
          <div className="mt-4 space-y-6 text-base text-ink-soft">
            {(['booking', 'traumferienwohnung'] as const).map((p) => {
              const st = state.imports[p]
              return (
                <div key={p}>
                  <h3 className="text-lg font-medium text-ink">{PORTAL[p]}</h3>
                  <p className="mt-1">
                    Abgleich:{' '}
                    {!st.configured
                      ? 'noch nicht eingerichtet'
                      : st.held
                        ? 'Kalender des Portals ist gerade leer – die bisherigen Buchungen bleiben vorerst belegt'
                        : st.ok === false
                        ? `zuletzt fehlgeschlagen (${st.lastRun ? new Date(st.lastRun).toLocaleString('de-DE') : '–'})`
                        : st.lastRun
                          ? `zuletzt ${new Date(st.lastRun).toLocaleString('de-DE')}, ${st.count ?? 0} Buchungen`
                          : 'wartet auf den ersten Abgleich'}
                  </p>
                  <p className="mt-2">Diese Adresse im Portal als Kalender-Import eintragen:</p>
                  <CopyField value={state.exportUrls[p]} />
                </div>
              )
            })}
          </div>
        </details>
      )}
    </div>
  )
}

const DRAFT = 'bg-[#1d4ed8] text-white font-semibold'
const SELECTED = 'bg-[#7f1d1d] text-white font-semibold ring-4 ring-inset ring-[#fbbf24]'
const PORTAL_BUSY = 'bg-[repeating-linear-gradient(135deg,#b91c1c_0_6px,#7f1d1d_6px_12px)] text-white font-semibold'

function Legend({ className, text }: { className: string; text: string }) {
  return (
    <span className="flex items-center gap-2">
      <span className={`size-5 shrink-0 rounded ${className}`} aria-hidden />
      {text}
    </span>
  )
}

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="mt-2 flex flex-col gap-2 sm:flex-row">
      <input readOnly value={value} onFocus={(e) => e.target.select()} className={`${field} mt-0 text-sm`} aria-label="Kalender-Adresse" />
      <button
        type="button"
        className={btnSecondary}
        onClick={() => navigator.clipboard?.writeText(value).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)))}
      >
        {copied ? 'Kopiert' : 'Kopieren'}
      </button>
    </div>
  )
}
