// StayLog · notify — push reminders to the owner's iPhone (a Home Screen web
// app, iOS 16.4+). Reminders only: nothing in the app depends on one arriving.
// ─────────────────────────────────────────────────────────────────────────────
// One file, no imports (like ical-sync): pastes into the dashboard, and the
// tests run it in Node and decrypt what it sends. Web Push encryption
// (RFC 8291, aes128gcm) and the VAPID signature (RFC 8292, ES256) are done
// with WebCrypto.
//
// Who may run it, and what:
//   • x-cron-secret: <PUSH_CRON_SECRET>
//       {"job":"daily"}                   old model: the 9 AM IST run, every owner;
//                                         new model (v69): hourly; each account
//                                         from 9 AM in its own time zone
//       a Database Webhook payload        Laxmi's attendance / utensil marks
//   • a signed-in owner (the app)
//       {"job":"test","endpoint":…}       a test push to this device only
// Anything else gets 401. Turn OFF "Verify JWT" for this function.
//
// Old model or new (v62): public.app_status.model says which. 'public' = the
// old tables, one owner per owner_id. 'stay' = the `stay` schema after the
// switch: everything by account_id, sent to each of the account's owners
// (members), each with their own devices, choices and inbox. The same code
// either way, so the rollback is one switch in the database.
//
// Environment: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (provided by Supabase),
// VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, PUSH_CRON_SECRET (yours).
// The private key lives only there — never in this repository.
// ─────────────────────────────────────────────────────────────────────────────

export type Env = {
  SUPABASE_URL?: string; SUPABASE_SERVICE_ROLE_KEY?: string;
  VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string; PUSH_CRON_SECRET?: string;
};
type Fetch = (input: string, init?: Record<string, unknown>) => Promise<Response>;
export type Sub = { endpoint: string; p256dh: string; auth: string; owner_id?: string };
// `property` is kept in the inbox row (new model) and never sent to the device.
export type Push = { title: string; body: string; url: string; tag: string; badge?: number; property?: string | null };

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-cron-secret',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// The alert types, each with an on/off in notification_prefs. Missing = on.
export const ALERTS = ['attendance', 'utensils', 'newBookings', 'arrivals', 'balances', 'stale', 'backup', 'syncConflict', 'trial', 'deletion'] as const;
const STALE_DAYS = 2, BACKUP_DAYS = 3, INBOX_DAYS = 30, KEEP_LOG_DAYS = 60;
// Who pays at the property (as in the app: paysUsDirectly). Others never get a
// balance alert.
const PAYS_US = new Set(['Direct', 'Booking.com']);
// The app's balanceDue(): total − paid − round off (signed; only for guests
// who pay us, Direct or Booking.com), and under ₹1 still counts as fully paid
// for bookings from before round off. A real balance keeps its paise.
export const balanceDue = (b: { total_amount?: unknown; paid?: unknown; round_off?: unknown; source?: unknown }, paysUs: Set<string> = PAYS_US) => {
  const ro = paysUs.has(String(b.source || '').trim() || 'Direct') ? Number(b.round_off || 0) : 0;
  const d = Math.round((Number(b.total_amount || 0) - Number(b.paid || 0) - ro) * 100) / 100;
  return d < 1 ? 0 : d;
};

// ── bytes ────────────────────────────────────────────────────────────────────
const enc = new TextEncoder();
export function b64u(bytes: Uint8Array): string {
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64u(str: string): Uint8Array {
  const s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - s.length % 4) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out;
};
async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

// ── RFC 8291: encrypt one payload for one subscription ───────────────────────
export async function encryptPayload(sub: Sub, payload: Uint8Array): Promise<Uint8Array> {
  const uaPublic = unb64u(sub.p256dh), authSecret = unb64u(sub.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('bad subscription keys');
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  // ikm = HKDF(auth, shared, "WebPush: info\0" || ua_public || as_public, 32)
  const prkKey = await hmac(authSecret, shared);
  const ikm = (await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])))).slice(0, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const key = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  // One record, the last: payload then the 0x02 delimiter, no padding.
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(payload, new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]);            // record size 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ct);
}

// ── RFC 8292: the VAPID header for one push service ──────────────────────────
export async function vapidAuthorization(endpoint: string, env: Env, nowSec: number): Promise<string> {
  const pub = unb64u(String(env.VAPID_PUBLIC_KEY || ''));
  const d = String(env.VAPID_PRIVATE_KEY || '');
  if (pub.length !== 65 || !d) throw new Error('VAPID keys are not set');
  const key = await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', d, x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), ext: true,
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin, exp: nowSec + 12 * 3600, sub: env.VAPID_SUBJECT || 'mailto:owner@example.invalid',
  })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`)));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${env.VAPID_PUBLIC_KEY}`;
}

// Sends one push. Returns the push service's status; 404/410 mean the
// subscription is gone for good.
export async function sendPush(sub: Sub, push: Push, env: Env, fetchImpl: Fetch, nowSec: number): Promise<number> {
  const body = await encryptPayload(sub, enc.encode(JSON.stringify(push)));
  const res = await fetchImpl(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuthorization(sub.endpoint, env, nowSec),
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
      TTL: '86400', Urgency: 'normal',
    },
    body,
  });
  return res.status;
}

// ── the database ─────────────────────────────────────────────────────────────
function db(env: Env, fetchImpl: Fetch) {
  const base = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || '');
  // A legacy service_role key is a JWT and goes in Authorization too; a new
  // sb_secret_ key is accepted as apikey alone.
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json' };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  // Old model or new (v62): public.app_status.model says which. In the new
  // one every table is in `stay` (PostgREST's profile headers).
  const call = async (method: string, path: string, body?: unknown, extra: Record<string, string> = {}, schema?: string) => {
    const sch = schema !== undefined ? schema : (d.stay ? 'stay' : '');
    const prof: Record<string, string> = sch ? { 'Accept-Profile': sch, 'Content-Profile': sch } : {};
    const res = await fetchImpl(`${base}/rest/v1/${path}`, {
      method, headers: { ...headers, ...prof, ...extra }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path.split('?')[0]}: HTTP ${res.status} ${await res.text().catch(() => '')}`.trim());
    const t = await res.text();
    return t ? JSON.parse(t) : null;
  };

  // Whose rows: owner_id (old) or account_id (new). A target is one person's
  // devices, choices and inbox within one tenant; in the old model both are
  // the owner.
  const who = (t: Target) => d.stay ? `account_id=eq.${t.tenant}&recipient=eq.${t.user}` : `owner_id=eq.${t.tenant}`;
  const mine = (t: Target) => d.stay ? `account_id=eq.${t.tenant}&user_id=eq.${t.user}` : `owner_id=eq.${t.tenant}`;
  const log = (t: Target, k: string) => `push_log?${who(t)}&key=eq.${encodeURIComponent(k)}`;
  const d = {
    base, key,
    stay: false,                         // the new model (public.app_status.model = 'stay')
    get: (p: string) => call('GET', p),
    del: (p: string) => call('DELETE', p),
    patch: (p: string, body: unknown) => call('PATCH', p, body, { Prefer: 'return=minimal' }),
    rpc: (name: string, body: unknown) => call('POST', `rpc/${name}`, body),
    col: () => d.stay ? 'account_id' : 'owner_id',
    mine,
    // Read once per request, from public: which model is live. Fails closed
    // (v80): if it cannot be read, nothing is sent — guessing the old model
    // would read the wrong tables and remind the wrong people.
    model: async () => {
      const rows = await call('GET', 'app_status?id=eq.1&select=model', undefined, {}, '');
      if (!Array.isArray(rows) || !rows[0] || !rows[0].model) throw new Error('public.app_status has no model');
      d.stay = rows[0].model === 'stay';
      return d.stay ? 'stay' : 'public';
    },
    // Who receives a tenant's reminders: the owner (old); the account's
    // active owners (new).
    recipients: async (tenant: string): Promise<Target[]> => {
      if (!d.stay) return [{ tenant, user: tenant }];
      const rows = await call('GET', `members?account_id=eq.${tenant}&role=eq.owner&active=is.true&select=user_id`) || [];
      return rows.map((r: { user_id: string }) => ({ tenant, user: r.user_id }));
    },
    // The claim and the record are separate. A row is both the inbox entry
    // (title, body, url, alert, sent_at, delivered, read_at) and, through
    // claimed_at, the right to send it now. A key is claimed when it is new,
    // or when it was never delivered and nobody holds it (no claim, or a claim
    // over 10 minutes old from a run that died). So a cron that fires twice
    // sends once, a reminder no device took is retried, and two runs at the
    // same moment cannot both send: Postgres re-checks the condition.
    claim: async (owner: Target, k: string, alert: string, push: Push, nowMs: number): Promise<'new' | 'retry' | false> => {
      const at = new Date(nowMs).toISOString();
      const entry: Record<string, unknown> = { title: push.title, body: push.body, url: push.url, alert };
      if (d.stay) entry.property_id = push.property ?? null;
      const id = d.stay ? { account_id: owner.tenant, recipient: owner.user } : { owner_id: owner.tenant };
      const conflict = d.stay ? 'account_id,recipient,key' : 'owner_id,key';
      // (v81: the claim by key alone, for a database before inbox.sql, is gone.)
      const rows = await call('POST', `push_log?on_conflict=${conflict}`,
        [{ ...id, key: k, ...entry, sent_at: at, delivered: false, claimed_at: at }],
        { Prefer: 'resolution=ignore-duplicates,return=representation' });
      if (Array.isArray(rows) && rows.length) return 'new';
      const stale = new Date(nowMs - 10 * 60e3).toISOString();
      for (const held of ['claimed_at=is.null', `claimed_at=lt.${stale}`]) {
        const got = await call('PATCH', `${log(owner, k)}&delivered=eq.false&${held}`, { ...entry, claimed_at: at },
          { Prefer: 'return=representation' });
        if (Array.isArray(got) && got.length) return 'retry';
      }
      return false;
    },
    // What happened, kept: delivered or not. The claim is let go either way.
    record: async (owner: Target, k: string, delivered: boolean, nowMs: number) => {
      await call('PATCH', log(owner, k), delivered
        ? { delivered: true, claimed_at: null, sent_at: new Date(nowMs).toISOString() }
        : { delivered: false, claimed_at: null }).catch(() => {});
    },
    // The inbox's unread count (last 30 days): the number on the app icon.
    unread: async (owner: Target, nowMs: number): Promise<number | undefined> => {
      const since = new Date(nowMs - INBOX_DAYS * 86400e3).toISOString();
      const rows = await call('GET', `push_log?${who(owner)}&read_at=is.null&sent_at=gte.${since}&select=key`).catch(() => null);
      return Array.isArray(rows) ? rows.length : undefined;
    },
  };
  return d;
}

// Constant-time, as in billing (a copy; tests/test_function_helpers.js keeps them equal).
export function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b); let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] || 0) ^ (y[i] || 0);
  return d === 0;
}
const istDate = (ms: number, addDays = 0) => new Date(ms + 5.5 * 3600e3 + addDays * 86400e3).toISOString().slice(0, 10);
const rupees = (n: number) => '₹' + Number(n).toLocaleString('en-IN', Number(n) % 1 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : {});
const fmtDay = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export type Target = { tenant: string; user: string };
async function prefsOf(d: ReturnType<typeof db>, owner: Target): Promise<Record<string, boolean>> {
  const rows = await d.get(`notification_prefs?${d.mine(owner)}&select=prefs`) || [];
  const p = (rows[0] && rows[0].prefs) || {};
  return Object.fromEntries(ALERTS.map(a => [a, p[a] !== false]));
}

// Sends to every device of one owner. A keyed reminder is claimed first, so
// it goes once however often this runs, and kept in the inbox whether or not
// a device took it (delivered = false: retried the next time it comes up).
// Each push carries the inbox's unread count for the app icon's badge, and
// its key in the url, so tapping it marks it read.
async function deliver(owner: Target, key: string | null, alert: string, push: Push, d: ReturnType<typeof db>,
                       env: Env, fetchImpl: Fetch, nowMs: number, endpoint?: string) {
  const subs: Sub[] = (await d.get(`push_subscriptions?${d.mine(owner)}&select=endpoint,p256dh,auth`) || [])
    .filter((x: Sub) => !endpoint || x.endpoint === endpoint);
  if (!key && !subs.length) return { sent: 0, gone: 0, skipped: 'no devices' };
  if (key && !(await d.claim(owner, key, alert, push, nowMs))) return { sent: 0, gone: 0, skipped: 'already sent' };
  if (!subs.length) { await d.record(owner, key as string, false, nowMs); return { sent: 0, gone: 0, skipped: 'no devices' }; }
  const { property: _p, ...out } = push as Push;
  if (key) {
    out.url = `${push.url}${push.url.includes('#') ? '&' : '#'}n=${encodeURIComponent(key)}`;
    const badge = await d.unread(owner, nowMs);
    if (badge !== undefined) out.badge = badge;
  }
  let sent = 0, gone = 0;
  for (const s of subs) {
    let status = 0;
    try { status = await sendPush(s, out, env, fetchImpl, Math.floor(nowMs / 1000)); } catch { status = 0; }
    if (status >= 200 && status < 300) sent++;
    else if (status === 404 || status === 410) {           // the device unsubscribed for good
      gone++; await d.del(`push_subscriptions?${d.stay ? d.mine(owner) + '&' : ''}endpoint=eq.${encodeURIComponent(s.endpoint)}`).catch(() => {});
    }
  }
  if (key) await d.record(owner, key, sent > 0, nowMs);
  return { sent, gone };
}

// ── what to say ──────────────────────────────────────────────────────────────
// Every push carries a visible title and body: iOS may revoke a subscription
// that receives a push without showing one. url is opened on tap.
export async function dailyPushes(owner: string, d: ReturnType<typeof db>, nowMs: number):
    Promise<{ key: string; alert: string; push: Push }[]> {
  const tomorrow = istDate(nowMs, 1), today = istDate(nowMs);
  const out: { key: string; alert: string; push: Push }[] = [];
  const T = `${d.col()}=eq.${owner}`;
  const props: { id: string; name: string }[] = await d.get(`properties?${T}&deleted_at=is.null&select=id,name`) || [];
  const propName = (id: string) => (props.find(p => p.id === id) || { name: '' }).name;
  // Only the columns the minimal cloud keeps: no guest names, no amounts.
  const cols = 'id,guests,property_id,check_in,check_out,status';
  const stay = (b: Record<string, any>) => {
    const g = Number(b.guests) || 1, n = nightsBetween(b.check_in, b.check_out);
    return [`${g} guest${g > 1 ? 's' : ''}`, n > 0 ? `${n} night${n === 1 ? '' : 's'}` : '', propName(b.property_id)].filter(Boolean).join(' · ');
  };

  const arriving = await d.get(`bookings?${T}&deleted_at=is.null&status=neq.cancelled&check_in=eq.${tomorrow}&select=${cols}`) || [];
  for (const b of arriving) out.push({ alert: 'arrivals', key: `arrival:${b.id}:${b.check_in}`, push: {
    title: 'Guest arriving tomorrow',
    body: `${stay(b)}. Tap to send the arrival message.`,
    url: `./#open=${encodeURIComponent(b.id)}&send=arrival`, tag: `arrival-${b.id}` } });

  // The day before check-out only — never on the day itself — and only with
  // money actually owed. The phone mirrors balance_due, by its own rule and
  // only for guests who pay us (Direct, Booking.com); it is empty for every
  // other platform (old model). In the new model the amounts themselves are
  // there; who pays the house is the account's own list.
  const leavingQ = `bookings?${T}&deleted_at=is.null&status=neq.cancelled&check_out=eq.${tomorrow}&select=`;
  let paysUs = PAYS_US;
  if (d.stay) {
    const acct = (await d.get(`accounts?id=eq.${owner}&select=pays_directly_sources`) || [])[0];
    if (acct && Array.isArray(acct.pays_directly_sources)) paysUs = new Set(acct.pays_directly_sources);
  }
  const leaving = await d.get(leavingQ + cols + (d.stay ? ',source,total_amount,paid,round_off' : ',balance_due')) || [];
  for (const b of leaving) {
    const due = 'balance_due' in b
      ? (b.balance_due == null ? 0 : Number(b.balance_due))
      : ('total_amount' in b && paysUs.has(String(b.source || '').trim() || 'Direct') ? balanceDue(b, paysUs) : 0);
    if (!(due > 0)) continue;
    out.push({ alert: 'balances', key: `balance:${b.id}:${b.check_out}`, push: {
      title: `Balance due at check-out tomorrow`,
      body: `${rupees(due)} to collect${propName(b.property_id) ? ' · ' + propName(b.property_id) : ''}. Tap to send the payment request.`,
      url: `./#open=${encodeURIComponent(b.id)}&send=payment`, tag: `balance-${b.id}` } });
  }

  // The newest sync of any of its devices (new model: one row per device).
  const sync = d.stay
    ? ((await d.get(`sync_status?${T}&last_pull_at=not.is.null&select=last_pull_at&order=last_pull_at.desc&limit=1`) || [])
        .map((x: { last_pull_at: string }) => ({ last_sync_at: x.last_pull_at }))[0])
    : (await d.get(`sync_status?${T}&select=last_sync_at`) || [])[0];
  if (sync && Date.parse(sync.last_sync_at) < nowMs - STALE_DAYS * 86400e3) {
    const days = Math.floor((nowMs - Date.parse(sync.last_sync_at)) / 86400e3);
    out.push({ alert: 'stale', key: `stale:${today}`, push: {
      title: 'StayLog has not synced',
      body: `Last sync ${days} days ago, so these reminders may be out of date. Open the app to sync.`,
      url: './#open=cloud', tag: 'stale' } });
  }

  // The encrypted backup: none in 3 days. Like the sync warning, quiet until
  // the first backup exists (before then there is nothing to have stopped),
  // and quiet if backups.sql has not run.
  const last = (await d.get(`backups?${T}&select=created_at&order=created_at.desc&limit=1`).catch(() => []) || [])[0];
  if (last && Date.parse(last.created_at) < nowMs - BACKUP_DAYS * 86400e3) {
    const days = Math.floor((nowMs - Date.parse(last.created_at)) / 86400e3);
    out.push({ alert: 'backup', key: `backup:${today}`, push: {
      title: 'No backup for ' + days + ' days',
      body: 'The last encrypted backup was ' + days + ' days ago. Open StayLog with a connection to back up.',
      url: './#open=backup', tag: 'backup' } });
  }
  return out;
}

// A Database Webhook from attendance or utensil_marks. Only a mark that is new
// — inserted, or brought back after an undo — is worth a push; a stamp, an
// undo, or the same mark again is not (push_log keeps it to once per mark).
export async function eventPush(payload: Record<string, any>, d: ReturnType<typeof db>):
    Promise<{ owner: string; key: string; alert: string; push: Push; need: Need } | null> {
  const table = payload.table, sent = payload.record || {}, old = payload.old_record || null;
  if (table !== 'attendance' && table !== 'utensil_marks') return null;
  if (!sent.id) return null;
  const fresh = payload.type === 'INSERT' || (payload.type === 'UPDATE' && old && old.deleted_at);
  if (!fresh) return null;
  // The body is only a pointer (v60, review 1.6): the mark is re-read by id,
  // and its owner, staff and date come from the row, never from the request.
  // New model: the account comes with the pointer (ids are per account) and
  // is checked by the re-read like everything else.
  const col = d.col();
  if (d.stay && !sent.account_id) return null;
  const rec = (await d.get(`${table}?${d.stay ? `account_id=eq.${encodeURIComponent(sent.account_id)}&` : ''}id=eq.${encodeURIComponent(sent.id)}` +
    `&select=id,${col},staff_id,date,marked_at,deleted_at${d.stay ? ',property_id' : ''}`) || [])[0];
  if (!rec || !rec[col] || rec.deleted_at) return null;
  rec.owner_id = rec[col];
  const staff = (await d.get(`staff?id=eq.${encodeURIComponent(rec.staff_id)}&${col}=eq.${rec.owner_id}&select=name${d.stay ? ',works_at' : ''}`)
    .catch(() => d.get(`staff?id=eq.${encodeURIComponent(rec.staff_id)}&${col}=eq.${rec.owner_id}&select=name`)) || [])[0];
  // Her full name, as the app has it (v69; it was the first name only).
  const who = (staff && String(staff.name || '').trim()) || 'Your house help';
  // Her time, where the account is.
  const zone = d.stay ? ((await d.get(`accounts?id=eq.${rec.owner_id}&select=time_zone`) || [])[0] || {}).time_zone || 'Asia/Kolkata' : 'Asia/Kolkata';
  const at = rec.marked_at ? ` at ${timeIn(rec.marked_at, zone)}` : '';
  // Who hears of it (new model): those who manage staff, at the property she
  // marked at, or else any of the properties she works at.
  const need: Need = { perm: 'manage_staff', ...(rec.property_id ? { property: rec.property_id } : { anyOf: (staff && staff.works_at) || [] }) };
  const property = rec.property_id || ((staff && staff.works_at && staff.works_at.length === 1) ? staff.works_at[0] : null);
  return table === 'attendance'
    ? { owner: rec.owner_id, alert: 'attendance', key: `mark:${rec.id}`, need, push: {
        title: `${who} came in today`, body: `Marked present${at}, ${fmtDay(rec.date)}.`,
        url: './#open=cloud', tag: `att-${rec.id}`, property } }
    : { owner: rec.owner_id, alert: 'utensils', key: `mark:${rec.id}`, need, push: {
        title: `${who} cleaned the utensils`, body: `Reported${at}, ${fmtDay(rec.date)} — to be paid by you.`,
        url: './#open=cloud', tag: `ute-${rec.id}`, property } };
}

// New stays from the calendar import. ical-sync names the events it has just
// seen for the first time on a feed it had already read once (so a feed's
// first read, which finds everything, announces nothing). Each is re-read
// here rather than trusted from the caller, and only a live, upcoming
// reservation counts: never an Airbnb block, a stay already begun before
// today, or dates that already match a booking (one Rakshit made himself).
// One push per stay, keyed by property and dates, so the same stay echoed in
// the other platform's feed is not announced twice; Airbnb "Reserved" goes
// first, as in the phone's planIcal(), so it names the platform when both
// arrive together.
const nightsBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400e3);
export function stayDates(ci: string, co: string) {
  const [y1, m1] = ci.split('-'), [y2, m2] = co.split('-');
  const from = y1 === y2 && m1 === m2 ? String(Number(ci.slice(8, 10))) : fmtDay(ci);
  return `${from} → ${fmtDay(co)}`;
}
// The import's own booking id for an event (as cloud.js and ical-sync make it).
export function fnv(str, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
export const icalBookingId = e => 'ics_' + fnv(e.feed_id + '|' + e.uid, 2166136261) + fnv(e.uid + '|' + e.feed_id, 33554467);

// New model (v68): ical-sync makes the bookings itself and names the events
// whose booking it made, with their account. Each is re-read here; a stay is
// news only when its booking is the import's own (not a link to one typed in
// by hand or seen first on the other platform), live, and not yet begun.
// Every event looked at is stamped announced_at — sent or not — so the next
// run does not ask again; one left unstamped (a run cut short) is asked again.
export async function newBookingPushes(list: unknown, d: ReturnType<typeof db>, nowMs: number, account?: string) {
  const out: { owner: string; key: string; alert: string; push: Push; skipped?: string; settle?: string; need?: Need }[] = [];
  let today = istDate(nowMs);
  if (d.stay && typeof account === 'string')
    today = localParts(((await d.get(`accounts?id=eq.${account}&select=time_zone`) || [])[0] || {}).time_zone, nowMs).date;
  const rows: Record<string, any>[] = [];
  if (d.stay && typeof account !== 'string') return out;
  for (const e of (Array.isArray(list) ? list : []).slice(0, 50) as Record<string, unknown>[]) {
    if (!e || typeof e.feed_id !== 'string' || typeof e.uid !== 'string') continue;
    const r = (await d.get(`ical_events?${d.stay ? `account_id=eq.${account}&` : ''}feed_id=eq.${encodeURIComponent(e.feed_id)}&uid=eq.${encodeURIComponent(e.uid)}` +
      `&select=${d.col()},feed_id,uid,property_id,platform,start_date,end_date,kind,gone_at${d.stay ? ',imported_booking_id,announced_at' : ''}`) || [])[0];
    if (r) { r.owner_id = r[d.col()]; rows.push(r); }
  }
  rows.sort((a, b) => (a.platform === 'Airbnb' ? 0 : 1) - (b.platform === 'Airbnb' ? 0 : 1));
  for (const r of rows) {
    const key = `stay:${r.property_id}:${r.start_date}:${r.end_date}`;
    const settle = d.stay ? `ical_events?account_id=eq.${r.owner_id}&feed_id=eq.${encodeURIComponent(r.feed_id)}&uid=eq.${encodeURIComponent(r.uid)}` : undefined;
    const skip = (why: string) => out.push({ owner: r.owner_id, key, alert: 'newBookings', push: null as unknown as Push, skipped: why, settle });
    if (d.stay && r.announced_at) { out.push({ owner: r.owner_id, key, alert: 'newBookings', push: null as unknown as Push, skipped: 'already announced' }); continue; }
    if (r.kind !== 'reserved') { skip('a block, not a stay'); continue; }
    if (r.gone_at) { skip('already gone from the feed'); continue; }
    if (r.start_date < today) { skip('check-in has passed'); continue; }
    if (d.stay) {
      const own = icalBookingId(r);
      if (r.imported_booking_id !== own) { skip(r.imported_booking_id ? 'linked to a booking already there' : 'not imported yet'); continue; }
      const b = (await d.get(`bookings?account_id=eq.${r.owner_id}&id=eq.${encodeURIComponent(own)}&select=status`) || [])[0];
      if (!b || b.status === 'cancelled') { skip('its booking is not live'); continue; }
    } else {
      const known = await d.get(`bookings?${d.col()}=eq.${r.owner_id}&property_id=eq.${encodeURIComponent(r.property_id)}` +
        `&check_in=eq.${r.start_date}&check_out=eq.${r.end_date}&deleted_at=is.null&status=neq.cancelled&select=id`) || [];
      if (known.length) { skip('already a booking'); continue; }
    }
    const prop = (await d.get(`properties?${d.col()}=eq.${r.owner_id}&id=eq.${encodeURIComponent(r.property_id)}&select=name`) || [])[0];
    const n = nightsBetween(r.start_date, r.end_date);
    out.push({ owner: r.owner_id, key, alert: 'newBookings', settle, need: { property: r.property_id }, push: {
      title: `New ${r.platform} booking`,
      body: [stayDates(r.start_date, r.end_date), `${n} night${n === 1 ? '' : 's'}`, prop && prop.name].filter(Boolean).join(' · '),
      url: `./#open=stay&prop=${encodeURIComponent(r.property_id)}&in=${r.start_date}&out=${r.end_date}`,
      tag: `stay-${r.property_id}-${r.start_date}`, property: r.property_id } });
  }
  return out;
}

// ── The new model: who gets what (v69) ─────────────────────────────────────
// Each reminder says what it needs: a property (a manager must hold it), a
// set of properties (any one will do; empty = any), a permission, owners
// only, or one person (a device's own alerts). Owners get everything that is
// not one person's. The rules are stay.holds() and stay.can()'s, read here
// with the service key: a manager holds the properties assigned to them, and
// a permission not set takes its default.
export type Need = { property?: string | null; anyOf?: string[] | null; perm?: string; ownerOnly?: boolean; user?: string };
type Member = { user_id: string; role: string; permissions: Record<string, unknown>; props: Set<string> };
const PERM_DEFAULT_ON = new Set(['edit_bookings', 'send_messages', 'mark_paid', 'add_expenses']);
export function memberCan(m: { role: string; permissions?: Record<string, unknown> }, perm: string) {
  if (m.role === 'owner') return true;
  if (m.role !== 'manager' || perm === 'manage_calendar') return false;
  const v = (m.permissions || {})[perm];
  return typeof v === 'boolean' ? v : v == null ? PERM_DEFAULT_ON.has(perm) : String(v) === 'true';
}
export function routes(team: Member[], need: Need): string[] {
  return team.filter(m => {
    if (need.user) return m.user_id === need.user;
    if (m.role === 'owner') return true;
    if (need.ownerOnly || m.role !== 'manager') return false;
    if (need.perm && !memberCan(m, need.perm)) return false;
    if (need.property) return m.props.has(need.property);
    if (need.anyOf) return need.anyOf.length ? need.anyOf.some(p => m.props.has(p)) : m.props.size > 0;
    return true;
  }).map(m => m.user_id);
}
async function teamOf(d: ReturnType<typeof db>, account: string, cache: Map<string, Member[]>): Promise<Member[]> {
  if (cache.has(account)) return cache.get(account) as Member[];
  const ms = await d.get(`members?account_id=eq.${account}&active=is.true&select=user_id,role,permissions`) || [];
  const mp = await d.get(`member_properties?account_id=eq.${account}&select=user_id,property_id`) || [];
  const team = ms.map((m: Record<string, any>) => ({ ...m, props: new Set(mp.filter((x: Record<string, string>) => x.user_id === m.user_id).map((x: Record<string, string>) => x.property_id)) }));
  cache.set(account, team);
  return team;
}

export const DAILY_HOUR = 9;                 // the daily reminders, from 9 AM where the account is
const POOL = 4;                              // accounts handled at once
export function localParts(tz: string | null | undefined, ms: number) {
  const zone = tz || 'Asia/Kolkata';
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, zone };
  } catch { return { date: istDate(ms), hour: new Date(ms + 5.5 * 3600e3).getUTCHours(), zone: 'Asia/Kolkata' }; }
}
const nextDay = (iso: string) => new Date(Date.parse(iso + 'T00:00:00Z') + 86400e3).toISOString().slice(0, 10);
const timeIn = (iso: string, zone: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: zone });
export const money = (n: number, currency = 'INR') => currency === 'INR' ? rupees(n)
  : new Intl.NumberFormat('en-IN', { style: 'currency', currency, ...(Number(n) % 1 ? { minimumFractionDigits: 2 } : { maximumFractionDigits: 0 }) }).format(n);
type Account = { id: string; name?: string; time_zone?: string; currency?: string; pays_directly_sources?: string[];
  plan?: string; status?: string; trial_ends_at?: string | null;
  inactive_since?: string | null; deletion_requested_at?: string | null; deleted_at?: string | null };
type Item = { key: string; alert: string; push: Push; need: Need };

// v84 (19-deletion.sql): an account about to be deleted. Read-only accounts
// get these too (and nothing else): they are the ones it is about. Owners
// only; once per milestone; never plan owner or an account already deleted.
//   expired or cancelled: at 150 days and at 173 (deleted at 180)
//   asked for by its owner: in the last 7 days of the 30
export function deletionPushes(a: Account, nowMs: number, readOnly: boolean): Item[] {
  if (a.plan === 'owner' || a.deleted_at) return [];
  const out: Item[] = [], day = (ms: number) => fmtDay(localParts(a.time_zone, ms).date);
  const push = (key: string, dueMs: number, body: string): Item => ({ alert: 'deletion', key, need: { ownerOnly: true }, push: {
    title: `Your StayLog account will be deleted on ${day(dueMs)}`, body, url: './#open=account', tag: 'deletion' } });
  if (a.deletion_requested_at) {
    const due = Date.parse(a.deletion_requested_at) + 30 * 86400e3;
    if (due - nowMs <= 7 * 86400e3 && due > nowMs)
      out.push(push(`deletion:${a.id}:asked:${a.deletion_requested_at.slice(0, 10)}`, due,
        'As you asked. If that was a mistake, cancel it in Account settings before then.'));
  }
  if (a.inactive_since && readOnly) {                    // the 180-day clock runs only while it cannot be written
    const since = Date.parse(a.inactive_since), days = Math.floor((nowMs - since) / 86400e3), due = since + 180 * 86400e3;
    const step = days >= 173 ? 173 : days >= 150 ? 150 : 0;
    if (step && due > nowMs)
      out.push(push(`deletion:${a.id}:${step}:${a.inactive_since.slice(0, 10)}`, due,
        `It has been read-only since ${day(since)}. Choose a plan in Account settings to keep it, or export everything first.`));
  }
  return out;
}

// One account's daily reminders, on its own date.
export async function accountDaily(a: Account, d: ReturnType<typeof db>, nowMs: number): Promise<Item[]> {
  const { date: today, zone } = localParts(a.time_zone, nowMs), tomorrow = nextDay(today);
  const out: Item[] = [];
  const T = `account_id=eq.${a.id}`;
  const props: { id: string; name: string }[] = await d.get(`properties?${T}&deleted_at=is.null&select=id,name`) || [];
  const propName = (id: string) => (props.find(p => p.id === id) || { name: '' }).name;
  const cols = 'id,guests,property_id,check_in,check_out,status';
  const stay = (b: Record<string, any>) => {
    const g = Number(b.guests) || 1, n = nightsBetween(b.check_in, b.check_out);
    return [`${g} guest${g > 1 ? 's' : ''}`, n > 0 ? `${n} night${n === 1 ? '' : 's'}` : '', propName(b.property_id)].filter(Boolean).join(' · ');
  };
  // Guests arriving tomorrow: no name (the phone has it).
  for (const b of await d.get(`bookings?${T}&deleted_at=is.null&status=neq.cancelled&check_in=eq.${tomorrow}&select=${cols}`) || [])
    out.push({ alert: 'arrivals', key: `arrival:${b.id}:${b.check_in}`, need: { property: b.property_id }, push: {
      title: 'Guest arriving tomorrow', body: `${stay(b)}. Tap to send the arrival message.`,
      url: `./#open=${encodeURIComponent(b.id)}&send=arrival`, tag: `arrival-${b.id}`, property: b.property_id } });
  // A balance at check-out tomorrow — never on the day itself — only for the
  // account's own sources that pay the house, and only to those who may see money.
  const paysUs = new Set(Array.isArray(a.pays_directly_sources) ? a.pays_directly_sources : [...PAYS_US]);
  for (const b of await d.get(`bookings?${T}&deleted_at=is.null&status=neq.cancelled&check_out=eq.${tomorrow}&select=${cols},source,total_amount,paid,round_off`) || []) {
    if (!paysUs.has(String(b.source || '').trim() || 'Direct')) continue;
    const due = balanceDue(b, paysUs);
    if (!(due > 0)) continue;
    out.push({ alert: 'balances', key: `balance:${b.id}:${b.check_out}`, need: { property: b.property_id, perm: 'see_money' }, push: {
      title: 'Balance due at check-out tomorrow',
      body: `${money(due, a.currency)} to collect${propName(b.property_id) ? ' · ' + propName(b.property_id) : ''}. Tap to send the payment request.`,
      url: `./#open=${encodeURIComponent(b.id)}&send=payment`, tag: `balance-${b.id}`, property: b.property_id } });
  }
  // Each device: changes not sent for 2 days, or a change to look at. Only to
  // the person whose device it is.
  for (const s of await d.get(`sync_status?${T}&select=device_id,user_id,device_name,oldest_unsent,conflicts`) || []) {
    const where = s.device_name ? `your ${s.device_name}` : 'one of your devices';
    if (s.oldest_unsent && Date.parse(s.oldest_unsent) < nowMs - STALE_DAYS * 86400e3) {
      const days = Math.floor((nowMs - Date.parse(s.oldest_unsent)) / 86400e3);
      out.push({ alert: 'stale', key: `stale:${s.device_id}:${today}`, need: { user: s.user_id }, push: {
        title: 'Changes not sent yet', body: `Changes made on ${where} ${days} days ago have not reached the cloud. Open StayLog there with a connection.`,
        url: './#open=cloud', tag: `stale-${s.device_id}` } });
    }
    if (Number(s.conflicts) > 0)
      out.push({ alert: 'syncConflict', key: `conflict:${s.device_id}:${today}`, need: { user: s.user_id }, push: {
        title: Number(s.conflicts) === 1 ? 'A change to look at' : `${s.conflicts} changes to look at`,
        body: `Something you changed on ${where} was also changed elsewhere. Open StayLog to choose which to keep.`,
        url: './#open=cloud', tag: `conflict-${s.device_id}` } });
  }
  // The encrypted backup: none in 3 days (quiet until the first exists). Owners only.
  const last = (await d.get(`backups?${T}&select=created_at&order=created_at.desc&limit=1`) || [])[0];
  if (last && Date.parse(last.created_at) < nowMs - BACKUP_DAYS * 86400e3) {
    const days = Math.floor((nowMs - Date.parse(last.created_at)) / 86400e3);
    out.push({ alert: 'backup', key: `backup:${today}`, need: { ownerOnly: true }, push: {
      title: 'No backup for ' + days + ' days', body: 'The last encrypted backup was ' + days + ' days ago. Open StayLog with a connection to back up.',
      url: './#open=backup', tag: 'backup' } });
  }
  // v74: the free trial ends tomorrow (day 6 of 7, on the account's clock). Owners only.
  if (a.status === 'trialing' && a.trial_ends_at && Date.parse(a.trial_ends_at) > nowMs && localParts(a.time_zone, Date.parse(a.trial_ends_at)).date === tomorrow)
    out.push({ alert: 'trial', key: `trial:${a.id}:${a.trial_ends_at.slice(0, 10)}`, need: { ownerOnly: true }, push: {
      title: 'Your free trial ends tomorrow',
      body: 'Subscribe in Account settings to keep adding bookings. Your data stays safe either way, and you can always view and export it.',
      url: './#open=account', tag: 'trial' } });
  return out;
}

// At most `limit` at once, in the order given; nothing new is started once
// the deadline has passed (those come back undefined).
export async function inPool<T, R>(items: T[], limit: number, deadlineAt: number, clock: () => number,
  work: (item: T, msLeft: number) => Promise<R>): Promise<(R | undefined)[]> {
  const out: (R | undefined)[] = new Array(items.length).fill(undefined);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const left = deadlineAt - clock();
      if (left <= 0) return;
      const i = next++;
      out[i] = await work(items[i], left);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  return out;
}
async function allAccounts(d: ReturnType<typeof db>): Promise<Account[]> {
  const out: Account[] = [];
  const cols = 'id,name,time_zone,currency,pays_directly_sources,plan,status,trial_ends_at,inactive_since,deletion_requested_at,deleted_at';
  for (let from = 0; ; from += 1000) {
    const page = await d.get(`accounts?select=${cols}&order=id&limit=1000&offset=${from}`) || [];
    out.push(...page);
    if (page.length < 1000) return out;
  }
}
// v74: accounts whose trial or plan has ended get no reminders (Postgres
// decides, 12-plans.sql). One call for every account: if it fails, the run
// stops (v80: fails closed, rather than remind everyone).
async function readOnlyOf(d: ReturnType<typeof db>, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows: { account_id: string; can_write: boolean }[] = await d.rpc('accounts_can_write', { p_accounts: ids }) || [];
  return new Set(rows.filter(r => r.can_write === false).map(r => r.account_id));
}

// ── the handler ──────────────────────────────────────────────────────────────
export async function handle(req: Request, env: Env, fetchImpl: Fetch = fetch as unknown as Fetch, nowMs = Date.now()): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'function is missing its Supabase settings' }, 500);
  const d = db(env, fetchImpl);
  const body = await req.json().catch(() => ({}));
  try { await d.model(); } catch (e) {
    const msg = (e as Error)?.message || String(e);
    console.log(`notify: stopped — which model is live could not be read: ${msg}`);
    return json({ error: 'which model is live could not be read', detail: msg }, 503);
  }
  try { return await answer(); } catch (e) {
    const msg = (e as Error)?.message || String(e);
    console.log(`notify: run stopped — ${msg}`);
    return json({ error: 'the run stopped', detail: msg }, 500);
  }
  async function answer(): Promise<Response> {
  // One reminder for a tenant, to each of its recipients, by their own choices.
  // New model: the recipients are the members the reminder's need routes to.
  const team = new Map<string, Member[]>();
  const toAll = async (tenant: string, key: string, alert: string, push: Push, need: Need = {}) => {
    const out: unknown[] = [];
    const targets: Target[] = d.stay ? routes(await teamOf(d, tenant, team), need).map(user => ({ tenant, user })) : await d.recipients(tenant);
    for (const t of targets) {
      if (!(await prefsOf(d, t))[alert]) { out.push({ key, user: t.user, skipped: 'turned off' }); continue; }
      out.push({ key, user: t.user, ...(await deliver(t, key, alert, push, d, env, fetchImpl, nowMs)) });
    }
    return out;
  };

  const given = req.headers.get('x-cron-secret') || '';
  if (given) {
    if (!env.PUSH_CRON_SECRET || !sameText(given, String(env.PUSH_CRON_SECRET))) return json({ error: 'not allowed' }, 401);
    if (body && body.job === 'daily' && d.stay) {
      // New model (v69): the cron runs hourly; each account is handled from
      // 9 AM on its own clock (a missed hour is caught by the next one; each
      // reminder's key is per day, so it still goes once). Accounts are
      // paged, a few at a time, each on its own: one failing stops no other.
      await d.del(`push_log?sent_at=lt.${new Date(nowMs - KEEP_LOG_DAYS * 86400e3).toISOString()}`).catch(() => {});
      let due = (await allAccounts(d)).filter(a => body.force === true || localParts(a.time_zone, nowMs).hour >= DAILY_HOUR);
      const ro = await readOnlyOf(d, due.map(a => a.id));
      const skipped = due.filter(a => ro.has(a.id)).map(a => ({ account: a.id, reason: 'read_only' }));
      for (const x of skipped) console.log(`notify: account ${x.account} skipped — read-only (trial or plan ended)`);
      const report: unknown[] = [], failed: { account: string; error: string }[] = [];
      // v84: a read-only account still hears that it is about to be deleted
      for (const a of due.filter(a => ro.has(a.id))) {
        try { for (const item of deletionPushes(a, nowMs, true)) report.push(...await toAll(a.id, item.key, item.alert, item.push, item.need)); }
        catch (e) { const msg = (e as Error)?.message || String(e); console.log(`notify: account ${a.id} failed — ${msg}`); failed.push({ account: a.id, error: msg }); }
      }
      due = due.filter(a => !ro.has(a.id));
      await inPool(due, POOL, Infinity, () => nowMs, async a => {
        try {
          for (const item of [...await accountDaily(a, d, nowMs), ...deletionPushes(a, nowMs, false)]) report.push(...await toAll(a.id, item.key, item.alert, item.push, item.need));
        } catch (e) {
          const msg = (e as Error)?.message || String(e);
          console.log(`notify: account ${a.id} failed — ${msg}`);
          failed.push({ account: a.id, error: msg });
        }
      });
      return json({ ok: true, job: 'daily', accounts: due.length, report, ...(failed.length ? { failed } : {}), ...(skipped.length ? { skipped } : {}) });
    }
    if (body && body.job === 'daily') {
      // Everyone with a device, and everyone whose phone syncs: the inbox keeps
      // a reminder even when no device is left to take it.
      // New model: every account with an active owner.
      const owners = d.stay
        ? [...new Set((await d.get('members?role=eq.owner&active=is.true&select=account_id') || []).map((m: { account_id: string }) => m.account_id))] as string[]
        : [...new Set([...(await d.get('push_subscriptions?select=owner_id') || []),
                       ...(await d.get('sync_status?select=owner_id').catch(() => []) || [])]
            .map((s: { owner_id: string }) => s.owner_id).filter(Boolean))] as string[];
      // Housekeeping: the log keeps 60 days (the inbox shows 30).
      await d.del(`push_log?sent_at=lt.${new Date(nowMs - KEEP_LOG_DAYS * 86400e3).toISOString()}`).catch(() => {});
      const report: unknown[] = [];
      for (const owner of owners)
        for (const item of await dailyPushes(owner, d, nowMs)) report.push(...await toAll(owner, item.key, item.alert, item.push));
      return json({ ok: true, job: 'daily', report });
    }
    if (body && body.job === 'new-bookings') {
      const report: unknown[] = [];
      for (const item of await newBookingPushes(body.events, d, nowMs, body.account)) {
        if (item.skipped) report.push({ key: item.key, skipped: item.skipped });
        else report.push(...await toAll(item.owner, item.key, item.alert, item.push, item.need));
        // New model: settled, sent or not (a push already claimed is not sent twice).
        if (item.settle) await d.patch(item.settle + '&announced_at=is.null', { announced_at: new Date(nowMs).toISOString() }).catch(() => {});
      }
      return json({ ok: true, job: 'new-bookings', report });
    }
    if (body && body.table) {
      const ev = await eventPush(body, d);
      if (!ev) return json({ ok: true, skipped: 'not a new mark' });
      const sent = await toAll(ev.owner, ev.key, ev.alert, ev.push, ev.need) as Record<string, unknown>[];
      if (sent.length && sent.every(x => x.skipped === 'turned off')) return json({ ok: true, skipped: 'turned off' });
      return json({ ok: true, key: ev.key, ...(sent.find(x => !x.skipped) || sent[0] || {}), recipients: sent.length });
    }
    return json({ error: 'unknown job' }, 400);
  }

  // The app: a signed-in owner asking for a test push to his own devices.
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'not allowed' }, 401);
  const who = await fetchImpl(`${d.base}/auth/v1/user`, { headers: { apikey: d.key, Authorization: `Bearer ${token}` } });
  const user = who.ok ? await who.json().catch(() => null) : null;
  if (!user || !user.id) return json({ error: 'not allowed' }, 401);
  if (!body || body.job !== 'test') return json({ error: 'unknown job' }, 400);
  const test = { title: 'StayLog test', body: 'Notifications are on for this device.', url: './#open=menu', tag: 'test' };
  // Only the device that asked (v69), when it says which; else all of theirs.
  const endpoint = typeof body.endpoint === 'string' && body.endpoint ? body.endpoint : undefined;
  if (!d.stay) return json({ ok: true, ...(await deliver({ tenant: String(user.id), user: String(user.id) }, null, 'test', test, d, env, fetchImpl, nowMs, endpoint)) });
  // New model: their own devices, in each account they belong to.
  const accts = await d.get(`members?user_id=eq.${user.id}&active=is.true&select=account_id`) || [];
  let sent = 0, gone = 0;
  for (const a of accts) {
    const r = await deliver({ tenant: a.account_id, user: String(user.id) }, null, 'test', test, d, env, fetchImpl, nowMs, endpoint);
    sent += r.sent; gone += r.gone;
  }
  return json({ ok: true, sent, gone, ...(sent || gone ? {} : { skipped: 'no devices' }) });
  }
}

// deno-lint-ignore no-explicit-any
declare const Deno: any;
if (typeof Deno !== 'undefined' && Deno.serve) {
  Deno.serve((req: Request) => handle(req, {
    SUPABASE_URL: Deno.env.get('SUPABASE_URL'),
    SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    VAPID_PUBLIC_KEY: Deno.env.get('VAPID_PUBLIC_KEY'),
    VAPID_PRIVATE_KEY: Deno.env.get('VAPID_PRIVATE_KEY'),
    VAPID_SUBJECT: Deno.env.get('VAPID_SUBJECT'),
    PUSH_CRON_SECRET: Deno.env.get('PUSH_CRON_SECRET'),
  }));
}
