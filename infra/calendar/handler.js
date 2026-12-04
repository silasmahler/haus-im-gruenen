'use strict';
// Occupancy calendar for haus-im-gruenen.com (Lambda Function URL + EventBridge schedule).
// See infra/README.md for routes, configuration and the echo rule of the iCal export.
const crypto = require('crypto');

// Each portal gets everything except its own bookings, so nothing is echoed back.
const EXPORT_SOURCES = { booking: ['manuell', 'traumferienwohnung'], traumferienwohnung: ['manuell', 'booking'] };
const FEEDS = { booking: 'FEED_BOOKING', traumferienwohnung: 'FEED_TRAUMFERIENWOHNUNG' };
const OWN_UID = '@haus-im-gruenen.com';
const DAY = 86400000;
const EMPTY_RUNS_BEFORE_DELETE = 4; // a feed must be empty this many runs in a row (~1 h) before its bookings are released
const FAIL_RUNS_BEFORE_ALERT = 8; // ~2 h of failed imports before Silas gets a mail
const CODE_REQUESTS_PER_HOUR = 5;
const FAILED_LOGINS_PER_HOUR = 10;
const SESSION_DAYS = 30;
const PUBLIC_CACHE_MS = 60000;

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

// Decides what one successful feed fetch changes. A feed that suddenly has no events while we still store
// bookings from it is treated as a possible portal outage: keep everything until it stays empty long enough.
function planImport(wanted, stored, prev = {}) {
  if (wanted.length === 0 && stored.length > 0) {
    const emptyRuns = (prev.emptyRuns || 0) + 1;
    if (emptyRuns < EMPTY_RUNS_BEFORE_DELETE) return { toDelete: [], toAdd: [], emptyRuns, held: true };
    return { toDelete: stored, toAdd: [], emptyRuns: 0, held: false, released: true };
  }
  const keep = new Set(wanted.map((w) => w.id));
  const have = new Set(stored.map((x) => x.id));
  return { toDelete: stored.filter((x) => !keep.has(x.id)), toAdd: wanted.filter((w) => !have.has(w.id)), emptyRuns: 0, held: false };
}

// One mail per incident: send when a problem starts, stay quiet until the feed is healthy again.
function alertDecision(prev = {}, next) {
  const problem = next.held || next.released || (next.failRuns || 0) >= FAIL_RUNS_BEFORE_ALERT;
  return { send: problem && !prev.alerted, alerted: problem ? true : false };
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
let store = {
  get: async (pk, sk) => (await db().send(new lib.GetCommand({ TableName: T(), Key: { pk, sk } }))).Item,
  put: (Item) => db().send(new lib.PutCommand({ TableName: T(), Item })),
  del: (pk, sk) => db().send(new lib.DeleteCommand({ TableName: T(), Key: { pk, sk } })),
  async query(pk) {
    const items = [];
    let ExclusiveStartKey;
    do {
      const r = await db().send(new lib.QueryCommand({ TableName: T(), KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': pk }, ExclusiveStartKey }));
      items.push(...r.Items);
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
  },
  // atomic counter with expiry; returns the new value
  async incr(pk, sk, ttl) {
    const r = await db().send(new lib.UpdateCommand({ TableName: T(), Key: { pk, sk }, UpdateExpression: 'ADD n :one SET #t = if_not_exists(#t, :ttl)', ExpressionAttributeNames: { '#t': 'ttl' }, ExpressionAttributeValues: { ':one': 1, ':ttl': ttl }, ReturnValues: 'UPDATED_NEW' }));
    return r.Attributes.n;
  },
  async alert(subject, text) {
    if (!process.env.ALERT_TOPIC) return console.log('ALERT (kein Topic):', subject);
    const { SNSClient, PublishCommand } = require('@aws-sdk/client-sns');
    await new SNSClient({}).send(new PublishCommand({ TopicArn: process.env.ALERT_TOPIC, Subject: subject, Message: text }));
  },
};
const get = (pk, sk) => store.get(pk, sk);
const put = (Item) => store.put(Item);
const del = (pk, sk) => store.del(pk, sk);
const query = (pk) => store.query(pk);
const hourBucket = () => new Date(Date.now()).toISOString().slice(0, 13);
const hourTtl = () => Math.floor(Date.now() / 1000) + 7200;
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
  const now = Date.now() / 1000;
  if (!s || s.ttl <= now) return null;
  // sliding expiry, written at most once a day
  if (s.ttl < now + (SESSION_DAYS - 1) * 86400) await put({ ...s, ttl: Math.floor(now) + SESSION_DAYS * 86400 });
  return s;
}

async function requestCode(b) {
  const email = String(b.email || '').trim().toLowerCase();
  if (!email || email.length > 200) return bad('invalid:email');
  // counted for every address, so the answer does not reveal who is on the allowlist
  if ((await store.incr('RATE#code#' + email, hourBucket(), hourTtl())) > CODE_REQUESTS_PER_HOUR) return bad('rate_limited', 429);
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
  if (!email || email.length > 200) return bad('invalid_code', 401);
  const failKey = ['RATE#fail#' + email, hourBucket()];
  if (((await get(...failKey))?.n || 0) >= FAILED_LOGINS_PER_HOUR) return bad('rate_limited', 429);
  const c = await get('CODE#' + email, '-');
  const fail = async () => {
    await store.incr(...failKey, hourTtl());
    return bad('invalid_code', 401);
  };
  if (!c || c.ttl < Date.now() / 1000 || c.attempts >= 5) return fail();
  if (!safeEqual(c.hash, sha(email + '|' + code))) {
    await put({ ...c, attempts: c.attempts + 1 });
    return fail();
  }
  await del('CODE#' + email, '-');
  const token = crypto.randomBytes(32).toString('base64url');
  await put({ pk: 'SESSION#' + sha(token), sk: '-', email, ttl: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400 });
  return res(200, { ok: true, token });
}

async function adminState(event) {
  const imports = {};
  for (const s of Object.keys(FEEDS)) {
    const st = await get('IMPORT', s);
    imports[s] = { configured: !!process.env[FEEDS[s]], lastRun: st?.lastRun || null, ok: st?.ok ?? null, count: st?.count ?? null, held: !!st?.held };
  }
  // export URLs live on the public function, not on this admin one
  const base = (process.env.PUBLIC_URL || 'https://' + event.requestContext.domainName).replace(/\/$/, '');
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

const PORTAL_NAME = { booking: 'Booking.com', traumferienwohnung: 'Traum-Ferienwohnungen' };

async function runImport() {
  const result = {};
  for (const [source, envName] of Object.entries(FEEDS)) {
    const url = process.env[envName];
    if (!url) { result[source] = 'nicht konfiguriert'; continue; }
    const lastRun = new Date().toISOString();
    const prev = (await get('IMPORT', source)) || {};
    let next;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'haus-im-gruenen-calendar/1' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const text = await r.text();
      if (text.length > 2_000_000 || !text.includes('BEGIN:VCALENDAR')) throw new Error('kein gültiger iCal-Feed');
      const existing = await bookings();
      const wanted = importable(source, parseIcs(text), existing);
      const plan = planImport(wanted, existing.filter((x) => x.source === source), prev);
      for (const old of plan.toDelete) await del('BOOKING', old.id);
      for (const w of plan.toAdd) await put({ pk: 'BOOKING', sk: w.id, source, start: w.start, end: w.end, created: lastRun });
      next = { lastRun, ok: true, count: wanted.length, failRuns: 0, emptyRuns: plan.emptyRuns, held: plan.held, released: !!plan.released };
      result[source] = plan.held ? `leer (Lauf ${plan.emptyRuns}), Buchungen bleiben vorerst` : plan.released ? 'leer, Buchungen freigegeben' : wanted.length;
    } catch (e) {
      console.error('import failed', source, e.message); // keep the last good data
      next = { lastRun, ok: false, error: String(e.message).slice(0, 200), count: prev.count, failRuns: (prev.failRuns || 0) + 1, emptyRuns: prev.emptyRuns || 0, held: !!prev.held };
      result[source] = 'Fehler: ' + e.message;
    }
    const alert = alertDecision(prev, next);
    if (alert.send) {
      const name = PORTAL_NAME[source];
      const why = next.held
        ? `Der Kalender von ${name} ist plötzlich leer, obwohl noch Buchungen von dort gespeichert sind. Sie bleiben vorerst belegt und werden erst freigegeben, wenn der Kalender ${EMPTY_RUNS_BEFORE_DELETE} Abrufe hintereinander (etwa eine Stunde) leer bleibt.`
        : next.released
          ? `Der Kalender von ${name} war ${EMPTY_RUNS_BEFORE_DELETE} Abrufe hintereinander leer. Die Buchungen von dort sind jetzt freigegeben.`
          : `Der Kalender von ${name} lässt sich seit ${next.failRuns} Abrufen (etwa ${Math.round(next.failRuns / 4)} Stunden) nicht laden. Letzter Fehler: ${next.error}. Die zuletzt geladenen Buchungen bleiben bestehen.`;
      try {
        await store.alert(`Belegungskalender: Problem mit ${name}`, `${why}\n\nBitte prüfen, ob die Kalender-Adresse noch stimmt und das Inserat aktiv ist.\nEs kommt keine weitere Mail, bis der Abruf wieder normal funktioniert.\n\nVerwaltung: https://vorschau.haus-im-gruenen.com/verwaltung`);
      } catch (e) {
        console.error('alert failed', e.message);
        alert.alerted = !!prev.alerted; // retry on the next run
      }
    }
    await put({ pk: 'IMPORT', sk: source, ...next, released: undefined, alerted: alert.alerted });
  }
  console.log('import', JSON.stringify(result));
  return result;
}

let publicCache = { at: 0, ranges: null };

exports.handler = async (event) => {
  const isAdmin = process.env.ROLE !== 'public';
  if (event.source === 'aws.events' || event.importNow) return isAdmin ? runImport() : null;
  const method = event.requestContext?.http?.method;
  const path = (event.rawPath || '/').replace(/\/+$/, '') || '/';

  if (method === 'GET' && path === '/belegung') {
    if (!publicCache.ranges || Date.now() - publicCache.at > PUBLIC_CACHE_MS) {
      publicCache = { at: Date.now(), ranges: mergeRanges(await bookings(), today(), addDays(today(), 550)) };
    }
    return res(200, { ok: true, ranges: publicCache.ranges }, { 'cache-control': 'public, max-age=120' });
  }
  const ical = /^\/ical\/([^/]+)\/(booking|traumferienwohnung)\.ics$/.exec(path);
  if (method === 'GET' && ical) {
    if (!process.env.EXPORT_TOKEN || !safeEqual(ical[1], process.env.EXPORT_TOKEN)) return { statusCode: 404, body: 'not found' };
    const from = addDays(today(), -30);
    const list = (await bookings()).filter((b) => EXPORT_SOURCES[ical[2]].includes(b.source) && b.end >= from).sort((a, b) => (a.start < b.start ? -1 : 1));
    return { statusCode: 200, headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store' }, body: toIcs(list) };
  }
  // public function: only /belegung and the .ics export; login and admin run on their own function
  if (!isAdmin) return bad('not_found', 404);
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

exports._test = { parseIcs, importable, planImport, alertDecision, mergeRanges, toIcs, addDays, useStore: (s) => (store = s), limits: { EMPTY_RUNS_BEFORE_DELETE, CODE_REQUESTS_PER_HOUR, FAILED_LOGINS_PER_HOUR } };
