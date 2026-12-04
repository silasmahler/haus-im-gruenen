// node --test infra/calendar/calendar.test.mjs
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

const handler = createRequire(import.meta.url)('./handler.js')
const { parseIcs, importable, planImport, mergeRanges, toIcs, useStore, limits } = handler._test

const feed = [
  'BEGIN:VCALENDAR',
  'BEGIN:VEVENT',
  'UID:abc@booking.com',
  'DTSTART;VALUE=DATE:20270310',
  'DTEND;VALUE=DATE:20270314',
  'SUMMARY:CLOSED - Not',
  ' available',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:x',
  'DTSTART:20270401T140000Z',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:c',
  'STATUS:CANCELLED',
  'DTSTART;VALUE=DATE:20270501',
  'DTEND;VALUE=DATE:20270503',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

test('parses dates, defaults a missing end to one night, skips cancelled events', () => {
  assert.deepEqual(parseIcs(feed), [
    { uid: 'abc@booking.com', start: '2027-03-10', end: '2027-03-14' },
    { uid: 'x', start: '2027-04-01', end: '2027-04-02' },
  ])
})

test('import drops our own exported events (no echo)', () => {
  const existing = [{ id: 'm-1', source: 'manuell', start: '2027-06-01', end: '2027-06-05' }]
  const events = [
    { uid: 'm-1@haus-im-gruenen.com', start: '2027-06-01', end: '2027-06-05' },
    { uid: 'blocked-by-portal', start: '2027-06-01', end: '2027-06-05' },
    { uid: 'real', start: '2027-07-01', end: '2027-07-04' },
  ]
  const out = importable('booking', events, existing, '2027-01-01')
  assert.equal(out.length, 1)
  assert.equal(out[0].start, '2027-07-01')
  assert.equal(out[0].source, 'booking')
})

test('public ranges are merged and carry no source or note', () => {
  const r = mergeRanges(
    [
      { start: '2027-01-05', end: '2027-01-08', source: 'manuell', note: 'privat' },
      { start: '2027-01-08', end: '2027-01-10', source: 'booking' },
      { start: '2027-02-01', end: '2027-02-02', source: 'manuell' },
    ],
    '2027-01-01',
    '2028-01-01',
  )
  assert.deepEqual(r, [
    { start: '2027-01-05', end: '2027-01-10' },
    { start: '2027-02-01', end: '2027-02-02' },
  ])
})

test('export uses own UIDs and never includes notes', () => {
  const ics = toIcs([{ id: 'm-1', start: '2027-06-01', end: '2027-06-05', note: 'Familie X' }])
  assert.match(ics, /UID:m-1@haus-im-gruenen\.com/)
  assert.match(ics, /DTEND;VALUE=DATE:20270605/)
  assert.doesNotMatch(ics, /Familie/)
  assert.deepEqual(parseIcs(ics), [{ uid: 'm-1@haus-im-gruenen.com', start: '2027-06-01', end: '2027-06-05' }])
})

// in-memory stand-in for DynamoDB/SNS so the import and login flows can run end to end
function memoryStore() {
  const items = new Map()
  const k = (pk, sk) => pk + '|' + sk
  const alerts = []
  return {
    items,
    alerts,
    get: async (pk, sk) => items.get(k(pk, sk)),
    put: async (it) => void items.set(k(it.pk, it.sk), JSON.parse(JSON.stringify(it))),
    del: async (pk, sk) => void items.delete(k(pk, sk)),
    query: async (pk) => [...items.values()].filter((i) => i.pk === pk),
    incr: async (pk, sk, ttl) => {
      const it = items.get(k(pk, sk)) || { pk, sk, n: 0, ttl }
      it.n++
      items.set(k(pk, sk), it)
      return it.n
    },
    alert: async (subject, text) => void alerts.push({ subject, text }),
  }
}

const icsWith = (...events) =>
  ['BEGIN:VCALENDAR', ...events.flatMap(([uid, s, e]) => ['BEGIN:VEVENT', `UID:${uid}`, `DTSTART;VALUE=DATE:${s}`, `DTEND;VALUE=DATE:${e}`, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n')

async function runImportWith(store, body) {
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => (body instanceof Error ? Promise.reject(body) : new Response(body))
  try {
    return await handler.handler({ importNow: true })
  } finally {
    globalThis.fetch = realFetch
  }
}

const bookingIds = (store) => [...store.items.values()].filter((i) => i.pk === 'BOOKING').map((i) => i.sk)

test('planImport keeps stored bookings while a feed is suddenly empty', () => {
  const stored = [{ id: 'booking-x', start: '2099-01-01', end: '2099-01-05' }]
  let prev = {}
  for (let run = 1; run < limits.EMPTY_RUNS_BEFORE_DELETE; run++) {
    const p = planImport([], stored, prev)
    assert.deepEqual(p.toDelete, [])
    assert.equal(p.held, true)
    assert.equal(p.emptyRuns, run)
    prev = p
  }
  const last = planImport([], stored, prev)
  assert.deepEqual(last.toDelete, stored)
  assert.equal(last.released, true)
  // an empty feed with nothing stored is simply normal
  assert.deepEqual(planImport([], [], {}), { toDelete: [], toAdd: [], emptyRuns: 0, held: false })
})

test('import: empty feed holds bookings, deletes after repeated empty runs, one alert per incident', async () => {
  process.env.FEED_BOOKING = 'https://example.invalid/booking.ics'
  delete process.env.FEED_TRAUMFERIENWOHNUNG
  const store = memoryStore()
  useStore(store)
  const full = icsWith(['a@booking.com', '20990301', '20990305'], ['b@booking.com', '20990310', '20990312'])

  await runImportWith(store, full)
  assert.equal(bookingIds(store).length, 2)
  assert.equal(store.alerts.length, 0)

  for (let run = 1; run < limits.EMPTY_RUNS_BEFORE_DELETE; run++) {
    await runImportWith(store, icsWith())
    assert.equal(bookingIds(store).length, 2, `still booked after empty run ${run}`)
  }
  assert.equal(store.alerts.length, 1, 'exactly one mail while held')
  assert.match(store.alerts[0].text, /plötzlich leer/)
  assert.equal(store.items.get('IMPORT|booking').held, true)

  await runImportWith(store, icsWith())
  assert.equal(bookingIds(store).length, 0, 'released after the 4th empty run')
  assert.equal(store.alerts.length, 1, 'no second mail for the same incident')

  // feed comes back: flag resets, a later incident mails again
  await runImportWith(store, full)
  assert.equal(bookingIds(store).length, 2)
  assert.equal(store.items.get('IMPORT|booking').alerted, false)
  await runImportWith(store, icsWith())
  assert.equal(store.alerts.length, 2)

  // an empty feed that briefly recovers resets the counter
  const s2 = memoryStore()
  useStore(s2)
  await runImportWith(s2, full)
  await runImportWith(s2, icsWith())
  await runImportWith(s2, icsWith())
  await runImportWith(s2, full)
  await runImportWith(s2, icsWith())
  assert.equal(bookingIds(s2).length, 2)
  assert.equal(s2.items.get('IMPORT|booking').emptyRuns, 1)
})

test('import: repeated fetch failures keep data and mail once', async () => {
  process.env.FEED_BOOKING = 'https://example.invalid/booking.ics'
  const store = memoryStore()
  useStore(store)
  await runImportWith(store, icsWith(['a@booking.com', '20990301', '20990305']))
  for (let i = 0; i < 12; i++) await runImportWith(store, new Error('timeout'))
  assert.equal(bookingIds(store).length, 1)
  assert.equal(store.alerts.length, 1)
  assert.match(store.alerts[0].text, /nicht laden/)
  delete process.env.FEED_BOOKING
})

const call = (path, body) =>
  handler.handler({ rawPath: path, requestContext: { http: { method: 'POST' }, domainName: 'x' }, body: JSON.stringify(body) })

test('login: code requests are capped per address and hour', async () => {
  process.env.ADMIN_EMAILS = 'susanne@example.org'
  process.env.LOGIN_DELIVERY = 'log'
  const store = memoryStore()
  useStore(store)
  const log = console.log
  console.log = () => {}
  const realNow = Date.now
  let now = Date.parse('2030-01-01T10:00:01Z')
  Date.now = () => now
  try {
    for (let i = 0; i < limits.CODE_REQUESTS_PER_HOUR; i++) {
      assert.equal((await call('/login/code', { email: 'susanne@example.org' })).statusCode, 200)
      now += 61000
    }
    assert.equal((await call('/login/code', { email: 'susanne@example.org' })).statusCode, 429)
    // unknown addresses are limited the same way (no allowlist oracle)
    for (let i = 0; i < limits.CODE_REQUESTS_PER_HOUR; i++) assert.equal((await call('/login/code', { email: 'x@example.org' })).statusCode, 200)
    assert.equal((await call('/login/code', { email: 'x@example.org' })).statusCode, 429)
  } finally {
    Date.now = realNow
    console.log = log
  }
})

test('login: failed attempts are capped per address and hour, even with a correct code', async () => {
  process.env.ADMIN_EMAILS = 'susanne@example.org'
  process.env.LOGIN_DELIVERY = 'log'
  const store = memoryStore()
  useStore(store)
  const log = console.log
  let code
  console.log = (...a) => {
    const m = /\b(\d{6})\b/.exec(a.join(' '))
    if (m) code = m[1]
  }
  const realNow = Date.now
  let now = Date.parse('2030-01-01T10:00:01Z')
  Date.now = () => now
  try {
    let fails = 0
    while (fails < limits.FAILED_LOGINS_PER_HOUR) {
      await call('/login/code', { email: 'susanne@example.org' })
      now += 61000
      for (let i = 0; i < 5 && fails < limits.FAILED_LOGINS_PER_HOUR; i++, fails++) {
        assert.equal((await call('/login', { email: 'susanne@example.org', code: code === '000000' ? '111111' : '000000' })).statusCode, 401)
      }
    }
    // the 11th try is blocked, even when the code would be right
    now += 61000
    store.items.delete('RATE#code#susanne@example.org|' + new Date(now).toISOString().slice(0, 13))
    await call('/login/code', { email: 'susanne@example.org' })
    assert.equal((await call('/login', { email: 'susanne@example.org', code })).statusCode, 429)
    // next hour it works again
    now += 3600000
    await call('/login/code', { email: 'susanne@example.org' })
    const ok = await call('/login', { email: 'susanne@example.org', code })
    assert.equal(ok.statusCode, 200)
  } finally {
    Date.now = realNow
    console.log = log
  }
})
