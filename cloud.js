/* StayLog · cloud sync
   ────────────────────────────────────────────────────────────────────────────
   Your phone stays the master copy. IndexedDB is written first and the app
   works exactly as it always has with no signal; the cloud is caught up
   afterwards, whenever there is a connection.

   Sync is a whole-state push rather than a queue of operations. With one
   person writing, a queue buys nothing and can drift out of step with the data
   it describes; re-stating the truth is idempotent and cannot half-apply. The
   volumes here are a few hundred rows, so the cost is a rounding error.

   Deletes are reconciled rather than tracked: after pushing what exists, any
   row the server still has and this phone does not is tombstoned. That means
   no delete path in the app has to remember to tell the cloud anything.

   What is deliberately NOT sent: guest ID photographs. They are in the local
   record and in no mapper below, so they cannot leave the device by accident.
   ──────────────────────────────────────────────────────────────────────────── */
(function () {
  'use strict';

  const CFG = window.STAYLOG_CLOUD || {};
  const SDK = './vendor/supabase.umd.js';
  const LAST_SYNC = 'staylog_last_sync';
  // ── Whose data, and which phone (v60, review 1.7 and 1.8) ───────────────────
  // The phone's data belongs to the login that first synced it (OWNER_KEY).
  // Signing in as anyone else is refused while the phone holds data: pushing
  // it would put one owner's records into another's account and tombstone
  // theirs. And only one phone syncs an account (DEVICE_KEY, recorded in
  // sync_status.device_id): a second phone pauses until told "this is now my
  // only phone", because two whole-state pushes delete each other's rows.
  const OWNER_KEY = 'staylog_owner', DEVICE_KEY = 'staylog_device';
  const OTHER_LOGIN = 'This phone\u2019s StayLog belongs to another login. Sign in with that one — your data is safe on this phone.';
  const lsGet = k => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
  const lsSet = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} };
  const newId = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2);
  function deviceId() { let d = lsGet(DEVICE_KEY); if (!d) { d = newId(); lsSet(DEVICE_KEY, d); } return d; }
  const deviceLabel = () => { const ua = navigator.userAgent || '';
    return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android phone' : 'this browser'; };
  // A login may take this phone when the phone is already its, unclaimed, or empty.
  function mayUse(userId) {
    const bound = lsGet(OWNER_KEY);
    if (!bound || bound === userId) return true;
    const d = window.STAYLOG_GET_DATA && window.STAYLOG_GET_DATA();
    return !!d && isEmpty(d);
  }
  let devicePaused = null, takeover = false;
  // Retired: the cloud says this version is too old (public.app_status, set at
  // the cutover to the new cloud). It stops syncing and the app asks to be
  // reopened — once, plainly, not as a failing sync. Before security-v60.sql
  // the table is missing, and nothing is retired.
  let retired = false;
  const myVersion = () => Number(String(window.STAYLOG_APP_VERSION || '').replace(/^v/, '')) || 0;
  // Which model is live (v62, stay/05-migrate.sql adds the column): 'public'
  // (the old tables), 'stay' (switched over), or '' before 05 has run.
  let model = '';
  async function checkRetired(c) {
    let { data, error } = await c.from('app_status').select('min_version,model').eq('id', 1);
    if (error) { ({ data, error } = await c.from('app_status').select('min_version').eq('id', 1)); model = ''; }
    else if (data && data[0]) model = data[0].model || 'public';
    if (error || !data || !data[0]) return retired;
    retired = myVersion() < (Number(data[0].min_version) || 0);
    return retired;
  }
  async function refreshModel() {
    try { await checkRetired(await client()); } catch {}
    return model;
  }

  let sb = null;          // supabase client, once the SDK is loaded
  let session = null;     // current auth session, if signed in
  let dirty = false;      // local changes not yet pushed
  let pushing = false;
  let queued = false;     // a push asked for while one was already running
  let timer = null;
  let lastError = '';
  let held = 0;           // marks waiting on a daily wage being set
  let attError = '';      // attendance trouble, kept apart from sync trouble
  let brake = null;       // what the last stopped push would have deleted
  // Rows this phone keeps but the cloud no longer mirrors (the first minimal
  // sync takes them out): said once in the cloud panel, never asked about.
  const EXPLAINED = 'staylog_minimal_explained';
  const explained = () => { try { return !!localStorage.getItem(EXPLAINED); } catch { return false; } };
  let privacyNote = null;
  let declinedSig = '';   // that same set of deletions, already refused once
  // What the last drain actually did. Without this the only way to find out
  // why a mark did not become an expense is to read the database by hand,
  // which is not a thing the app should ask of anybody.
  // Kept on disk, not only in memory. These used to reset on every launch, so
  // the check that runs at boot — which finds nothing, because everything has
  // already been converted — was the only thing the panel ever had to report.
  // It said "nothing waiting" forever, whatever had happened earlier.
  const ATT_LOG_KEY = 'staylog_att_log';
  const blankLog = () => ({ at: '', found: 0, created: 0, stamped: 0, pending: 0,
                            cloudMarks: 0, removed: 0, names: [] });
  const loadLog = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
  const saveLog = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  let attLog  = loadLog(ATT_LOG_KEY) || blankLog();
  // What the last drain that actually DID something did. Separate, because
  // creating an expense marks the data dirty, which schedules another push a
  // few seconds later, whose drain finds nothing — and used to overwrite the
  // record of the conversion that had just happened. The panel then said
  // "nothing waiting" seconds after converting a mark, which is how a working
  // conversion came to look like a failure.
  const ATT_LAST_KEY = 'staylog_att_last';
  let attLast = loadLog(ATT_LAST_KEY) || { at: '', created: 0, names: [] };
  // What the calendar import has done, per feed. Kept on disk for the same
  // reason as attLog: the sync that adds a booking schedules another one a
  // few seconds later, which finds nothing and would otherwise wipe the record.
  // null until the tables exist.
  const ICAL_LOG_KEY = 'staylog_ical_log';
  let icalLog = loadLog(ICAL_LOG_KEY);

  const num = v => (v === '' || v == null ? null : Number(v));
  const str = v => (v == null || v === '' ? null : String(v));
  const dat = v => (v ? String(v).slice(0, 10) : null);
  const ID_OK = /^[A-Za-z0-9_-]{1,64}$/;   // ids the app generates; anything else is not ours

  // ── What goes up: an allowlist ─────────────────────────────────────────────
  // The full data lives on this phone, and encrypted in the backup (backup.js).
  // The cloud mirrors only what something online needs: Laxmi's page
  // (staff_calendar, staff_standing), the attendance / utensil / calendar
  // drains, and the notify alerts. MIRROR names every column that may leave the
  // phone, per table; push() sends exactly those and nothing else, so a field
  // not on the list — a guest's name, a note, a new field added next year —
  // cannot reach Supabase. Change this list only with the table in CLAUDE.md.
  const MIRROR = {
    properties:      ['id', 'owner_id', 'name'],
    staff:           ['id', 'owner_id', 'name'],
    bookings:        ['id', 'owner_id', 'property_id', 'check_in', 'check_out', 'guests', 'status', 'balance_due'],
    loans:           ['id', 'owner_id', 'staff_id', 'principal', 'installment_amount', 'disbursed_on', 'first_due_date', 'status'],
    loan_repayments: ['id', 'owner_id', 'loan_id', 'amount'],
    expenses:        ['id', 'owner_id', 'staff_id', 'description', 'date', 'amount', 'gross_amount', 'loan_deduction', 'paid', 'wage_kind'],
  };
  // Which of the phone's rows have a cloud copy at all: only staff payouts
  // (Laxmi's page reads them), and only loans made to staff.
  const MIRRORED = {
    expenses: e => !!e.staffId,
    loans: l => !!l.staffId,
  };
  const pick = (row, cols) => { const o = {}; cols.forEach(c => { if (row[c] !== undefined) o[c] = row[c]; }); return o; };
  // The phone's names for those columns. Written out by hand: this is the file
  // to read to answer "what of mine is up there".
  const MAP = {
    properties: (p, owner) => ({ id: p.id, owner_id: owner, name: p.name }),
    staff: (s, owner) => ({ id: s.id, owner_id: owner, name: s.name }),
    bookings: (b, owner) => ({
      id: b.id, owner_id: owner, property_id: str(b.propertyId),
      check_in: dat(b.checkIn), check_out: dat(b.checkOut), guests: num(b.guests) || 1,
      status: b.status || 'confirmed',
      // For the checkout-tomorrow alert, instead of the amounts: what is owed,
      // worked out here by the app's own rule. Only for guests who pay us
      // (Direct, Booking.com); empty for every other platform.
      balance_due: num(window.STAYLOG_BALANCE_DUE ? window.STAYLOG_BALANCE_DUE(b) : null),
    }),
    loans: (l, owner) => ({
      id: l.id, owner_id: owner, staff_id: l.staffId,
      principal: num(l.principal), installment_amount: num(l.installmentAmount),
      disbursed_on: dat(l.disbursedOn), first_due_date: dat(l.firstDueDate), status: l.status || 'active',
    }),
    loan_repayments: (r, owner) => ({ id: r.id, owner_id: owner, loan_id: r.loanId, amount: num(r.amount) }),
    expenses: (e, owner) => ({
      id: e.id, owner_id: owner, staff_id: str(e.staffId), description: e.description, date: dat(e.date),
      amount: num(e.amount) || 0, gross_amount: num(e.grossAmount), loan_deduction: num(e.loanDeduction) || 0,
      paid: !!e.paid, wage_kind: str(e.wageKind),
    }),
  };
  const up = (table, x, owner) => pick(MAP[table](x, owner), MIRROR[table]);

  // Columns added by a script run by hand. Until it has run, Supabase refuses
  // any row that names them, which would stop every sync; so a push that hits
  // that refusal drops the column and carries on, and the cloud panel names
  // the script. The phone keeps everything regardless.
  const LATER_COLUMNS = {
    expenses: { wage_kind: 'supabase/checkout-wage.sql' },
    bookings: { balance_due: 'supabase/minimal-cloud.sql' },
  };
  let schemaBehind = '';   // the script(s) to run, while the database lacks their columns
  // Supabase names one missing column per refusal; this says which, if any.
  const missingColumn = (err, cols) => !err || !/column|schema cache|PGRST204|42703/i.test(`${err.code || ''} ${err.message || ''}`)
    ? null
    : cols.find(c => new RegExp(`'${c}'|"${c}"|\\b${c}\\b`).test(`${err.message || ''} ${err.details || ''}`)) || null;
  // The old private columns still marked NOT NULL refuse a row without them.
  const MINIMAL_SQL = 'supabase/minimal-cloud.sql';
  const notNullRefusal = err => !!err && (err.code === '23502' || /not-null|null value in column/i.test(err.message || ''));

  // Parents before children: loans need staff, repayments need loans.
  const ORDER = ['properties', 'staff', 'loans', 'loan_repayments', 'expenses', 'bookings'];

  // ── SDK, loaded only when it is actually needed ────────────────────────────
  let sdkPromise = null;
  function loadSDK() {
    if (window.supabase?.createClient) return Promise.resolve(window.supabase);
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = SDK;
      s.onload = () => window.supabase?.createClient ? res(window.supabase) : rej(new Error('sdk'));
      s.onerror = () => { sdkPromise = null; rej(new Error('sdk')); };
      document.head.appendChild(s);
    });
    return sdkPromise;
  }

// Every request to Supabase is made with cache:'no-store'. The service worker
  // already leaves the API alone; this is the second, independent layer, so a
  // stale answer cannot come back from the browser's own HTTP cache either.
  // Live data is fetched live, or not at all.
  const noStoreFetch = (input, init) => fetch(input, Object.assign({}, init, { cache: 'no-store' }));

  async function client() {
    if (sb) return sb;
    if (!CFG.url || !CFG.publishableKey) throw new Error('cloud-config.js is missing its values');
    const lib = await loadSDK();
    sb = lib.createClient(CFG.url, CFG.publishableKey, {
      auth: { persistSession: true, autoRefreshToken: true },
      global: { fetch: noStoreFetch },
    });
    return sb;
  }

  // ── Auth ───────────────────────────────────────────────────────────────────
  async function restoreSession() {
    try {
      const c = await client();
      const { data } = await c.auth.getSession();
      session = data.session || null;
      checkRetired(c).then(r => { if (r) notify(); }).catch(() => {});
      if (session && !mayUse(session.user.id)) {      // kept from before v60: let go, quietly
        await c.auth.signOut().catch(() => {});
        session = null; lastError = OTHER_LOGIN;
      }
      return session;
    } catch { return null; }
  }

  async function signIn(email, password) {
    const c = await client();
    const { data, error } = await c.auth.signInWithPassword({ email: email.trim(), password });
    if (error) throw error;
    if (!mayUse(data.session.user.id)) {
      await c.auth.signOut().catch(() => {});
      session = null;
      throw new Error(OTHER_LOGIN);
    }
    session = data.session;
    lastError = '';
    checkIn(true);
    return session;
  }

  // Signing out forgets what belonged to that login's cloud: the backup key
  // (the next login sets its own), the logs, the inbox cache and this phone's
  // push subscription. The phone's data and which login owns it stay.
  async function signOut() {
    try {
      if (session && navigator.serviceWorker) {
        // ready never settles where no worker is registered: give up after 1.5 s
        const reg = await Promise.race([navigator.serviceWorker.ready.catch(() => null), new Promise(r => setTimeout(() => r(null), 1500))]);
        const sub = reg && reg.pushManager && await reg.pushManager.getSubscription().catch(() => null);
        if (sub) { await pushRemove(sub.endpoint).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
      }
    } catch {}
    try { const c = await client(); await c.auth.signOut(); } catch {}
    session = null;
    try { if (window.StayLogBackup && window.StayLogBackup.forgetKey) await window.StayLogBackup.forgetKey(); } catch {}
    [LAST_SYNC, ATT_LOG_KEY, ATT_LAST_KEY, ICAL_LOG_KEY, UT_LAST_KEY, 'staylog_inbox', 'staylog_backup_log'].forEach(k => lsSet(k, ''));
    devicePaused = null; takeover = false;
    notify();
  }

  // ── Push ───────────────────────────────────────────────────────────────────
  // What the phone holds per table (`all`), and of it what the cloud mirrors
  // (`sets`). A row in `all` but not in `sets` is left out on purpose.
  function collect(data) {
    const reps = [];
    (data.loans || []).forEach(l => (l.repayments || []).forEach(r =>
      reps.push({ ...r, loanId: l.id, _staffLoan: MIRRORED.loans(l) })));
    const all = {
      properties: data.properties || [],
      staff: data.staff || [],
      bookings: data.bookings || [],
      loans: data.loans || [],
      loan_repayments: reps,
      expenses: data.expenses || [],
    };
    const sets = {};
    for (const t of Object.keys(all)) sets[t] = all[t].filter(x =>
      t === 'loan_repayments' ? x._staffLoan : (MIRRORED[t] ? MIRRORED[t](x) : true));
    return { sets, all };
  }
  // Nothing at all on the phone: a new phone, or one not yet restored. Its sync
  // must never take anything out of the cloud.
  const isEmpty = data => ['properties', 'bookings', 'expenses', 'staff', 'loans']
    .every(t => !((data && data[t]) || []).length);

  // ── Attendance ─────────────────────────────────────────────────────────────
  // The one table she writes and this phone does not own. It is deliberately
  // absent from ORDER and MAP above, which is what keeps the tombstone pass in
  // push() from deleting the marks she made while this phone was not looking.
  //
  // Draining is one-way: a mark becomes an unpaid wage expense here, the
  // server row is stamped with that expense's id, and a stamped row is never
  // looked at again. Delete the expense afterwards and it stays deleted.
  //
  // The expense id is derived from the mark id rather than generated, so
  // re-running this after a half-finished drain rewrites the same expense
  // instead of making a second one.
  const expenseIdFor = markId => 'wag_' + String(markId).replace(/^att_/, '');
  const prettyDate = iso => {
    const d = new Date(iso + 'T00:00:00');
    return isNaN(d) ? iso : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  };

  // Nothing in here may break the push. Attendance is an addition; if the
  // table is not there yet, or the request fails, or the app is an older build
  // than the database, the rest of the sync has to carry on exactly as before.
  async function drainAttendance(c, owner, data) {
    try {
      return await drainAttendanceInner(c, owner, data);
    } catch (err) {
      // Framed where it is raised, so the panel can print whatever it is given
      // verbatim — a stamp failure explains itself and does not want this.
      attError = 'Could not read the marks — ' + ((err && err.message) || String(err));
      attLog = Object.assign(blankLog(), { at: new Date().toISOString() });
      saveLog(ATT_LOG_KEY, attLog);
      return false;
    }
  }

  async function drainAttendanceInner(c, owner, data) {
    held = 0; attError = '';
    const { data: marks, error } = await c.from('attendance')
      .select('id,staff_id,date').eq('owner_id', owner)
      .is('deleted_at', null).is('expense_id', null).order('date', { ascending: true });
    if (error) throw error;
    // Every mark, not only the unconverted ones. Without the full picture the
    // app cannot say "six in the cloud, four here" — which is the question
    // actually being asked when a day appears to have gone missing.
    const { data: allMarks } = await c.from('attendance')
      .select('id,staff_id,date,expense_id').eq('owner_id', owner)
      .is('deleted_at', null).order('date', { ascending: false }).limit(400);

    // Reconciliation runs whether or not there is anything to convert — when
    // every mark is already ticked off there is still a question worth
    // answering, which is whether an expense has since gone missing here.
    const haveExpense = id => (data.expenses || []).some(e => e.id === expenseIdFor(id));
    attLog = Object.assign(blankLog(), {
      at: new Date().toISOString(),
      found: (marks || []).length,
      cloudMarks: (allMarks || []).length,
      removed: (allMarks || []).filter(m => m.expense_id && !haveExpense(m.id)).length });
    if (!marks || !marks.length) { saveLog(ATT_LOG_KEY, attLog); return false; }

    // What counts as "already done" is whether the EXPENSE exists here, not
    // whether this phone once wrote the mark down. The old check asked the
    // bookkeeping list, so a mark whose expense had since gone — deleted, or
    // lost to a restore that replaced expenses but not that list — was skipped
    // for good: never rebuilt, only re-stamped. That is how a day in the cloud
    // ends up with nothing to show for it here.
    const make = [];
    const stamp = [];

    for (const m of marks) {
      if (haveExpense(m.id)) {          // the expense is here; only the tick-off is outstanding
        stamp.push(m.id);
        continue;
      }
      const st = (data.staff || []).find(x => x.id === m.staff_id);
      // The day's rate: the checkout-day wage when a guest leaves that day
      // (app.js wageFor, one rule for new days and re-pricing), else the daily.
      const w = !st ? null : window.STAYLOG_WAGE_FOR
        ? window.STAYLOG_WAGE_FOR(st, m.date, data.bookings || [])
        : { kind: 'daily', amount: Number(st.dailyWage) };
      // No rate yet is not a reason to invent a figure, and not a reason to
      // drop the mark. It waits, and the cloud panel says how many are waiting.
      if (!st || !(Number(w.amount) > 0)) { held++; continue; }
      make.push({ mark: m, staff: st, rate: Number(w.amount), kind: w.kind });
    }


    if (make.length && window.STAYLOG_APPLY) {
      const ok = window.STAYLOG_APPLY(d => {
        d.attendance = d.attendance || [];
        for (const { mark, staff, rate, kind } of make) {
          const eid = expenseIdFor(mark.id);
          if (!d.expenses.some(e => e.id === eid)) {
            d.expenses.push({
              id: eid,
              propertyId: (d.properties[0] || {}).id || '',
              description: `Wage — ${staff.name} · ${prettyDate(mark.date)}${kind === 'checkout' ? ' · checkout day' : ''}`,
              date: mark.date, category: 'staff', staffId: staff.id,
              amount: rate, grossAmount: rate, autoAmount: rate, wageKind: kind,
              loanId: '', loanDeduction: 0, paid: false,
              notes: 'From her attendance mark', fromAttendance: mark.id,
            });
          }
          if (!d.attendance.some(a => a.id === mark.id))
            d.attendance.push({ id: mark.id, staffId: staff.id, date: mark.date, expenseId: eid });
        }
      });
      if (!ok) attError = 'The wage expenses could not be written to this phone. '
                        + 'Nothing is lost in the cloud; try Check now again.';
      if (ok) {
        make.forEach(({ mark }) => stamp.push(mark.id));
        attLog.created = make.length;
        attLog.names = make.map(m => `${m.staff.name} · ${prettyDate(m.mark.date)}`);
        attLast = { at: attLog.at, created: attLog.created, names: attLog.names.slice() };
        saveLog(ATT_LAST_KEY, attLast);
      }
    }

    // Stamp last. If this fails the local side is already correct, and the
    // next drain finds the mark in data.attendance and only retries the stamp.
    // A failure here used to be swallowed, which left a mark that looked
    // unconverted in the database while its expense already existed — and
    // nothing anywhere said so.
    for (const id of stamp) {
      // .select() so the reply says which rows were actually updated. Without
      // it an update matching NO rows is indistinguishable from one that
      // worked, and a mark that never got ticked off counted as ticked off.
      const { data: hit, error: sErr } = await c.from('attendance')
        .update({ expense_id: expenseIdFor(id) })
        .eq('id', id).eq('owner_id', owner).select('id');
      // One bad row must not stop the others being ticked off.
      if (sErr) {
        attError = 'Some marks could not be ticked off in the cloud — '
                 + (sErr.message || sErr) + '. The expenses are safe; it retries at the next sync.';
        continue;
      }
      if (!hit || !hit.length) {
        attError = 'Ticking a mark off changed nothing — the row was not found. '
                 + 'The expense is safe; tell Rakshit.';
        continue;
      }
      attLog.stamped++;
    }
    // Marks that are spent here but still unstamped in the cloud: the honest
    // count of what is out of step, which the panel reports rather than hiding.
    attLog.pending = Math.max(0, stamp.length - attLog.stamped);
    saveLog(ATT_LOG_KEY, attLog);
    return attLog.stamped > 0;
  }

  // ── Utensil cleaning ───────────────────────────────────────────────────────
  // Beside attendance, built the same way (supabase/utensils.sql): her
  // "I cleaned the utensils today" writes public.utensil_marks through a
  // SECURITY DEFINER function; the table is absent from ORDER and MAP; each
  // mark is drained one way into an unpaid staff expense and stamped. The
  // expense id is the mark id (ute_<staff>_<yyyymmdd>), so a re-run rewrites
  // the same expense and a stamped mark whose expense was deleted stays gone.
  // It is a line of its own beside the day's wage, at the staff member's
  // utensil rate — never re-priced, and never given an invented amount: no
  // rate, and the mark waits and is reported.
  const UT_LAST_KEY = 'staylog_ute_last';
  let utHeld = 0, utError = '', utSetUp = true;
  let utLast = loadLog(UT_LAST_KEY) || { at: '', created: 0, names: [] };
  async function drainUtensils(c, owner, data) {
    try {
      utHeld = 0; utError = '';
      const { data: marks, error } = await c.from('utensil_marks').select('id,staff_id,date')
        .eq('owner_id', owner).is('deleted_at', null).is('expense_id', null).order('date', { ascending: true });
      if (error) {
        // Before utensils.sql has been run the table is not there: a normal state.
        utSetUp = !/does not exist|schema cache|PGRST205|42P01/i.test(`${error.code || ''} ${error.message || ''}`);
        if (utSetUp) utError = 'Could not read the utensil marks — ' + (error.message || error);
        return false;
      }
      utSetUp = true;
      const have = id => (data.expenses || []).some(e => e.id === id);
      const make = [], stamp = [];
      for (const m of marks || []) {
        if (have(m.id)) { stamp.push(m.id); continue; }
        const st = (data.staff || []).find(x => x.id === m.staff_id);
        const rate = Number(st && st.utensilRate);
        if (!st || !(rate > 0)) { utHeld++; continue; }
        make.push({ mark: m, staff: st, rate });
      }
      let made = 0;
      if (make.length && window.STAYLOG_APPLY) {
        const ok = window.STAYLOG_APPLY(d => {
          for (const { mark, staff, rate } of make) {
            if (d.expenses.some(e => e.id === mark.id)) continue;
            d.expenses.push({
              id: mark.id,
              propertyId: (d.properties[0] || {}).id || '',
              description: `Utensil cleaning — ${staff.name} · ${prettyDate(mark.date)}`,
              date: mark.date, category: 'staff', staffId: staff.id,
              amount: rate, grossAmount: rate,
              loanId: '', loanDeduction: 0, paid: false,
              notes: 'From her utensil mark', fromUtensils: mark.id,
            });
          }
        });
        if (!ok) { utError = 'The utensil cleaning could not be written to this phone. Nothing is lost in the cloud.'; return false; }
        make.forEach(({ mark }) => stamp.push(mark.id));
        made = make.length;
        utLast = { at: new Date().toISOString(), created: made,
          names: make.map(m => `${m.staff.name} · ${prettyDate(m.mark.date)}`) };
        saveLog(UT_LAST_KEY, utLast);
      }
      // Stamp last, as attendance does: a failure leaves the expense here and
      // the next drain finds it by id and only retries the stamp.
      for (const id of stamp) {
        const { data: hit, error: sErr } = await c.from('utensil_marks')
          .update({ expense_id: id }).eq('id', id).eq('owner_id', owner).select('id');
        if (sErr || !hit || !hit.length)
          utError = 'Some utensil marks could not be ticked off in the cloud. The expenses are safe; it retries at the next sync.';
      }
      return made > 0;
    } catch (err) {
      utError = 'Could not read the utensil marks — ' + ((err && err.message) || err);
      return false;
    }
  }

  // ── Calendar import (Booking.com / Airbnb) ─────────────────────────────────
  // The Edge Function ical-sync reads the platforms' export links into
  // public.ical_events. Like attendance, that table is absent from ORDER and
  // MAP and is drained one way: event → ordinary booking → event stamped with
  // the booking's id. The stamp is how a booking cancelled here stays
  // cancelled (the feed never revives, moves or re-creates it; one deleted
  // before v55, when deleting was possible, stays deleted), and how a
  // mirrored or hand-entered stay is linked, not doubled.
  const ICAL_COLS = 'feed_id,uid,property_id,platform,start_date,end_date,summary,description,kind,gone_at,imported_booking_id';
  const localToday = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  // Deterministic, and inside ID_OK: a re-run rewrites the same booking.
  function fnv(str, seed) {
    let h = seed >>> 0;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h.toString(16).padStart(8, '0');
  }
  const icalBookingId = e => 'ics_' + fnv(e.feed_id + '|' + e.uid, 2166136261) + fnv(e.uid + '|' + e.feed_id, 33554467);
  const placeholder = platform => `${platform} guest`;

  function importNotes(e) {
    if (e.platform === 'Airbnb') {
      const url = (/(https:\/\/\S*airbnb\S*\/reservations\/\S+)/i.exec(e.description || '') || [])[1];
      const last4 = (/Last 4 Digits\)?:\s*(\d{4})/i.exec(e.description || '') || [])[1];
      return ['Imported from the Airbnb calendar.', url ? `Reservation: ${url}` : '',
              last4 ? `Guest phone ends ${last4}.` : ''].filter(Boolean).join('\n');
    }
    return `Imported from the ${e.platform} calendar. The feed carries no name or amount; fill them in.`;
  }

  // Pure: what the events mean for these bookings. Exposed for the tests.
  //  • Airbnb "Reserved" first: those are certainly stays.
  //  • Then Booking.com, whose events are all "CLOSED - Not available".
  //  • Airbnb blocks last, and they never create a booking: with the two
  //    calendars connected, a block is usually a Booking.com stay seen from
  //    Airbnb's side, or dates closed by hand.
  // An event whose property and exact dates match a live booking is linked to
  // it instead of becoming a second booking. That one rule covers mirrors from
  // the other platform and stays already typed in by hand.
  function planIcal(events, data, today) {
    const bookings = (data.bookings || []).map(b => ({ ...b }));   // copies: the plan writes nothing itself
    const byId = new Map(bookings.map(b => [b.id, b]));
    const props = new Set((data.properties || []).map(p => p.id));
    const rank = e => e.platform === 'Airbnb' && e.kind === 'reserved' ? 0 : e.kind === 'reserved' ? 1 : 2;
    const order = (events || []).slice().sort((a, b) => rank(a) - rank(b) ||
      String(a.start_date).localeCompare(String(b.start_date)) || String(a.uid).localeCompare(String(b.uid)));
    const plan = { create: [], update: [], stamp: [], counts: {
      events: order.length, created: 0, linked: 0, updated: 0, gone: 0, blocks: 0, past: 0, removed: 0, held: 0 } };
    const C = plan.counts;
    // A live booking with these dates; failing that, an import cancelled here
    // on these dates — the other feed's echo of a stay Rakshit cancelled is
    // the same stay, so it links to the cancelled one and is never re-created.
    // Where an import cancelled here now sits, by its own dates and by the
    // dates its linked events show (a platform may move a stay after it was
    // cancelled here; its echo then arrives on the new dates).
    const stayKey = (p, i, o) => p + '|' + i + '|' + o;
    const cancelledAt = new Map();
    for (const b of bookings) if (b.status === 'cancelled' && /^ics_/.test(b.id)) cancelledAt.set(stayKey(b.propertyId, b.checkIn, b.checkOut), b);
    for (const e of order) {
      const b = e.imported_booking_id && byId.get(e.imported_booking_id);
      if (b && b.status === 'cancelled' && /^ics_/.test(b.id) && !e.gone_at) cancelledAt.set(stayKey(e.property_id, e.start_date, e.end_date), b);
    }
    const sameStay = e => bookings.find(b => b.status !== 'cancelled' && b.propertyId === e.property_id &&
        b.checkIn === e.start_date && b.checkOut === e.end_date) ||
      cancelledAt.get(stayKey(e.property_id, e.start_date, e.end_date));
    const patch = (id, fields) => {
      const b = byId.get(id); Object.assign(b, fields);
      const u = plan.update.find(x => x.id === id);
      u ? Object.assign(u.fields, fields) : plan.update.push({ id, fields: { ...fields } });
    };

    for (const e of order) {
      const own = icalBookingId(e);
      if (e.imported_booking_id) {
        const b = byId.get(e.imported_booking_id);
        if (!b) { C.removed++; continue; }               // deleted on purpose; stays deleted
        if (b.id !== own) continue;                      // linked to a mirror or a hand-entered stay
        if (b.status === 'cancelled') continue;          // cancelled here: stays cancelled, untouched by the feed
        if (!e.gone_at && (b.checkIn !== e.start_date || b.checkOut !== e.end_date)) {
          patch(b.id, { checkIn: e.start_date, checkOut: e.end_date, icalMoved: today,
                        icalMovedFrom: { checkIn: b.checkIn, checkOut: b.checkOut } }); C.updated++;
        }
        if (e.gone_at && !b.icalGone && b.status !== 'cancelled') { patch(b.id, { icalGone: true }); C.gone++; }
        if (!e.gone_at && b.icalGone) patch(b.id, { icalGone: false });
        continue;
      }
      if (e.gone_at) continue;
      if (!(e.end_date > today)) { C.past++; continue; }   // history is not imported
      if (!props.has(e.property_id)) { C.held++; continue; }
      const already = byId.get(own);                     // made earlier; only the stamp failed
      const match = already || sameStay(e);
      if (match) {
        // A stay first seen through Booking.com's mirror of Airbnb, still untouched,
        // takes the right name once Airbnb's own event arrives.
        if (match.id !== own && match.status !== 'cancelled' && e.platform === 'Airbnb' && e.kind === 'reserved' &&
            /^ics_/.test(match.id) && match.source !== 'Airbnb' && match.guestName === placeholder(match.source)) {
          patch(match.id, { source: 'Airbnb', guestName: placeholder('Airbnb'), notes: importNotes(e) });
        }
        plan.stamp.push({ feed_id: e.feed_id, uid: e.uid, booking_id: match.id });
        if (!already) C.linked++;
        continue;
      }
      if (e.kind === 'blocked') { C.blocks++; continue; }
      const b = {
        id: own, propertyId: e.property_id, guestName: placeholder(e.platform), phone: '',
        checkIn: e.start_date, checkOut: e.end_date, guests: 1, totalAmount: '', paid: '',
        source: e.platform, status: 'confirmed', notes: importNotes(e),
        idProofType: '', idProofNumber: '', idProofImage: '', importedOn: today,
      };
      plan.create.push(b); bookings.push(b); byId.set(b.id, b);
      plan.stamp.push({ feed_id: e.feed_id, uid: e.uid, booking_id: b.id });
      C.created++;
    }

    // Per feed, worked out from the events and the bookings as they now stand,
    // so the figures are the same whichever sync computed them:
    //   added   — bookings this feed created (including any deleted since)
    //   updated — of those, how many the feed has moved to new dates
    //   removed — stays the feed no longer lists (flagged on their bookings)
    //   matched — events linked to a booking that was already there
    //   deleted — bookings it created that were deleted here, and stay deleted
    // run.* is what this sync itself changed.
    const stampOf = new Map(plan.stamp.map(x => [x.feed_id + '|' + x.uid, x.booking_id]));
    const createdIds = new Set(plan.create.map(b => b.id));
    const moved = new Set(plan.update.filter(u => 'checkIn' in u.fields).map(u => u.id));
    const flagged = new Set(plan.update.filter(u => u.fields.icalGone === true).map(u => u.id));
    plan.feeds = {};
    for (const e of order) {
      const F = plan.feeds[e.feed_id] = plan.feeds[e.feed_id] || { events: 0, added: 0, updated: 0, removed: 0,
        matched: 0, deleted: 0, blocks: 0, run: { added: 0, updated: 0, removed: 0 } };
      F.events++;
      const bid = e.imported_booking_id || stampOf.get(e.feed_id + '|' + e.uid);
      if (!bid) { if (e.kind === 'blocked' && !e.gone_at) F.blocks++; continue; }
      const b = byId.get(bid);
      if (bid === icalBookingId(e)) {
        F.added++;
        if (!b) F.deleted++;
        else if (b.icalMoved) F.updated++;
        if (createdIds.has(bid)) F.run.added++;
        if (moved.has(bid)) F.run.updated++;
        if (flagged.has(bid)) F.run.removed++;
      } else F.matched++;
      if (e.gone_at && b) F.removed++;
    }
    return plan;
  }

  // ── Still open on the other platform ───────────────────────────────────────
  // A stay is safe only once every platform has closed its nights. A feed
  // shows the nights that platform has closed, so a live stay with a night no
  // feed event covers is a night that platform can still sell.
  //
  // A feed is trusted to show dates that came from elsewhere only after it has
  // shown one: whether Booking.com's export carries the Airbnb dates it
  // imports (and the other way round) is not documented, and guessing would
  // mean an alarm on every stay or on none. Until then the check is off for
  // that feed and the panel says so. A feed whose last read failed is skipped:
  // its picture is stale. A stay is never checked against its own platform.
  const nextDay = iso => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);   // a calendar date, not a moment
  };
  // A feed marked `connected` (ical_feeds.connected, supabase/ical-connected.sql)
  // is on a platform linked to the other platform's calendar: it closes those
  // stays itself, and its export leaves the copied dates out (confirmed for
  // Airbnb on the real feed), so stays from the other platform are not
  // checked against it. Direct stays still are.
  const OTHER_PLATFORM = { Airbnb: 'Booking.com', 'Booking.com': 'Airbnb' };
  function coverageGaps(events, feeds, bookings, today) {
    const byId = new Map((bookings || []).map(b => [b.id, b]));
    const out = { gaps: {}, proven: {} };
    for (const f of feeds || []) {
      const live = (events || []).filter(e => e.feed_id === f.id && !e.gone_at);
      const proven = live.some(e => {
        const b = e.imported_booking_id && byId.get(e.imported_booking_id);
        return b && (b.source || 'Direct') !== f.platform;
      });
      out.proven[f.id] = proven;
      if (!proven || !f.last_ok_at || f.last_error) continue;
      for (const b of bookings || []) {
        if (b.status === 'cancelled' || b.propertyId !== f.property_id || (b.source || 'Direct') === f.platform) continue;
        if (f.connected && (b.source || 'Direct') === OTHER_PLATFORM[f.platform]) continue;
        if (!b.checkIn || !b.checkOut || !(b.checkOut > today)) continue;
        const nights = [];
        for (let n = b.checkIn > today ? b.checkIn : today; n < b.checkOut && nights.length < 366; n = nextDay(n)) nights.push(n);
        const open = nights.filter(n => !live.some(e => e.start_date <= n && n < e.end_date));
        if (open.length) (out.gaps[b.id] = out.gaps[b.id] || []).push({ platform: f.platform, open: open.length, nights: nights.length, from: open[0] });
      }
    }
    return out;
  }

  // Nothing here may break the push: before ical.sql has been run the table
  // does not exist, and that is a normal state, not an error to show.
  async function drainIcal(c, owner, data) {
    try {
      const { data: events, error } = await c.from('ical_events').select(ICAL_COLS).eq('owner_id', owner);
      if (error) {
        const missing = /does not exist|schema cache|PGRST205|42P01/i.test(`${error.code || ''} ${error.message || ''}`);
        icalLog = missing ? null : { ...(icalLog || {}), at: new Date().toISOString(), error: 'Could not read the calendars — ' + error.message };
        if (icalLog) saveLog(ICAL_LOG_KEY, icalLog); else try { localStorage.removeItem(ICAL_LOG_KEY); } catch {}
        return false;
      }
      const plan = planIcal(events || [], data, localToday());
      let wrote = false;
      if ((plan.create.length || plan.update.length) && window.STAYLOG_APPLY) {
        wrote = window.STAYLOG_APPLY(d => {
          d.bookings = d.bookings || [];
          for (const b of plan.create) if (!d.bookings.some(x => x.id === b.id)) d.bookings.push({ ...b });
          for (const u of plan.update) { const b = d.bookings.find(x => x.id === u.id); if (b) Object.assign(b, u.fields); }
        });
        if (!wrote) {
          icalLog = { ...(icalLog || {}), at: new Date().toISOString(), ...plan.counts, error: 'The imported bookings could not be written to this phone.' };
          saveLog(ICAL_LOG_KEY, icalLog);
          return false;
        }
      }
      // Stamp last, as attendance does: if it fails, the next run finds the
      // booking by its id and only retries the stamp.
      let stampErr = '';
      for (const s of plan.stamp) {
        const { error: e2 } = await c.from('ical_events').update({ imported_booking_id: s.booking_id })
          .eq('owner_id', owner).eq('feed_id', s.feed_id).eq('uid', s.uid);
        if (e2) stampErr = e2.message || String(e2);
      }
      const at = new Date().toISOString();
      const before = (icalLog && icalLog.feeds) || {};
      const feeds = {};
      for (const [fid, F] of Object.entries(plan.feeds)) {
        const changed = F.run.added || F.run.updated || F.run.removed;
        feeds[fid] = { ...F, lastChange: changed ? { at, ...F.run } : (before[fid] && before[fid].lastChange) || null };
      }
      // The still-open check, on the bookings and stamps as they now stand.
      let cover = null;
      const { data: feedRows, error: fErr } = await selectFeeds(c, owner, 'id,property_id,platform,last_ok_at,last_error');
      if (!fErr) {
        const stamped = new Map(plan.stamp.map(x => [x.feed_id + '|' + x.uid, x.booking_id]));
        const evs = (events || []).map(e => ({ ...e,
          imported_booking_id: e.imported_booking_id || stamped.get(e.feed_id + '|' + e.uid) || null }));
        const now = (wrote && window.STAYLOG_GET_DATA && window.STAYLOG_GET_DATA()) || data;
        cover = coverageGaps(evs, feedRows || [], now.bookings || [], localToday());
      }
      icalLog = { at, ...plan.counts, feeds,
        gaps: cover ? cover.gaps : (icalLog && icalLog.gaps) || {},
        proven: cover ? cover.proven : (icalLog && icalLog.proven) || {},
        error: stampErr ? 'Imported, but could not mark it done in the cloud — ' + stampErr : '' };
      saveLog(ICAL_LOG_KEY, icalLog);
      return wrote;
    } catch (err) {
      icalLog = { ...(icalLog || {}), at: new Date().toISOString(), error: 'Could not read the calendars — ' + ((err && err.message) || err) };
      saveLog(ICAL_LOG_KEY, icalLog);
      return false;
    }
  }

  // Reads ical_feeds with `connected` when ical-connected.sql has run, and
  // without it (every feed then counts as not connected) until it has.
  const CONNECTED_SQL = 'supabase/ical-connected.sql';
  const columnMissing = e => /column|42703|PGRST204/i.test(`${(e && e.code) || ''} ${(e && e.message) || ''}`);
  async function selectFeeds(c, owner, cols) {
    const r = await c.from('ical_feeds').select(cols + ',connected').eq('owner_id', owner);
    if (!r.error || !columnMissing(r.error)) return r;
    const r2 = await c.from('ical_feeds').select(cols).eq('owner_id', owner);
    return r2.error ? r2 : { data: (r2.data || []).map(f => ({ ...f, connected: false, connectedMissing: true })), error: null };
  }
  // In the new model (sync.js active) these tables are in `stay`, by account
  // (and, for a person's own devices, choices and inbox, by user too).
  const stayAcct = () => (window.StayLogSync && window.StayLogSync.isActive()) ? window.StayLogSync.model().account : null;
  const T = (c, table) => stayAcct() ? c.schema('stay').from(table) : c.from(table);
  // Feed links live only in the cloud: they are read by the function there.
  async function listFeeds() {
    if (!session) throw new Error('not signed in');
    const c = await client();
    const cols = 'id,property_id,platform,url,last_fetched_at,last_ok_at,last_error,last_count';
    const acct = stayAcct();
    const { data, error } = acct ? await c.schema('stay').from('ical_feeds').select('*').eq('account_id', acct)
      : await selectFeeds(c, session.user.id, cols);
    if (error) throw error;
    // v78: a link held encrypted (url_enc) is opened for its owner
    if (acct && (data || []).some(f => f.url_enc != null)) {
      const { data: open, error: e2 } = await c.schema('stay').rpc('open_rows', { p_table: 'ical_feeds', p_rows: data });
      if (e2) throw e2;
      return (open || []).map(f => { const { url_enc, ...rest } = f; return rest; });
    }
    return (data || []).map(f => { const { url_enc, ...rest } = f; return rest; });
  }
  // "<platform> is connected to <other>'s calendar", per feed. The owner may
  // update this (and the link) but never the function's fetch record.
  async function setFeedConnected(feedId, on) {
    if (!session) throw new Error('not signed in');
    const c = await client();
    const acct = stayAcct();
    const { error } = await T(c, 'ical_feeds').update({ connected: !!on })
      .eq(acct ? 'account_id' : 'owner_id', acct || session.user.id).eq('id', feedId);
    if (error) throw new Error(columnMissing(error) ? `Run ${CONNECTED_SQL} in Supabase first.` : (error.message || String(error)));
  }
  async function saveFeed(propertyId, platform, url) {
    if (!session) throw new Error('not signed in');
    const c = await client();
    const owner = session.user.id;
    url = String(url || '').trim();
    const acct = stayAcct();
    if (acct) {
      const F = () => c.schema('stay').from('ical_feeds');
      const { data: have, error: e0 } = await F().select('id').eq('account_id', acct).eq('property_id', propertyId).eq('platform', platform);
      if (e0) throw e0;
      if (!url) {
        if (have && have.length) { const { error } = await F().delete().eq('account_id', acct).in('id', have.map(f => f.id)); if (error) throw error; }
        return null;
      }
      if (!/^https:\/\//i.test(url)) throw new Error('The link should start with https://');
      const { error } = have && have.length
        ? await F().update({ url }).eq('account_id', acct).eq('id', have[0].id)
        : await F().insert({ account_id: acct, property_id: propertyId, platform, url });
      if (error) throw error;
      return true;
    }
    if (!url) {
      const { error } = await c.from('ical_feeds').delete()
        .eq('owner_id', owner).eq('property_id', propertyId).eq('platform', platform);
      if (error) throw error;
      return null;
    }
    if (!/^https:\/\//i.test(url)) throw new Error('The link should start with https://');
    const { error } = await c.from('ical_feeds')
      .upsert([{ owner_id: owner, property_id: propertyId, platform, url }], { onConflict: 'owner_id,property_id,platform' });
    if (error) throw error;
    return true;
  }
  // Asks the function to read this owner's feeds now, then syncs, which
  // brings whatever it found onto the phone. In the new model the function
  // makes the bookings itself, at most once in 5 minutes per account; its
  // answer then carries `throttled` with the time it can run again.
  async function importNow() {
    if (!session) throw new Error('not signed in');
    const c = await client();
    const { data, error } = await c.functions.invoke('ical-sync', { body: {} });
    if (error) throw new Error(error.message || 'The calendar import could not be reached.');
    if (stayAcct()) { await window.StayLogSync.sync({ manual: true }); return data; }
    const d = window.STAYLOG_GET_DATA && window.STAYLOG_GET_DATA();
    if (d) await push(d, { manual: true });
    return data;
  }

  // ── The safety brake ───────────────────────────────────────────────────────
  // The tombstone pass deletes whatever the server has and this phone lacks.
  // That is right when he deletes a booking, and a disaster when the phone's
  // data is wrong — a new phone that has not been filled yet, a bad restore,
  // a half-loaded state. So before anything is written, the deletions are
  // counted, and an unusual number is put to him first.
  const BRAKE_ROWS = 5;        // more than this many rows in one sync
  const BRAKE_SHARE = 0.2;     // or more than this share of any one table
  const LABEL = { properties: 'properties', staff: 'staff', loans: 'loans',
    loan_repayments: 'loan repayments', expenses: 'expenses', bookings: 'bookings' };
  const ONE = { properties: 'property', staff: 'staff', loans: 'loan',
    loan_repayments: 'loan repayment', expenses: 'expense', bookings: 'booking' };

  // What the tombstone pass would take out of the cloud, per table, split in
  // two: `ids` are rows this phone no longer has (a real deletion, which the
  // brake guards), `left` are rows the phone still has but no longer mirrors
  // (private details leaving the cloud on purpose, which it does not).
  async function plannedTombstones(c, owner, up, all) {
    const plan = [];
    for (const table of ORDER) {
      const { data: live, error } = await c.from(table).select('id')
        .eq('owner_id', owner).is('deleted_at', null);
      if (error) throw error;
      const keep = new Set(up[table].map(r => r.id));
      const onPhone = new Set((all[table] || []).map(r => String(r.id)));
      const gone = (live || []).map(r => r.id).filter(id => !keep.has(id));
      const left = gone.filter(id => onPhone.has(String(id))), ids = gone.filter(id => !onPhone.has(String(id)));
      if (gone.length) plan.push({ table, count: ids.length, of: (live || []).length, ids: ids.sort(), left: left.sort() });
    }
    return plan;
  }
  function overLimit(plan) {
    const real = plan.filter(p => p.count);
    const total = real.reduce((t, p) => t + p.count, 0);
    return total > BRAKE_ROWS || real.some(p => p.count / p.of > BRAKE_SHARE);
  }
  function describe(plan) {
    const lines = plan.map(p => `• ${p.count} of ${p.of} ${LABEL[p.table] || p.table} (${Math.round(p.count / p.of * 100)}%)`);
    return 'This sync would delete from the cloud:\n' + lines.join('\n') +
      '\n\nThat is more than usual, so nothing has been changed yet. ' +
      'If this phone is new, choose Cancel and use Cloud sync → Encrypted backup → ' +
      'Restore from backup instead.\n\n' +
      'OK deletes them (they stay recoverable in SQL). Cancel stops this sync.';
  }

  // Once this phone is switched over to the new model (sync.js, phase 3),
  // the old whole-state sync stands down for good: it would push the new
  // copy into the old tables and tombstone what it lacks.
  const newModel = () => !!(window.StayLogSync && window.StayLogSync.isActive());
  async function push(data, opts) {
    opts = opts || {};
    if (newModel()) return;
    if (!session) throw new Error('not signed in');
    // Two pushes can now overlap — opening the app starts one, and an edit a
    // moment later starts another. Dropping the second would leave the newer
    // state unsent until something else happened to trigger a sync, so it is
    // remembered and run once the first is done.
    if (pushing) { queued = true; return; }
    pushing = true;
    const owner = session.user.id;
    const c = await client();
    try {
      if (await checkRetired(c).catch(() => retired)) { lastError = ''; return; }
      // Switched over to the new model: the old tables are read-only now, and
      // the app moves this phone across (it never pushes here again).
      if (model === 'stay') { lastError = ''; return; }
      if (!mayUse(owner)) throw new Error(OTHER_LOGIN);
      // One phone per account: another device's id in sync_status pauses this
      // one before anything is written. Until security-v60.sql adds the
      // column there is nothing to compare, and it syncs as before.
      const me = deviceId();
      const { data: st, error: stErr } = await c.from('sync_status').select('device_id,device_name,last_sync_at').eq('owner_id', owner);
      const other = !stErr && st && st[0] && st[0].device_id && st[0].device_id !== me ? st[0] : null;
      if (other && !takeover) {
        devicePaused = { device: other.device_name || 'another phone', at: other.last_sync_at || '' };
        lastError = '';
        return;
      }
      devicePaused = null;
      if (!lsGet(OWNER_KEY)) lsSet(OWNER_KEY, owner);
      // Before pushing, not after: expenses born from her marks have to go up
      // in this same cycle, or the tombstone pass below would see rows the
      // server has and this phone does not.
      const drained = await drainAttendance(c, owner, data).catch(() => false);
      if (drained) data = (window.STAYLOG_GET_DATA && window.STAYLOG_GET_DATA()) || data;
      const utensils = await drainUtensils(c, owner, data).catch(() => false);
      if (utensils) data = (window.STAYLOG_GET_DATA && window.STAYLOG_GET_DATA()) || data;
      // Same reason: imported bookings go up in this cycle, not after it.
      const imported = await drainIcal(c, owner, data).catch(() => false);
      if (imported) data = (window.STAYLOG_GET_DATA && window.STAYLOG_GET_DATA()) || data;
      const { sets, all } = collect(data);
      const rows0 = {};
      for (const table of ORDER) rows0[table] = (sets[table] || [])
        .filter(x => ID_OK.test(String(x.id || ''))).map(x => up(table, x, owner));
      const empty = isEmpty(data);

      // Counted before anything is written, so a refusal leaves the cloud as it was.
      // An empty phone takes nothing out of the cloud, so there is nothing to count.
      const plan = empty ? [] : await plannedTombstones(c, owner, rows0, all);
      // Private details leaving the cloud are explained once, not asked about.
      const leaving = plan.filter(p => p.left.length).map(p => ({ table: p.table, count: p.left.length }));
      if (leaving.length && !explained()) privacyNote = leaving;
      if (overLimit(plan)) {
        const real = plan.filter(p => p.count);
        const sig = real.map(p => p.table + ':' + p.ids.join(',')).join('|');
        // A background sync does not ask twice about deletions already refused;
        // Sync now always asks.
        const ask = opts.manual || sig !== declinedSig;
        let yes = false;
        if (ask && typeof window.STAYLOG_CONFIRM_TOMBSTONE === 'function') {
          try { yes = !!(await window.STAYLOG_CONFIRM_TOMBSTONE({ plan: real, message: describe(real) })); }
          catch { yes = false; }
        }
        if (!yes) {
          if (ask) declinedSig = sig;
          brake = real.map(({ table, count, of }) => ({ table, count, of }));
          const what = brake.map(p => `${p.count} ${(p.count === 1 ? ONE : LABEL)[p.table] || p.table}`).join(', ');
          throw new Error(`Sync paused — it would delete ${what}. Nothing was changed. Tap Sync now to review.`);
        }
      }
      brake = null; declinedSig = '';

      let pushedWithout = false;
      const behind = [];
      for (const table of ORDER) {
        let rows = rows0[table];
        if (rows.length) {
          let { error } = await c.from(table).upsert(rows, { onConflict: 'id' });
          const later = LATER_COLUMNS[table] || {};
          const scripts = new Set();
          for (let tries = Object.keys(later).length; error && tries > 0; tries--) {
            const col = missingColumn(error, Object.keys(later));
            if (!col) break;
            scripts.add(later[col]); pushedWithout = true;
            rows = rows.map(r => { const x = { ...r }; delete x[col]; return x; });
            ({ error } = await c.from(table).upsert(rows, { onConflict: 'id' }));
          }
          if (scripts.size) behind.push(...scripts);
          if (notNullRefusal(error))
            throw new Error(`The cloud still expects the old private columns. Run ${MINIMAL_SQL} in the Supabase SQL editor, then sync again. Nothing was lost: it is all on this phone.`);
          if (error) throw error;
        }
        if (empty) continue;                  // a new or unrestored phone tombstones nothing
        // Anything the server still holds that this phone no longer has is gone.
        let q = c.from(table).update({ deleted_at: new Date().toISOString() })
          .eq('owner_id', owner).is('deleted_at', null);
        if (rows.length) q = q.not('id', 'in', '(' + rows.map(r => `"${r.id}"`).join(',') + ')');
        const { error: delErr } = await q;
        if (delErr) throw delErr;
      }
      // A push that never needed the fallback means the columns are there.
      schemaBehind = pushedWithout ? [...new Set(behind)].join(' and ') : '';
      dirty = false;
      lastError = '';
      try { localStorage.setItem(LAST_SYNC, new Date().toISOString()); } catch {}
      // The cloud's note of it, for the "not synced in 2 days" reminder. Until
      // push.sql has run the table is missing; that is not a sync failure.
      // With the app version, so purge-private.sql can tell this phone runs the
      // minimal cloud (it refuses to run until it does).
      const beat = { owner_id: owner, last_sync_at: new Date().toISOString(), app_version: window.STAYLOG_APP_VERSION || null,
        device_id: me, device_name: deviceLabel() };
      let { error: sErr } = await c.from('sync_status').upsert(beat, { onConflict: 'owner_id' }).then(r => r || {}, e => ({ error: e }));
      if (sErr) { delete beat.device_id; delete beat.device_name;
        ({ error: sErr } = await c.from('sync_status').upsert(beat, { onConflict: 'owner_id' }).then(r => r || {}, e => ({ error: e }))); }
      if (sErr) { delete beat.app_version; await c.from('sync_status').upsert(beat, { onConflict: 'owner_id' }).then(() => {}, () => {}); }
      takeover = false;
      if (privacyNote && !explained()) { try { localStorage.setItem(EXPLAINED, new Date().toISOString()); } catch {} }
      synced.forEach(fn => { try { fn(); } catch {} });   // the encrypted backup follows a good sync
    } catch (err) {
      lastError = err.message || String(err);
      throw err;
    } finally {
      pushing = false;
      notify();
      if (queued) {
        queued = false;
        setTimeout(() => {
          const d = window.STAYLOG_GET_DATA && window.STAYLOG_GET_DATA();
          if (d) push(d).catch(() => {});
        }, 0);
      }
    }
  }

  // There is no pull. The cloud holds only the allowlisted columns, so
  // "replace this phone from the cloud" would wipe it; a new phone is brought
  // up from the encrypted backup (backup.js) instead.

  // ── Push notifications ─────────────────────────────────────────────────────
  // The browser makes the subscription; these keep the cloud's copy, which is
  // what the notify Edge Function sends to. Reminders only: nothing in the app
  // waits on one arriving. Tables come from supabase/push.sql.
  const PUSH_SQL = 'supabase/push.sql';
  const explain = e => {
    const t = `${(e && e.code) || ''} ${(e && e.message) || e}`;
    return /PGRST205|42P01|does not exist|schema cache/i.test(t)
      ? `the notification tables are not set up — run ${PUSH_SQL} in Supabase` : (e && e.message) || String(e);
  };

  async function pushSave(sub, device) {
    if (!session) throw new Error('not signed in');
    const k = (sub && sub.keys) || {};
    if (!sub || !sub.endpoint || !k.p256dh || !k.auth) throw new Error('the browser gave no usable subscription');
    const c = await client();
    const acct = stayAcct();
    const { error } = acct
      ? await c.schema('stay').from('push_subscriptions').upsert({ account_id: acct, user_id: session.user.id, endpoint: sub.endpoint,
          device_id: lsGet(DEVICE_KEY) || null, p256dh: k.p256dh, auth: k.auth, device: device || null, last_seen_at: new Date().toISOString() },
          { onConflict: 'account_id,user_id,endpoint' })
      : await c.from('push_subscriptions').upsert({
      endpoint: sub.endpoint, owner_id: session.user.id, p256dh: k.p256dh, auth: k.auth,
      device: device || null, last_seen_at: new Date().toISOString() }, { onConflict: 'endpoint' });
    if (error) throw new Error(explain(error));
  }
  async function pushRemove(endpoint) {
    if (!session || !endpoint) return;
    const c = await client();
    const acct = stayAcct();
    const { error } = acct
      ? await c.schema('stay').from('push_subscriptions').delete().eq('account_id', acct).eq('user_id', session.user.id).eq('endpoint', endpoint)
      : await c.from('push_subscriptions').delete().eq('endpoint', endpoint);
    if (error) throw new Error(explain(error));
  }
  async function pushPrefs() {
    if (!session) throw new Error('not signed in');
    const c = await client();
    const acct = stayAcct();
    const { data, error } = acct
      ? await c.schema('stay').from('notification_prefs').select('prefs').eq('account_id', acct).eq('user_id', session.user.id)
      : await c.from('notification_prefs').select('prefs').eq('owner_id', session.user.id);
    if (error) throw new Error(explain(error));
    return (data && data[0] && data[0].prefs) || {};
  }
  async function savePushPrefs(prefs) {
    if (!session) throw new Error('not signed in');
    const c = await client();
    const acct = stayAcct();
    const { error } = acct
      ? await c.schema('stay').from('notification_prefs').upsert({ account_id: acct, user_id: session.user.id, prefs,
          updated_at: new Date().toISOString() }, { onConflict: 'account_id,user_id' })
      : await c.from('notification_prefs').upsert({
      owner_id: session.user.id, prefs, updated_at: new Date().toISOString() }, { onConflict: 'owner_id' });
    if (error) throw new Error(explain(error));
  }
  // ── The notification inbox (push_log, supabase/inbox.sql) ─────────────────
  // Read-only but for read_at: the notify function writes every row. Rows from
  // before inbox.sql have no title and are not shown.
  const INBOX_SQL = 'supabase/inbox.sql';
  const inboxExplain = e => /column|42703|PGRST204|permission denied|42501/i.test((e && (e.message || e.code)) || '')
    ? `the inbox is not set up — run ${INBOX_SQL} in Supabase` : explain(e);
  async function inboxList() {
    if (!session) throw new Error('not signed in');
    const c = await client();
    const since = new Date(Date.now() - 30 * 86400e3).toISOString();
    const acct = stayAcct();
    // New model: each row's property, for the property picker (v69).
    let q0 = T(c, 'push_log').select('key,title,body,url,alert,sent_at,delivered,read_at' + (acct ? ',property_id' : ''));
    q0 = acct ? q0.eq('account_id', acct).eq('recipient', session.user.id) : q0.eq('owner_id', session.user.id);
    const { data, error } = await q0.not('title', 'is', null).gte('sent_at', since).order('sent_at', { ascending: false });
    if (error) throw new Error(inboxExplain(error));
    return data || [];
  }
  // Marks the given keys read (all unread when keys is null). Only read_at.
  async function inboxRead(keys) {
    if (!session) throw new Error('not signed in');
    if (Array.isArray(keys) && !keys.length) return;
    const c = await client();
    const acct = stayAcct();
    let q = T(c, 'push_log').update({ read_at: new Date().toISOString() });
    q = (acct ? q.eq('account_id', acct).eq('recipient', session.user.id) : q.eq('owner_id', session.user.id)).is('read_at', null);
    if (Array.isArray(keys)) q = q.in('key', keys);
    const { error } = await q;
    if (error) throw new Error(inboxExplain(error));
  }

  // Only to this device when its subscription is given (v69).
  async function pushTest(endpoint) {
    if (!session) throw new Error('not signed in');
    const c = await client();
    const { data, error } = await c.functions.invoke('notify', { body: endpoint ? { job: 'test', endpoint } : { job: 'test' } });
    if (error) {
      let detail = '';
      try { detail = (await error.context.json()).error || ''; } catch {}
      throw new Error(detail || (/404|not found/i.test(error.message) ? 'the notify function is not deployed' : error.message));
    }
    return data || {};
  }

  // ── Scheduling ─────────────────────────────────────────────────────────────
  const listeners = [], synced = [];
  function notify() { listeners.forEach(fn => { try { fn(status()); } catch {} }); }

  function status() {
    let last = null;
    try { last = localStorage.getItem(LAST_SYNC); } catch {}
    return {
      configured: !!(CFG.url && CFG.publishableKey),
      signedIn: !!session,
      email: session?.user?.email || '',
      userId: session?.user?.id || '',
      online: navigator.onLine,
      dirty, pushing, lastSync: last, lastError, brake, schemaBehind, privacyNote,
      // New model: the figures sync.js works out (and the server's run record).
      icalLog: stayAcct() ? (window.StayLogSync.icalLog && window.StayLogSync.icalLog()) || null : icalLog,
      utensils: { held: utHeld, error: utError, setUp: utSetUp, last: utLast }, heldMarks: held, attError, attLog, attLast,
      devicePaused, deviceId: lsGet(DEVICE_KEY), boundOwner: lsGet(OWNER_KEY), retired, model,
    };
  }

  // Called by the app whenever local data changes.
  function markDirty(getData) {
    if (newModel()) return;
    dirty = true;
    notify();
    if (!session || !navigator.onLine) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      // Conditions can change in four seconds. Staying dirty is correct —
      // the 'online' handler picks it up rather than failing a doomed request.
      if (!session || !navigator.onLine) return;
      push(getData()).catch(() => {});
    }, 4000);
  }

  // ── Checking in ────────────────────────────────────────────────────────────
  // markDirty only fires when THIS phone changes something, which is the wrong
  // trigger for attendance: her marks arrive without this phone doing anything,
  // and waiting for the next expense to be typed could be days. So the app also
  // syncs when it is opened and when it comes back to the foreground.
  let lastCheck = 0;
  async function checkIn(force) {
    if (newModel()) return;
    if (!session || !navigator.onLine || pushing) return;
    const now = Date.now();
    if (!force && now - lastCheck < 30000) return;   // returning to the app repeatedly is cheap
    lastCheck = now;
    const data = window.STAYLOG_GET_DATA && window.STAYLOG_GET_DATA();
    if (!data) return;
    try { await push(data); } catch {}
  }

  window.addEventListener('online', () => { notify(); checkIn(true); });
  window.addEventListener('offline', notify);
  window.addEventListener('focus', () => checkIn());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkIn();
  });

  window.StayLogCloud = {
    restoreSession, signIn, signOut, push, status, markDirty, checkIn, refreshModel,
    listFeeds, saveFeed, importNow, setFeedConnected,
    // "This is now my only phone": the next sync claims the account for this device.
    takeOver: async () => { takeover = true; devicePaused = null; notify();
      const d = window.STAYLOG_GET_DATA && window.STAYLOG_GET_DATA(); if (d) await push(d, { manual: true }); },
    deviceId, newId,
    pushSave, pushRemove, pushPrefs, savePushPrefs, pushTest,
    inboxList, inboxRead,
    _planIcal: planIcal, _icalBookingId: icalBookingId, _coverageGaps: coverageGaps,   // for the tests
    onChange: fn => listeners.push(fn),
    onSynced: fn => synced.push(fn),       // after each successful push
    client,                                // for backup.js; same session, same no-store fetch
    staffEmail: u => `${String(u || '').trim().toLowerCase()}@${CFG.staffEmailDomain}`,
  };
})();
