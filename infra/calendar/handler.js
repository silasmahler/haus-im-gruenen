'use strict';
// Occupancy calendar for haus-im-gruenen.com (Lambda Function URL + EventBridge schedule).
// See infra/README.md for routes, configuration and the echo rule of the iCal export.
const crypto = require('crypto');

// Each portal gets everything except its own bookings, so nothing is echoed back.
const EXPORT_SOURCES = { booking: ['manuell', 'traumferienwohnung'], traumferienwohnung: ['manuell', 'booking'] };
const FEEDS = { booking: 'FEED_BOOKING', traumferienwohnung: 'FEED_TRAUMFERIENWOHNUNG' };
const OWN_UID = '@haus-im-gruenen.com';
const DAY = 86400000;

// ---------- pure helpers (tested in calendar.test.mjs) ----------
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const overlaps = (a, b) => a.start < b.end && b.start < a.end;

function icsDate(v) {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(v || '');
  if (!m) return null;
  const d = `${m[1]}-${m[2]}-${m[3]}`;
  return isDate(d) ? d : null;
}

// Minimal RFC 5545 reader: VEVENT start/end dates and UID; summaries/names are deliberately ignored.
function parseIcs(text) {
  const lines = String(text).replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const events = [];
  let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') {
      if (cur && cur.start && cur.status !== 'CANCELLED') {
        if (!cur.end || cur.end <= cur.start) cur.end = addDays(cur.start, 1);
        events.push({ uid: cur.uid || '', start: cur.start, end: cur.end });
      }
      cur = null;
      continue;
    }
    if (!cur) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const name = line.slice(0, i).split(';')[0].toUpperCase();
    const val = line.slice(i + 1).trim();
    if (name === 'DTSTART') cur.start = icsDate(val);
    else if (name === 'DTEND') cur.end = icsDate(val);
    else if (name === 'UID') cur.uid = val;
    else if (name === 'STATUS') cur.status = val.toUpperCase();
  }
  return events;
}

// Events of `source` to store: no own UIDs and no exact copies of what we exported to that portal.
function importable(source, events, existing, now = today()) {
  const exported = existing.filter((b) => b.source !== source);
  const seen = new Set();
  const out = [];
  for (const e of events) {
    if (e.uid.endsWith(OWN_UID)) continue;
    if (e.end < addDays(now, -60)) continue;
    if (exported.some((b) => b.start === e.start && b.end === e.end)) continue;
    const id = source + '-' + sha(e.uid + '|' + e.start + '|' + e.end).slice(0, 20);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, source, start: e.start, end: e.end });
  }
  return out;
}

function mergeRanges(bookings, from, to) {
  const r = bookings
    .filter((b) => b.end > from && b.start < to)
    .map((b) => [b.start, b.end])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const out = [];
  for (const x of r) {
    const last = out[out.length - 1];
    if (last && x[0] <= last[1]) { if (x[1] > last[1]) last[1] = x[1]; } else out.push([x[0], x[1]]);
  }
  return out.map(([start, end]) => ({ start, end }));
}

function toIcs(bookings, stamp = new Date()) {
  const ds = (d) => d.replace(/-/g, '');
  const ts = stamp.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Haus im Gruenen//Belegung//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Haus im Grünen – Belegung'];
  for (const b of bookings) {
    lines.push('BEGIN:VEVENT', `UID:${b.id}${OWN_UID}`, `DTSTAMP:${ts}`, `DTSTART;VALUE=DATE:${ds(b.start)}`, `DTEND;VALUE=DATE:${ds(b.end)}`, 'SUMMARY:Belegt', 'TRANSP:OPAQUE', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const allowlist = () => (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

// ---------- AWS ----------
let ddb, lib, sesClient, SendEmailCommand;
function db() {
  if (!ddb) {
    const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
    lib = require('@aws-sdk/lib-dynamodb');
    ddb = lib.DynamoDBDocumentClient.from(new DynamoDBClient({}));
  }
  return ddb;
}
const T = () => process.env.TABLE;
const get = async (pk, sk) => (await db().send(new lib.GetCommand({ TableName: T(), Key: { pk, sk } }))).Item;
const put = (Item) => db().send(new lib.PutCommand({ TableName: T(), Item }));
const del = (pk, sk) => db().send(new lib.DeleteCommand({ TableName: T(), Key: { pk, sk } }));
async function query(pk) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const r = await db().send(new lib.QueryCommand({ TableName: T(), KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': pk }, ExclusiveStartKey }));
    items.push(...r.Items);
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}
const bookings = async () => (await query('BOOKING')).map((i) => ({ id: i.sk, source: i.source, start: i.start, end: i.end, note: i.note || '' }));

async function deliverCode(email, code) {
  if (process.env.LOGIN_DELIVERY !== 'ses') {
    console.log(`LOGIN-CODE (Testmodus, keine Mail) für ${email}: ${code}`);
    return;
  }
  if (!sesClient) {
    const m = require('@aws-sdk/client-sesv2');
    sesClient = new m.SESv2Client({});
    SendEmailCommand = m.SendEmailCommand;
  }
  await sesClient.send(new SendEmailCommand({
    FromEmailAddress: `=?UTF-8?B?${Buffer.from('Haus im Grünen').toString('base64')}?= <${process.env.FROM}>`,
    Destination: { ToAddresses: [email] },
    Content: { Simple: {
      Subject: { Data: `Ihr Anmeldecode: ${code}`, Charset: 'UTF-8' },
      Body: { Text: { Data: `Ihr Anmeldecode für die Belegungsverwaltung von Haus im Grünen:\n\n${code}\n\nDer Code gilt 10 Minuten. Wenn Sie sich nicht anmelden wollten, können Sie diese Mail ignorieren.`, Charset: 'UTF-8' } },
    } },
  }));
}

// ---------- HTTP ----------
const res = (statusCode, body, headers = {}) => ({ statusCode, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }, body: JSON.stringify(body) });
const bad = (error, code = 400) => res(code, { ok: false, error });

async function session(event) {
  const m = /^Bearer\s+(\S+)$/i.exec(event.headers?.authorization || '');
  if (!m) return null;
  const s = await get('SESSION#' + sha(m[1]), '-');
  return s && s.ttl > Date.now() / 1000 ? s : null;
}

async function requestCode(b) {
  const email = String(b.email || '').trim().toLowerCase();
  if (!email || email.length > 200) return bad('invalid:email');
  if (allowlist().includes(email)) {
    const prev = await get('CODE#' + email, '-');
    if (!prev || prev.created < Date.now() - 60000) {
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      await put({ pk: 'CODE#' + email, sk: '-', hash: sha(email + '|' + code), attempts: 0, created: Date.now(), ttl: Math.floor(Date.now() / 1000) + 600 });
      await deliverCode(email, code);
    }
  } else console.log('login code requested for address not on allowlist');
  return res(200, { ok: true }); // same answer either way
}

async function verifyCode(b) {
  const email = String(b.email || '').trim().toLowerCase();
  const code = String(b.code || '').replace(/\s/g, '');
  const c = email && (await get('CODE#' + email, '-'));
  if (!c || c.ttl < Date.now() / 1000 || c.attempts >= 5) return bad('invalid_code', 401);
  if (!safeEqual(c.hash, sha(email + '|' + code))) {
    await put({ ...c, attempts: c.attempts + 1 });
    return bad('invalid_code', 401);
  }
  await del('CODE#' + email, '-');
  const token = crypto.randomBytes(32).toString('base64url');
  await put({ pk: 'SESSION#' + sha(token), sk: '-', email, ttl: Math.floor(Date.now() / 1000) + 30 * 86400 });
  return res(200, { ok: true, token });
}

async function adminState(event) {
  const imports = {};
  for (const s of Object.keys(FEEDS)) {
    const st = await get('IMPORT', s);
    imports[s] = { configured: !!process.env[FEEDS[s]], lastRun: st?.lastRun || null, ok: st?.ok ?? null, count: st?.count ?? null };
  }
  const base = 'https://' + event.requestContext.domainName;
  const exportUrls = Object.fromEntries(Object.keys(EXPORT_SOURCES).map((p) => [p, `${base}/ical/${process.env.EXPORT_TOKEN}/${p}.ics`]));
  const all = (await bookings()).filter((b) => b.end >= addDays(today(), -30)).sort((a, b) => (a.start < b.start ? -1 : 1));
  return res(200, { ok: true, bookings: all, imports, exportUrls });
}

async function addBooking(b) {
  const start = String(b.start || ''), end = String(b.end || '');
  const note = String(b.note ?? '').replace(/\r\n?/g, '\n').trim();
  if (!isDate(start) || !isDate(end) || end <= start) return bad('invalid:date');
  if (Date.parse(end) - Date.parse(start) > 366 * DAY) return bad('invalid:too_long');
  if (note.length > 500) return bad('too_long:note');
  const all = await bookings();
  if (all.length > 3000) return bad('too_many');
  if (all.some((x) => overlaps(x, { start, end }))) return bad('overlap', 409);
  const id = 'm-' + crypto.randomBytes(8).toString('hex');
  await put({ pk: 'BOOKING', sk: id, source: 'manuell', start, end, ...(note ? { note } : {}), created: new Date().toISOString() });
  return res(200, { ok: true, id });
}

async function removeBooking(id) {
  const item = await get('BOOKING', id);
  if (!item) return bad('not_found', 404);
  if (item.source !== 'manuell') return bad('read_only', 403);
  await del('BOOKING', id);
  return res(200, { ok: true });
}

async function runImport() {
  const result = {};
  for (const [source, envName] of Object.entries(FEEDS)) {
    const url = process.env[envName];
    if (!url) { result[source] = 'nicht konfiguriert'; continue; }
    const lastRun = new Date().toISOString();
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'haus-im-gruenen-calendar/1' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const text = await r.text();
      if (text.length > 2_000_000 || !text.includes('BEGIN:VCALENDAR')) throw new Error('kein gültiger iCal-Feed');
      const existing = await bookings();
      const wanted = importable(source, parseIcs(text), existing);
      const keep = new Set(wanted.map((w) => w.id));
      for (const old of existing.filter((x) => x.source === source && !keep.has(x.id))) await del('BOOKING', old.id);
      const have = new Map(existing.map((x) => [x.id, x]));
      for (const w of wanted) {
        if (!have.has(w.id)) await put({ pk: 'BOOKING', sk: w.id, source, start: w.start, end: w.end, created: lastRun });
      }
      await put({ pk: 'IMPORT', sk: source, lastRun, ok: true, count: wanted.length });
      result[source] = wanted.length;
    } catch (e) {
      console.error('import failed', source, e.message); // keep the last good data
      await put({ pk: 'IMPORT', sk: source, lastRun, ok: false, error: String(e.message).slice(0, 200) });
      result[source] = 'Fehler: ' + e.message;
    }
  }
  console.log('import', JSON.stringify(result));
  return result;
}

exports.handler = async (event) => {
  if (event.source === 'aws.events' || event.importNow) return runImport();
  const method = event.requestContext?.http?.method;
  const path = (event.rawPath || '/').replace(/\/+$/, '') || '/';

  if (method === 'GET' && path === '/belegung') {
    const ranges = mergeRanges(await bookings(), today(), addDays(today(), 550));
    return res(200, { ok: true, ranges }, { 'cache-control': 'public, max-age=120' });
  }
  const ical = /^\/ical\/([^/]+)\/(booking|traumferienwohnung)\.ics$/.exec(path);
  if (method === 'GET' && ical) {
    if (!process.env.EXPORT_TOKEN || !safeEqual(ical[1], process.env.EXPORT_TOKEN)) return { statusCode: 404, body: 'not found' };
    const from = addDays(today(), -30);
    const list = (await bookings()).filter((b) => EXPORT_SOURCES[ical[2]].includes(b.source) && b.end >= from).sort((a, b) => (a.start < b.start ? -1 : 1));
    return { statusCode: 200, headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store' }, body: toIcs(list) };
  }
  if (!['GET', 'POST', 'DELETE'].includes(method)) return bad('method', 405);

  let b = {};
  if (method === 'POST') {
    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '';
    if (raw.length > 4096) return bad('too_large', 413);
    try { b = JSON.parse(raw || '{}'); } catch { return bad('invalid_json'); }
    if (!b || typeof b !== 'object' || Array.isArray(b)) return bad('invalid_json');
  }
  if (method === 'POST' && path === '/login/code') return requestCode(b);
  if (method === 'POST' && path === '/login') return verifyCode(b);

  const s = await session(event);
  if (!s) return bad('unauthorized', 401);
  if (method === 'POST' && path === '/logout') {
    await del(s.pk, '-');
    return res(200, { ok: true });
  }
  if (method === 'GET' && path === '/admin') return adminState(event);
  if (method === 'POST' && path === '/admin/bookings') return addBooking(b);
  const m = /^\/admin\/bookings\/([\w-]{1,64})$/.exec(path);
  if (method === 'DELETE' && m) return removeBooking(m[1]);
  return bad('not_found', 404);
};

exports._test = { parseIcs, importable, mergeRanges, toIcs, addDays };
