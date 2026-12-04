// node --test infra/calendar/calendar.test.mjs
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

const { parseIcs, importable, mergeRanges, toIcs } = createRequire(import.meta.url)('./handler.js')._test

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
