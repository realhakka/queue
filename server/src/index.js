import { DurableObject } from 'cloudflare:workers';
import { newVapid, validSub, sendPush } from './push.js';
import { Vault } from './vault.js';

const UTC_OFFSET = 7;      // Jakarta (WIB)
const DAY_STARTS_AT = 4;   // a new queue day starts at 04:00, so late-night guests stay on the same day
const HOUR = 3600e3;
const KEEP_DAYS = 90;       // report history; phone numbers are never kept in it
const PAST_DAYS = 14;       // arrived, cancelled and no-show guests, with phone and table. Manager PIN only.
const HOLD = 90, STAY = 120; // reservations: a table is kept from HOLD minutes before; two bookings on one table are at least STAY minutes apart

export default {
  async fetch(req, env) {
    // The pages live on GitHub, so only that address may call this server.
    const from = req.headers.get('Origin');
    if (!new URL(req.url).pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
    if (from && from !== env.PAGE_ORIGIN) return new Response('Forbidden', { status: 403 });
    const cors = { 'Access-Control-Allow-Origin': env.PAGE_ORIGIN, 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const res = await env.QUEUE.get(env.QUEUE.idFromName('main'), { locationHint: 'apac' }).fetch(req);
    if (res.status === 101) return res;
    const out = new Response(res.body, res);
    for (const k in cors) out.headers.set(k, cors[k]);
    return out;
  },
};

const dayNo = (t = Date.now()) => Math.floor((t + (UTC_OFFSET - DAY_STARTS_AT) * HOUR) / (24 * HOUR));
const dayEnd = (d) => (d + 1) * 24 * HOUR - (UTC_OFFSET - DAY_STARTS_AT) * HOUR;
const rid = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const json = (o, status = 200) => Response.json(o, { status, headers: { 'Cache-Control': 'no-store' } });
const str = (v, n) => String(v ?? '').trim().slice(0, n);
const clamp = (v, a, b, d) => (Number.isFinite(+v) ? Math.min(b, Math.max(a, Math.round(+v))) : d);
class Oops extends Error {}
const need = (ok, code) => { if (!ok) throw new Oops(code); };

// 0812…, 812…, +62 812…, 62812… all become 62812…
const bookDay = (r) => Date.parse(r.date) / 864e5;   // same day count as dayNo
export function phoneKey(raw) {
  const s = String(raw ?? '').trim();
  let d = s.replace(/\D/g, '');
  if (s.startsWith('+')) { /* already international */ }
  else if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = '62' + d.slice(1);
  else if (d.startsWith('8')) d = '62' + d;
  if (d.startsWith('620')) d = '62' + d.slice(3);
  return d.length >= 8 && d.length <= (d.startsWith('62') ? 14 : 13) ? d : '';   // at most 13 digits as dialled (08… is stored as 628…)
}

// Guests are addressed by name: nobody sees the internal number.
const MSG = {
  id: {
    called: (e, c) => [`Bapak/Ibu ${e.name}, giliran Anda!`, `Meja Anda siap. Silakan masuk dalam ${c.minutes} menit.`],
    recall: (e) => [`Bapak/Ibu ${e.name}, kami memanggil Anda lagi`, 'Kami masih menunggu Anda. Silakan segera masuk.'],
    near: (e, c, n) => [`Bapak/Ibu ${e.name}, sebentar lagi giliran Anda`, n ? `${n} nomor sebelum Anda. Mohon bersiap di sekitar outlet.` : 'Anda berikutnya. Mohon bersiap di sekitar outlet.'],
    late: (e, c) => [`Bapak/Ibu ${e.name}, silakan segera masuk`, `Sisa ${c.minutes - c.warn} menit. Setelah itu antrian Anda hangus.`],
    noshow: (e, c) => [`Bapak/Ibu ${e.name}, antrian Anda sudah hangus`, `Anda belum datang dalam ${c.minutes} menit. Jika Anda sudah di outlet, silakan hubungi staf.`],
    back: (e, c, n) => [`Bapak/Ibu ${e.name}, Anda kembali ke antrian`, `${n} nomor sebelum Anda.`],
  },
  en: {
    called: (e, c) => [`Mr./Mrs./Ms. ${e.name}, it's your turn!`, `Your table is ready. Please come in within ${c.minutes} ${c.minutes === 1 ? 'minute' : 'minutes'}.`],
    recall: (e) => [`Mr./Mrs./Ms. ${e.name}, we are calling you again`, 'We are still waiting for you. Please come in now.'],
    near: (e, c, n) => [`Mr./Mrs./Ms. ${e.name}, it's almost your turn`, n ? `${n} ${n === 1 ? 'number' : 'numbers'} before you. Please stay near the outlet.` : 'You are next. Please stay near the outlet.'],
    late: (e, c) => [`Mr./Mrs./Ms. ${e.name}, please come in now`, `${c.minutes - c.warn} ${c.minutes - c.warn === 1 ? 'minute' : 'minutes'} left. After that, your place expires.`],
    noshow: (e, c) => [`Mr./Mrs./Ms. ${e.name}, your place has expired`, `You did not arrive within ${c.minutes} ${c.minutes === 1 ? 'minute' : 'minutes'}. If you are at the outlet, please speak to our staff.`],
    back: (e, c, n) => [`Mr./Mrs./Ms. ${e.name}, you are back in the queue`, `${n} ${n === 1 ? 'number' : 'numbers'} before you.`],
  },
};

// Real Hakka's floor: label, position, shape. SEATS is a guide only (tables get joined, chairs get added); change it in Seating > Edit layout.
const SEATS = { A1: 2, A2: 4, A3: 4, A4: 4, A5: 2, C1: 4, C2: 2, C3: 4, C4: 2, C5: 4, C6: 2, C7: 4, 'VIP 1': 8, 'VIP 2': 8 };
const seatsOf = (label) => SEATS[label] || (/^B[1-7]$/.test(label) ? 6 : /^D[1-8]$/.test(label) ? 4 : 0);
const FLOOR = [
  ['A1', 867, 851, 'square'], ['A2', 720, 851, 'square'], ['A3', 573, 851, 'square'], ['A4', 425, 851, 'square'],
  ['A5', 278, 851, 'square'], ['B1', 823, 659, 'round'], ['B2', 642, 659, 'round'], ['B3', 448, 659, 'round'],
  ['B4', 267, 659, 'round'], ['B5', 267, 485, 'round'], ['B6', 448, 485, 'round'], ['B7', 642, 485, 'round'],
  ['C1', 13, 851, 'square'], ['C2', 13, 737, 'square'], ['C3', 13, 623, 'square'], ['C4', 13, 509, 'square'],
  ['C5', 13, 396, 'square'], ['C6', 13, 282, 'square'], ['C7', 13, 168, 'square'], ['D1', 867, 330, 'square'],
  ['D2', 720, 330, 'square'], ['D3', 573, 330, 'square'], ['D4', 425, 330, 'square'], ['D5', 278, 330, 'square'],
  ['D6', 278, 204, 'square'], ['D7', 425, 204, 'square'], ['D8', 573, 204, 'square'], ['VIP 1', 317, 13, 'large'],
  ['VIP 2', 13, 13, 'large'],
].map(([label, x, y, shape]) => ({ id: 't-' + label.replace(' ', '').toLowerCase(), label, seats: seatsOf(label), x, y, shape, area: 'Main' }));

export class Queue extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.events = [];
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      const s = (this.db = new Vault(ctx.storage, env.DATA_KEY));
      await s.open();
      this.cfg = { name: 'Real Hakka', minutes: 15, warn: 10, back: 6, near: 3, ...(await s.get('cfg')) };
      this.tables = (await s.get('tables')) ?? FLOOR;
      if (this.tables.every((t) => !t.seats)) this.tables = this.tables.map((t) => ({ ...t, seats: seatsOf(t.label) }));   // a layout saved before seats were known
      this.busy = (await s.get('busy')) ?? [];          // walk-in tables marked by hand
      // token -> { at, role }. 'manager' can change settings, 'staff' cannot.
      this.sessions = Object.fromEntries(Object.entries((await s.get('sessions')) ?? {}).map(([k, v]) => [k, typeof v === 'number' ? { at: v, role: 'manager' } : v]));
      this.fails = (await s.get('fails')) ?? {};        // kept in storage so a restart can't reset the limit
      this.day = (await s.get('day')) ?? dayNo();
      this.past = (await s.get('p:' + this.day)) ?? [];   // today's finished guests: arrived, cancelled, no-show
      this.vapid = await s.get('vapid');
      if (!this.vapid) await s.put('vapid', (this.vapid = await newVapid()));
      this.entries = new Map([...(await s.list({ prefix: 'e:' })).values()].map((e) => [e.id, e]));
      this.bookings = new Map([...(await s.list({ prefix: 'r:' })).values()].map((x) => [x.id, x]));   // reservations
      for (const e of this.entries.values()) if (e.phone && ['arrived', 'left'].includes(e.status)) this.save(e);   // closed before this rule existed
      await s.flush();
    });
  }

  // ---------- queue helpers ----------
  // On the queue record the phone number is kept until the guest arrives, or until the 04:00 reset for no-shows
  // and cancellations, so a guest who still turns up keeps their number.
  // The separate 14-day list (remember) keeps it for all of them, and the Google Sheet copies that list.
  save(e) { if (['arrived', 'left'].includes(e.status)) e.phone = ''; this.entries.set(e.id, e); this.db.put('e:' + e.id, e); }
  remember(e) {
    let r = this.past.find((x) => x.id === e.id);
    if (!r) this.past.push((r = { id: e.id, phone: e.phone }));
    const tables = e.tables.map((t) => this.tables.find((x) => x.id === t)?.label).filter(Boolean);
    Object.assign(r, { name: e.name, pax: e.pax, status: e.status, time: e.endAt, arrived: e.status === 'arrived' ? e.arrivedAt : null, tables: tables.length ? tables : r.tables || [] });
    this.db.put('p:' + this.day, this.past);
  }
  forget(id) { if (this.past.some((x) => x.id === id)) { this.past = this.past.filter((x) => x.id !== id); this.db.put('p:' + this.day, this.past); } }

  // ---------- reservations (staff only; never part of the queue) ----------
  saveBooking(r) { this.bookings.set(r.id, r); this.db.put('r:' + r.id, r); }
  booking(id) { const r = this.bookings.get(String(id)); need(r, 'gone'); return r; }
  bookedAt(r) { return Date.parse(`${r.date}T${r.time}:00+07:00`); }
  // The reservation this table is being kept for right now, if any.
  keptFor(table) { return [...this.bookings.values()].find((r) => r.status === 'booked' && r.tables.includes(table) && bookDay(r) === this.day && Date.now() >= this.bookedAt(r) - HOLD * 60e3); }
  bookingFree(r) {   // no other reservation on the same table around the same time
    for (const o of this.bookings.values()) need(o.id === r.id || o.status !== 'booked' || !o.tables.some((t) => r.tables.includes(t)) || Math.abs(this.bookedAt(o) - this.bookedAt(r)) >= STAY * 60e3, 'resclash');
  }
  closeBooking(r, status) { Object.assign(r, { status, endAt: Date.now() }); this.remember(r); this.saveBooking(r); }
  // Seats an entry. Whoever sat there before is marked as left.
  seat(e, ids, anyway) {   // anyway: staff confirmed using a table that is kept for a reservation
    for (const t of ids) {
      need(this.tables.some((x) => x.id === t), 'gone');
      // an occupied table may go straight to a new guest; only a table kept for someone who has not arrived is refused
      need(![...this.entries.values()].some((o) => o !== e && o.status !== 'arrived' && o.tables.includes(t)), 'tabletaken');
      const r = e.tables.includes(t) ? null : this.keptFor(t);
      need(!r || r.id === e.res || anyway, 'reserved');
    }
    for (const o of this.entries.values()) {
      if (o === e || !o.tables.some((t) => ids.includes(t))) continue;
      o.tables = o.tables.filter((t) => !ids.includes(t));   // the 14-day list keeps where they sat
      if (!o.tables.length) o.status = 'left';
      this.save(o);
    }
    if (this.busy.some((t) => ids.includes(t))) { this.busy = this.busy.filter((t) => !ids.includes(t)); this.db.put('busy', this.busy); }
    e.tables = ids;
  }
  async pastDays(from, to) {
    const keys = [];
    for (let d = from; d <= to; d++) keys.push('p:' + d);
    const got = keys.length ? await this.db.get(keys) : new Map();
    return keys.map((k) => ({ date: new Date(+k.slice(2) * 24 * HOUR).toISOString().slice(0, 10), rows: (got.get(k) || []).map(({ id, ...r }) => r) }));
  }
  waiting() { return [...this.entries.values()].filter((e) => e.status === 'waiting').sort((a, b) => a.pos - b.pos || a.addedAt - b.addedAt); }
  ahead(e) { return this.waiting().findIndex((x) => x.id === e.id); }
  get(id) { const e = this.entries.get(String(id)); need(e, 'gone'); return e; }

  notify(e, kind, n) {
    if (!e.subs.length) return;
    const jobs = e.subs.map(async (s) => {
      const [title, body] = MSG[s.lang === 'id' ? 'id' : 'en'][kind](e, this.cfg, n);
      return (await sendPush(this.vapid, s, { title, body, kind }, this.origin || 'https://example.com')) ? null : s.endpoint;
    });
    this.ctx.waitUntil(Promise.all(jobs).then((dead) => {
      dead = dead.filter(Boolean);
      const cur = this.entries.get(e.id);
      if (!dead.length || !cur) return;
      cur.subs = cur.subs.filter((s) => !dead.includes(s.endpoint));
      this.save(cur); this.broadcast();
    }));
  }

  // "3 numbers before": the called number is 3 places before the guest = 2 groups still in between.
  notifyNear(skip) {
    this.waiting().slice(0, this.cfg.near).forEach((e, i) => {
      if (e.nearSent || e.id === skip) return;
      e.nearSent = true; this.save(e); this.notify(e, 'near', i);
    });
  }

  // What the report keeps: no phone number.
  record(e) {
    const status = { arrived: 'seated', left: 'seated', noshow: 'noshow', cancelled: 'cancelled' }[e.status] || 'open';
    return { number: e.number, name: e.name, pax: e.pax, status, by: status === 'cancelled' ? e.by || 'staff' : null, added: e.addedAt, called: e.calledAt || null, ended: status === 'open' ? null : e.endAt || null };
  }
  close(e, status, by) { Object.assign(e, { status, by: by || null, endAt: Date.now() }); }

  // Runs before every request and on the alarm: day reset, the 10-minute warning and the 15-minute limit.
  sweep() {
    const now = Date.now();
    let changed = false;
    // New day at 04:00. Each guest is judged by the day they were added, never by a remembered day alone:
    // the server sleeps at night, so it may only find out about the new day when it wakes up.
    const today = dayNo(now), old = [...this.entries.values()].filter((e) => dayNo(e.addedAt) < today);
    if (old.length || this.day !== today) {
      const days = new Map();
      for (const e of old) { const d = dayNo(e.addedAt); days.set(d, [...(days.get(d) || []), e]); }
      for (const [d, list] of days) this.db.put('h:' + d, list.map((e) => this.record(e)));
      for (const e of old) { this.db.delete('e:' + e.id); this.entries.delete(e.id); }
      const first = Math.min(this.day, ...days.keys());
      for (let d = first - KEEP_DAYS; d <= today - KEEP_DAYS; d++) this.db.delete('h:' + d);
      for (let d = first - PAST_DAYS; d <= today - PAST_DAYS; d++) this.db.delete('p:' + d);
      for (const x of this.bookings.values()) {
        const d = bookDay(x);
        if (d <= today - PAST_DAYS) { this.db.delete('r:' + x.id); this.bookings.delete(x.id); }
        else if (d < today && x.status === 'booked') { if (d === this.day) this.closeBooking(x, 'noshow'); else { x.status = 'noshow'; this.saveBooking(x); } }   // never marked: counts as a no-show
      }
      if (this.day !== today) this.past = [];
      this.busy = []; this.day = today;
      this.db.put({ busy: this.busy, day: this.day });
      changed = true;
    }
    for (const e of this.entries.values()) {
      if (e.status !== 'called') continue;
      if (now >= e.calledAt + this.cfg.minutes * 60e3) {
        this.close(e, 'noshow'); e.missed++; e.tables = []; this.remember(e);
        this.save(e); this.notify(e, 'noshow');
        this.events.push({ kind: 'noshow', number: e.number, name: e.name });
        changed = true;
      } else if (!e.warned && now >= e.calledAt + this.cfg.warn * 60e3) {
        e.warned = true; this.save(e); this.notify(e, 'late');
        changed = true;
      }
    }
    if (changed) this.broadcast();
    this.arm();
  }
  arm() {
    const t = [...this.entries.values()].filter((e) => e.status === 'called').map((e) => e.calledAt + (e.warned ? this.cfg.minutes : this.cfg.warn) * 60e3);
    const at = Math.min(dayEnd(this.day), ...t);
    if (at !== this.alarmAt) this.ctx.storage.setAlarm((this.alarmAt = at));
  }
  async alarm() { this.alarmAt = null; this.sweep(); await this.db.flush(); }

  // ---------- views ----------
  staffView() {
    return {
      type: 'staff', hasStaffPin: !!this.cfg.staffPin, now: Date.now(), events: this.events, cfg: this.publicCfg(), pinLocked: !!this.env.STAFF_PIN,
      tables: this.tables, busy: this.busy, day: this.day, hold: HOLD, stay: STAY,
      bookings: [...this.bookings.values()].filter((r) => bookDay(r) >= this.day),
      entries: [...this.entries.values()].map(({ subs, ...e }) => ({ ...e, push: subs.length })),
    };
  }
  guestView(e) {
    if (!e) return { type: 'gone' };
    if (e.status === 'arrived' || e.status === 'left') return { type: 'none', id: e.id, now: Date.now() };   // seated: the number is closed
    const last = [...this.entries.values()].filter((x) => x.lastCall).sort((a, b) => b.lastCall - a.lastCall)[0];
    return {
      type: 'guest', now: Date.now(), id: e.id, number: e.number, pax: e.pax, status: e.status, missed: e.missed,
      name: ['waiting', 'called', 'noshow'].includes(e.status) ? e.name : null,   // shown once called; before that it only fills in the guest's WhatsApp message
      wa: !!e.wa,
      ahead: e.status === 'waiting' ? this.ahead(e) : null, near: this.cfg.near,
      deadline: e.status === 'called' ? e.calledAt + this.cfg.minutes * 60e3 : null,
      warnAt: e.status === 'called' ? e.calledAt + this.cfg.warn * 60e3 : null, by: e.by || null,
      lastCall: e.lastCall, lastNumber: last?.number ?? null, minutes: this.cfg.minutes, push: e.subs.length > 0,
    };
  }
  publicCfg() { const { name, minutes, warn, back, near } = this.cfg; return { name, minutes, warn, back, near }; }
  push1(ws, view) { try { ws.send(JSON.stringify(view)); } catch { /* closing */ } }
  broadcast() {
    const staff = this.staffView();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (a?.staff && this.sessions[a.staff]) this.push1(ws, { ...staff, role: this.sessions[a.staff].role });
      else if (a?.guest) this.push1(ws, this.guestView(this.entries.get(a.guest)));
    }
    this.events = [];
  }

  // ---------- requests ----------
  // Wrong tries in the last hour, per connection and (for PINs) in total.
  tooMany(req, kind, max, total) {
    let ip = req.headers.get('CF-Connecting-IP') || 'x';
    if (ip.includes(':')) ip = ip.split(':').slice(0, 4).join(':');
    const now = Date.now(), list = (this.fails[kind] || []).filter(([, t]) => now - t < HOUR);
    const mine = list.filter(([i, t]) => i === ip && now - t < 900e3).length;
    need(mine < max && (!total || list.length < total), 'slow');
    return () => { this.fails[kind] = [...list, [ip, now]].slice(-500); this.db.put('fails', this.fails); };
  }

  async fetch(req) {
    const res = await this.handle(req);
    try { await this.db.flush(); } catch { return json({ error: 'server' }, 500); }
    return res;
  }
  async handle(req) {
    const url = new URL(req.url), path = url.pathname.slice(5);
    this.origin = this.env.PAGE_ORIGIN.replace(/^http:/, 'https:');
    this.sweep();
    try {
      if (path === 'ws') {
        need(req.headers.get('Upgrade') === 'websocket', 'bad');
        const [a, b] = Object.values(new WebSocketPair());
        this.ctx.acceptWebSocket(b);
        return new Response(null, { status: 101, webSocket: a });
      }
      if (path === 'info') return json({ name: this.cfg.name, vapid: this.vapid.pub, setup: !this.cfg.pin && !this.env.STAFF_PIN && !this.db.unreadable, encrypted: !!this.db.key });
      need(req.method === 'POST', 'bad');
      const text = await req.text();
      need(text.length < 100000, 'bad');
      let b; try { b = JSON.parse(text); } catch { need(false, 'bad'); }
      need(b && typeof b === 'object', 'bad');

      if (path === 'lookup') {
        const fail = this.tooMany(req, 'l', 60);
        const p = phoneKey(b.phone);
        need(p, 'phone');
        const live = (e) => (e.status === 'waiting' || e.status === 'called' ? 1 : 0);
        const e = [...this.entries.values()].filter((x) => x.phone === p).sort((x, y) => live(y) - live(x) || y.addedAt - x.addedAt)[0];
        if (!e) { fail(); need(false, 'notfound'); }
        return json(this.guestView(e));
      }
      if (path === 'subscribe') {
        const e = this.get(b.id);
        need(validSub(b.sub), 'bad');
        const s = { endpoint: b.sub.endpoint, keys: { p256dh: b.sub.keys.p256dh, auth: b.sub.keys.auth }, lang: b.lang === 'id' ? 'id' : 'en' };
        // A phone follows one queue number at a time.
        for (const o of this.entries.values()) {
          if (o !== e && o.subs.some((x) => x.endpoint === s.endpoint)) { o.subs = o.subs.filter((x) => x.endpoint !== s.endpoint); this.save(o); }
        }
        e.subs = [...e.subs.filter((x) => x.endpoint !== s.endpoint), s].slice(-4);
        this.save(e); this.broadcast();
        return json({ ok: true });
      }
      if (path === 'wa') {   // the guest tapped "updates by WhatsApp"; whether they really sent it is not known
        const e = this.get(b.id);
        need(['waiting', 'called'].includes(e.status), 'changed');
        if (!e.wa) { e.wa = Date.now(); this.save(e); this.broadcast(); }
        return json({ ok: true });
      }
      if (path === 'cancel') {   // the guest gives up their place
        const e = this.get(b.id);
        need(['waiting', 'called'].includes(e.status), 'changed');
        this.close(e, 'cancelled', 'guest'); e.tables = []; this.remember(e);
        this.save(e); this.notifyIfRunning(); this.arm();
        this.events.push({ kind: 'cancelled', number: e.number, name: e.name });
        this.broadcast();
        return json(this.guestView(e));
      }
      if (path === 'login') {
        const fail = this.tooMany(req, 'p', 5, 40), pin = str(b.pin, 50), c = this.cfg;
        need(c.pin || this.env.STAFF_PIN || !this.db.unreadable, 'server');
        if (!c.pin && !this.env.STAFF_PIN) { await this.setup(pin, str(b.staffPin, 50), b.name); return json({ token: this.newSession('manager') }); }
        if (this.env.STAFF_PIN ? pin === String(this.env.STAFF_PIN) : (await sha(c.salt + pin)) === c.pin) return json({ token: this.newSession('manager') });
        if (c.staffPin && (await sha(c.staffSalt + pin)) === c.staffPin) return json({ token: this.newSession('staff') });
        fail(); need(false, 'pin');
      }
      if (path === 'backup') {   // the Google Sheet asks once a day; finished days only
        const key = (req.headers.get('Authorization') || '').replace('Bearer ', '');
        if (!this.cfg.backup || (await sha(key)) !== this.cfg.backup) return json({ error: 'key' }, 401);
        const days = await this.pastDays(this.day - PAST_DAYS + 1, this.day - 1);
        // An older copy script knows no status, so it only gets the guests who came in.
        return json({ days: b.status ? days : days.map((d) => ({ ...d, rows: d.rows.filter((r) => r.arrived) })) });
      }
      const tok = (req.headers.get('Authorization') || '').replace('Bearer ', '');
      if (!Object.hasOwn(this.sessions, tok)) return json({ error: 'login' }, 401);
      const manager = this.sessions[tok].role === 'manager';
      if (path === 'past') { need(manager, 'manager'); return json({ days: await this.pastDays(this.day - PAST_DAYS + 1, this.day) }); }
      if (path === 'backupkey') {   // shown once; only its hash is saved. A new key switches the old one off.
        need(manager, 'manager');
        const key = rid() + rid();
        this.cfg.backup = await sha(key); this.db.put('cfg', this.cfg);
        return json({ key });
      }
      if (path === 'pin') {   // change one PIN; every other device using it is signed out
        need(manager, 'manager');
        const role = b.role === 'staff' ? 'staff' : 'manager', pin = str(b.pin, 50), c = this.cfg;
        need(role === 'staff' || !this.env.STAFF_PIN, 'bad');
        need(pin.length >= 4, 'pinshort');
        const other = role === 'staff' ? (this.env.STAFF_PIN ? pin === String(this.env.STAFF_PIN) : (await sha(c.salt + pin)) === c.pin) : c.staffPin && (await sha(c.staffSalt + pin)) === c.staffPin;
        need(!other, 'pinsame');
        const salt = rid(), hash = await sha(salt + pin);
        Object.assign(c, role === 'staff' ? { staffSalt: salt, staffPin: hash } : { salt, pin: hash });
        this.db.put('cfg', c);
        for (const [k, v] of Object.entries(this.sessions)) if (v.role === role && k !== tok) delete this.sessions[k];
        this.db.put('sessions', this.sessions);
        for (const ws of this.ctx.getWebSockets()) { const s = ws.deserializeAttachment()?.staff; if (s && !this.sessions[s]) ws.close(4001, 'login'); }
        this.broadcast();
        return json({ ok: true });
      }
      if (path === 'report') {
        const num = (v) => { const t = Date.parse(str(v, 10) + 'T00:00:00Z'); need(Number.isFinite(t), 'bad'); return t / (24 * HOUR); };
        const from = Math.max(num(b.from), this.day - KEEP_DAYS + 1), to = Math.min(num(b.to), this.day), keys = [];
        for (let d = from; d <= to; d++) keys.push('h:' + d);
        const past = keys.length ? await this.db.get(keys) : new Map();
        const days = keys.map((k) => [+k.slice(2), +k.slice(2) === this.day ? [...this.entries.values()].map((e) => this.record(e)) : past.get(k) || []]);
        return json({ days: days.map(([d, rows]) => ({ date: new Date(d * 24 * HOUR).toISOString().slice(0, 10), rows })) });
      }
      if (path === 'do') {
        need(manager || !['settings', 'layout'].includes(b.action), 'manager');
        const out = this.act(b) || {};
        this.arm(); this.broadcast();
        return json({ ok: true, ...out });
      }
      need(false, 'bad');
    } catch (e) {
      if (e instanceof Oops) return json({ error: e.message }, e.message === 'slow' ? 429 : 400);
      console.log(e.stack); return json({ error: 'server' }, 500);
    }
  }
  async setup(pin, staffPin, name) {
    need(pin.length >= 4 && staffPin.length >= 4, 'pinshort');
    need(pin !== staffPin, 'pinsame');
    const salt = rid(), staffSalt = rid(), hash = await sha(salt + pin), staffHash = await sha(staffSalt + staffPin);
    need(!this.cfg.pin, 'pin'); // someone else finished setup first
    Object.assign(this.cfg, { salt, pin: hash, staffSalt, staffPin: staffHash, name: str(name, 60) || this.cfg.name });
    this.db.put('cfg', this.cfg);
  }
  newSession(role) {
    const t = rid();
    const keep = Object.entries(this.sessions).filter(([, v]) => Date.now() - v.at < 90 * 24 * HOUR).sort((a, b) => b[1].at - a[1].at).slice(0, 29);
    this.sessions = { ...Object.fromEntries(keep), [t]: { at: Date.now(), role } };
    this.db.put('sessions', this.sessions);
    return t;
  }

  // ---------- staff actions (all synchronous, so two devices can't clash) ----------
  act(b) {
    const is = (e, ...s) => need(s.includes(e.status), 'changed');
    const details = (self) => {
      // The number is only an internal id for the day. Staff see the place in line instead, so it is given automatically.
      const next = () => String(Math.max(0, ...[...this.entries.values()].map((e) => parseInt(e.number, 10) || 0)) + 1);
      const number = str(b.number, 6).toUpperCase() || this.entries.get(self)?.number || next(), name = str(b.name, 60), phone = phoneKey(b.phone);
      need(/^[A-Z0-9-]+$/.test(number), 'number'); need(name, 'name'); need(phone, 'phone');
      need(Number.isInteger(+b.pax) && +b.pax >= 1 && +b.pax <= 99, 'pax');
      for (const e of this.entries.values()) {
        if (e.id === self) continue;
        need(e.number !== number, 'dupnumber');
        need(e.phone !== phone || !['waiting', 'called'].includes(e.status), 'dupphone');
      }
      return { number, name, phone, pax: +b.pax, babyChair: b.babyChair === true };
    };
    switch (b.action) {
      case 'add': {
        const id = rid();
        this.save({ id, ...details(), status: 'waiting', pos: Math.floor(Math.max(0, ...[...this.entries.values()].map((x) => x.pos))) + 1, addedAt: Date.now(), calledAt: 0, lastCall: 0, missed: 0, nearSent: false, tables: [], subs: [] });
        return { id };
      }
      case 'edit': { const e = this.get(b.id); Object.assign(e, details(e.id)); return this.save(e); }
      case 'call': {
        const e = this.get(b.id); is(e, 'waiting');
        e.status = 'called'; e.warned = false; e.calledAt = e.lastCall = Date.now();
        this.save(e); this.notify(e, 'called'); this.notifyNear();
        return;
      }
      case 'recall': { const e = this.get(b.id); is(e, 'called'); e.lastCall = Date.now(); this.save(e); return this.notify(e, 'recall'); }
      case 'arrive': { const e = this.get(b.id); is(e, 'called', 'waiting', 'noshow'); this.close(e, 'arrived'); e.arrivedAt = e.endAt; this.remember(e); this.save(e); return this.notifyIfRunning(); }
      case 'cancel': { const e = this.get(b.id); is(e, 'called', 'waiting'); this.close(e, 'cancelled', 'staff'); e.tables = []; this.remember(e); this.save(e); return this.notifyIfRunning(); }
      case 'book': {   // new reservation, or a change to one (id)
        const old = b.id ? this.booking(b.id) : null; if (old) is(old, 'booked');
        const x = { id: old?.id || rid(), status: 'booked', createdAt: old?.createdAt || Date.now(), date: str(b.date, 10), time: str(b.time, 5), name: str(b.name, 60), phone: phoneKey(b.phone), pax: +b.pax, babyChair: b.babyChair === true, note: str(b.note, 200), tables: [...new Set(Array.isArray(b.tables) ? b.tables.map(String) : [])] };
        need(/^\d{4}-\d\d-\d\d$/.test(x.date) && bookDay(x) >= this.day && bookDay(x) <= this.day + 366, 'resdate');
        need(/^([01]\d|2[0-3]):[0-5]\d$/.test(x.time) && x.time >= '04:00', 'restime');
        need(x.name, 'name'); need(x.phone, 'phone'); need(Number.isInteger(x.pax) && x.pax >= 1 && x.pax <= 99, 'pax');
        for (const t of x.tables) need(this.tables.some((y) => y.id === t), 'gone');
        this.bookingFree(x); this.saveBooking(x);
        return { id: x.id };
      }
      case 'bookarrive': {   // straight to the table, without the queue
        const x = this.booking(b.id); is(x, 'booked'); need(bookDay(x) === this.day, 'resdate');
        const now = Date.now(), e = { id: rid(), number: String(Math.max(0, ...[...this.entries.values()].map((y) => parseInt(y.number, 10) || 0)) + 1), name: x.name, phone: x.phone, pax: x.pax, babyChair: x.babyChair, status: 'arrived', res: x.id, pos: 0, addedAt: now, calledAt: 0, endAt: now, arrivedAt: now, lastCall: 0, missed: 0, nearSent: true, tables: [], subs: [] };
        this.seat(e, x.tables); this.remember(e); this.save(e);
        x.status = 'arrived'; x.endAt = now; return this.saveBooking(x);
      }
      case 'bookclose': { const x = this.booking(b.id); is(x, 'booked'); return this.closeBooking(x, b.status === 'noshow' ? 'noshow' : 'cancelled'); }
      case 'bookundo': {
        const x = this.booking(b.id); is(x, 'cancelled', 'noshow'); need(bookDay(x) >= this.day, 'resdate');
        this.bookingFree(x); x.status = 'booked'; this.forget(x.id); return this.saveBooking(x);
      }
      case 'left': { const e = this.get(b.id); is(e, 'arrived'); e.status = 'left'; e.tables = []; return this.save(e); }
      case 'requeue': {   // a late guest goes behind the next few groups; a mistaken cancel gets its old place back; any other undo goes to the front
        const e = this.get(b.id); is(e, 'called', 'arrived', 'cancelled', 'left', 'noshow');
        if (e.res && this.bookings.has(e.res)) {   // came by reservation: undo goes back to the reservation, not into the queue
          const x = this.booking(e.res); need(bookDay(x) === this.day, 'changed'); this.bookingFree(x);
          x.status = 'booked'; this.saveBooking(x); this.forget(e.id); this.entries.delete(e.id); this.db.delete('e:' + e.id); return;
        }
        const seen = this.past.find((x) => x.id === e.id), phone = e.phone || seen?.phone || '';   // undoing an arrival brings the number back
        for (const o of this.entries.values()) need(o === e || !phone || o.phone !== phone || !['waiting', 'called'].includes(o.status), 'dupphone');
        const w = this.waiting(), late = e.status === 'noshow', i = late ? Math.min(this.cfg.back, w.length) : 0;
        const pos = e.status === 'cancelled' ? e.pos : !w.length ? 1 : i === w.length ? w[i - 1].pos + 1 : i === 0 ? w[0].pos - 1 : (w[i - 1].pos + w[i].pos) / 2;
        Object.assign(e, { status: 'waiting', calledAt: 0, endAt: 0, by: null, warned: false, pos, phone });
        this.forget(e.id);
        if (late) { e.nearSent = false; this.notify(e, 'back', i); }
        return this.save(e);
      }
      case 'assign': {
        const e = this.get(b.id); is(e, 'waiting', 'called', 'arrived');
        const ids = [...new Set(Array.isArray(b.tables) ? b.tables.map(String) : [])];
        this.seat(e, ids, b.anyway === true); if (e.status === 'arrived') this.remember(e); return this.save(e);
      }
      case 'walkin': {
        const t = String(b.table);
        need(this.tables.some((x) => x.id === t), 'gone');
        if (b.on) { need(b.anyway === true || !this.keptFor(t), 'reserved'); need(![...this.entries.values()].some((o) => o.tables.includes(t)), 'tabletaken'); this.busy = [...new Set([...this.busy, t])]; }
        else this.busy = this.busy.filter((x) => x !== t);
        this.db.put('busy', this.busy); return;
      }
      case 'layout': {
        need(Array.isArray(b.tables) && b.tables.length <= 200, 'bad');
        const seen = new Set();
        const next = b.tables.map((t) => {
          const o = { id: str(t.id, 40), label: str(t.label, 8), seats: clamp(t.seats, 0, 50, 0), x: clamp(t.x, 0, 980, 0), y: clamp(t.y, 0, 940, 0), shape: ['round', 'square', 'wide', 'tall', 'large'].includes(t.shape) ? t.shape : 'square', area: str(t.area, 30) || 'Main' };
          need(o.id && o.label, 'label'); need(!seen.has(o.label.toLowerCase()), 'duplabel'); seen.add(o.label.toLowerCase());
          return o;
        });
        const ids = new Set(next.map((t) => t.id));
        need(ids.size === next.length, 'bad');
        for (const e of this.entries.values()) if (e.tables.some((t) => !ids.has(t))) { e.tables = e.tables.filter((t) => ids.has(t)); this.save(e); }
        this.tables = next; this.busy = this.busy.filter((t) => ids.has(t));
        this.db.put({ tables: this.tables, busy: this.busy }); return;
      }
      case 'settings': {
        const minutes = clamp(b.minutes, 1, 120, 15);
        Object.assign(this.cfg, { name: str(b.name, 60) || this.cfg.name, minutes, warn: clamp(b.warn, 0, minutes - 1, 0), back: clamp(b.back, 0, 50, 6), near: clamp(b.near, 1, 20, 3) });
        this.db.put('cfg', this.cfg); return;
      }
      default: need(false, 'bad');
    }
  }
  notifyIfRunning() { if ([...this.entries.values()].some((e) => e.lastCall)) this.notifyNear(); }

  // ---------- live connection ----------
  async webSocketMessage(ws, msg) {
    this.sweep();
    this.ctx.waitUntil(this.db.flush().catch(() => {}));
    let m; try { m = JSON.parse(msg); } catch { return; }
    if (typeof m?.staff === 'string') {
      if (!Object.hasOwn(this.sessions, m.staff)) return ws.close(4001, 'login');
      ws.serializeAttachment({ staff: m.staff }); this.push1(ws, { ...this.staffView(), role: this.sessions[m.staff].role });
    } else if (typeof m?.guest === 'string') {
      ws.serializeAttachment({ guest: m.guest.slice(0, 64) }); this.push1(ws, this.guestView(this.entries.get(m.guest)));
    }
  }
  webSocketClose(ws) { try { ws.close(); } catch { /* already closed */ } }
}
