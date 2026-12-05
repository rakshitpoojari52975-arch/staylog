/* v80 in the app:
   - a sync that lands while an add or edit form is open keeps what was typed
     (the form is not redrawn); the screen behind follows when it closes
   - the record being edited changed on another device: "This booking was
     changed on another device — reload it?" — Reload shows the saved one,
     Keep what I typed leaves the form as it is; removed: said so
   - one render works out the sync status (the whole outbox) at most once;
     who-may-do-what comes from the cheap StayLogSync.access()
   - in the new model, wages are never re-priced on the phone: not at start,
     not after a restore (the server prices them); the old model still does
   - coming back to the app (focus and visibilitychange together) syncs once,
     from one place */
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const T = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + (x !== undefined ? '  → ' + JSON.stringify(x) : ''))); };
const srv = http.createServer((q, r) => { const p = path.join(ROOT, (q.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': T[path.extname(p)] || 'text/plain' }); r.end(fs.readFileSync(p)); }).listen(0);
const STUB = `window.supabase={createClient:()=>({
  auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
  from(){const api={select(){return api;},eq(){return api;},is(){return api;},not(){return api;},order(){return api;},limit(){return api;},
    update(){return api;},async upsert(){return{error:null};},then(res){return Promise.resolve(res({data:[],error:null}));}};return api;}})};`;
const D = n => { const d = new Date(); d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const ymd = s => s.replace(/-/g, '');
const bk = (id, name, o = {}) => ({ id, propertyId: 'p1', guestName: name, phone: '9876543210', checkIn: D(3), checkOut: D(5), guests: 2,
  totalAmount: 5000, paid: 0, source: 'Direct', status: 'confirmed', msgSent: {}, ...o });
const SEED = () => ({ properties: [{ id: 'p1', name: 'Sea Breeze' }], loans: [], attendance: [],
  staff: [{ id: 's1', name: 'Asha', dailyWage: 600 }],
  bookings: [bk('b1', 'Ananya Shetty'), bk('b2', 'Rahul Nair')],
  // an unpaid attendance wage the app priced at an older rate (500): re-pricing would make it 600
  expenses: [{ id: `wag_s1_${ymd(D(-2))}`, staffId: 's1', propertyId: 'p1', description: 'Wage — Asha', date: D(-2), amount: 500, autoAmount: 500,
    paid: false, category: 'staff' },
    { id: 'e1', propertyId: 'p1', description: 'Gas cylinder', date: D(-1), amount: 900, paid: true, category: 'utilities' }] });
const MODEL = { mode: 'stay', user: 'u1', account: 'acct-1' };

(async () => {
  const base = 'http://127.0.0.1:' + srv.address().port, br = await chromium.launch();
  // stay: the new model is on (its data under its own key, seeded in IndexedDB first)
  const open = async (o = {}) => {
    const ctx = await br.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    for (const g of ['**://*.supabase.co/**', '**fonts.googleapis.com**', '**cdn.jsdelivr.net**']) await ctx.route(g, r => r.abort());
    await ctx.route('**vendor/supabase.umd.js', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
    const page = await ctx.newPage(); const errs = [];
    page.on('pageerror', e => errs.push(e.message)); page.on('dialog', d => d.accept());
    await page.addInitScript(([s, m]) => {
      if (sessionStorage.getItem('__s')) return; sessionStorage.setItem('__s', '1');
      if (m) localStorage.setItem('staylog_model', JSON.stringify(m)); else localStorage.setItem('staylog_v2', JSON.stringify(s));
    }, [SEED(), o.stay ? MODEL : null]);
    await page.goto(base + '/index.html');
    await page.waitForFunction(() => typeof state !== 'undefined' && !state._loading);
    if (o.stay) {   // the new model's copy lives in IndexedDB; put it there and start again, as a phone that has synced before
      await page.evaluate(async s => { await idbSet(stayDataKey(), s); }, SEED());
      await page.reload(); await page.waitForFunction(() => typeof state !== 'undefined' && !state._loading);
    }
    await page.evaluate(() => { state.loggedIn = true; render(); });
    await page.waitForTimeout(150);
    return { ctx, page, errs };
  };
  // what the server sends back: a copy of the phone's data with changes
  const serverSends = (page, fn) => page.evaluate(src => { const d = JSON.parse(JSON.stringify(state.data)); (new Function('d', src))(d); window.STAYLOG_REPLACE_DATA(d); }, fn);
  const guestInput = page => page.locator('input[placeholder="Guest name *"]');
  const guestsInput = page => page.locator('input[placeholder="No. of guests"]');

  console.log('\n— a sync while a form is open —');
  { const { ctx, page, errs } = await open({ stay: true });
    ok('the new model is on', await page.evaluate(() => !!inNewModel()));
    await page.evaluate(() => setState({ tab: 'bookings', modal: 'addBooking', editItem: state.data.bookings.find(b => b.id === 'b1') }));
    await guestInput(page).fill('Ananya S. (typed)');
    await page.locator('[data-booking-notes]').fill('Arriving late, half typed');
    const before = await page.evaluate(() => { window.__form = document.querySelector('input[placeholder="Guest name *"]'); return true; });
    await serverSends(page, `d.bookings.find(b => b.id === 'b2').guestName = 'Rahul from the server';`);
    ok('another record changed: what was typed is still there', await guestInput(page).inputValue() === 'Ananya S. (typed)'
      && await page.locator('[data-booking-notes]').inputValue() === 'Arriving late, half typed');
    ok('…the form was not rebuilt (the same field)', before && await page.evaluate(() => window.__form === document.querySelector('input[placeholder="Guest name *"]')));
    ok('…and says nothing (its own booking is unchanged)', await page.locator('[data-form-changed]').count() === 0);
    ok('the new data is taken in at once', await page.evaluate(() => state.data.bookings.find(b => b.id === 'b2').guestName) === 'Rahul from the server');
    await page.evaluate(() => closeModal()); await page.waitForTimeout(100);
    ok('the screen behind follows when the form closes', /Rahul from the server/.test(await page.locator('[data-main]').innerText()));

    await page.evaluate(() => setState({ modal: 'addBooking', editItem: state.data.bookings.find(b => b.id === 'b1') }));
    await guestInput(page).fill('Typed again');
    await serverSends(page, `d.bookings.find(b => b.id === 'b1').guests = 4;`);
    ok('its own booking changed elsewhere: "This booking was changed on another device — reload it?"',
      /This booking was changed on another device — reload it\?/.test(await page.locator('[data-form-changed]').innerText().catch(() => '')));
    ok('…and what was typed is still there meanwhile', await guestInput(page).inputValue() === 'Typed again');
    await serverSends(page, `d.bookings.find(b => b.id === 'b1').guests = 5;`);
    ok('…said once, however many syncs', await page.locator('[data-form-changed]').count() === 1);
    await page.click('[data-form-reload]'); await page.waitForTimeout(100);
    ok('Reload: the saved version, what was typed gone', await guestsInput(page).inputValue() === '5' && await guestInput(page).inputValue() === 'Ananya Shetty'
      && await page.locator('[data-form-changed]').count() === 0);

    await guestInput(page).fill('Mine, kept');
    await serverSends(page, `d.bookings.find(b => b.id === 'b1').phone = '9000000000';`);
    await page.click('[data-form-keep]');
    ok('Keep what I typed: the note goes, the form stays as typed', await page.locator('[data-form-changed]').count() === 0
      && await guestInput(page).inputValue() === 'Mine, kept');
    await page.evaluate(() => closeModal());

    await page.evaluate(() => setState({ modal: 'addBooking', editItem: null }));
    await guestInput(page).fill('A new guest, half typed');
    await serverSends(page, `d.bookings.find(b => b.id === 'b2').guests = 3;`);
    ok('a new booking being added: kept, and no note', await guestInput(page).inputValue() === 'A new guest, half typed' && await page.locator('[data-form-changed]').count() === 0);
    await page.evaluate(() => closeModal());

    await page.evaluate(() => setState({ tab: 'expenses', modal: 'addExpense', editItem: state.data.expenses.find(e => e.id === 'e1') }));
    await page.locator('input[placeholder="Description *"]').fill('Gas, typed');
    await serverSends(page, `d.expenses = d.expenses.filter(e => e.id !== 'e1');`);
    ok('an expense removed on another device: said so', /This expense was removed on another device/.test(await page.locator('[data-form-changed]').innerText().catch(() => ''))
      && await page.locator('input[placeholder="Description *"]').inputValue() === 'Gas, typed');
    await page.evaluate(() => closeModal());

    await page.evaluate(() => setState({ tab: 'dashboard', modal: null }));
    await serverSends(page, `d.bookings.find(b => b.id === 'b2').guestName = 'Rahul, no form open';`);
    await page.evaluate(() => setState({ tab: 'bookings' }));
    ok('no form open: the screen is redrawn as before', /Rahul, no form open/.test(await page.locator('[data-main]').innerText()));
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }

  console.log('\n— one render, one look at the sync status —');
  { const { ctx, page, errs } = await open({ stay: true });
    const counts = await page.evaluate(() => {
      const Y = window.StayLogSync, real = Y.status; let n = 0; Y.status = function () { n++; return real.apply(this, arguments); };
      const out = {};
      for (const [k, s] of [['home', { tab: 'dashboard', modal: null }], ['bookings', { tab: 'bookings', modal: null }], ['expenses', { tab: 'expenses', modal: null }],
        ['loans', { tab: 'loans', modal: null }], ['reports', { tab: 'reports', modal: null }], ['menu', { tab: 'dashboard', modal: 'menu' }]]) {
        Object.assign(state, s); n = 0; render(); out[k] = n;
      }
      // the inbox with a phone's own alerts (each asks about the outbox)
      const dev = localStorage.getItem('staylog_device') || 'dev-1'; localStorage.setItem('staylog_device', dev);
      const now = new Date().toISOString(), day = now.slice(0, 10);
      try { localStorage.setItem('staylog_inbox', JSON.stringify({ at: now, rows: [1, 2, 3].map(i => ({ key: `stale:${dev}:${day}`, title: 'Changes not sent yet ' + i, body: '', sent_at: now, delivered: true }))
        .concat([{ key: `conflict:${dev}:${day}`, title: 'A change to look at', body: '', sent_at: now, delivered: true }]) })); } catch (e) {}
      Object.assign(state, { modal: 'inbox' }); n = 0; render(); out.inbox = n;
      Y.status = real; return out; });
    ok('Home, Bookings, Expenses, Loans, Reports, the menu and the inbox: at most once each', Object.values(counts).every(n => n <= 1), counts);
    ok('who may do what is read from access(), the cheap one', await page.evaluate(() => {
      const Y = window.StayLogSync, a = Y.access(); return !!a && a.account === 'acct-1' && Y.access() === a; }));
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }

  console.log('\n— wages are priced on the server in the new model —');
  const wage = page => page.evaluate(() => state.data.expenses.find(e => /^wag_/.test(e.id)).amount);
  { const { ctx, page, errs } = await open({ stay: true });
    ok('at start: the wage keeps the amount it came with (500, not re-priced to 600)', await wage(page) === 500);
    await page.evaluate(() => replaceWithBackup(JSON.parse(JSON.stringify(state.data))));
    ok('after a restore: still 500', await wage(page) === 500);
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }
  { const { ctx, page } = await open({ stay: false });
    ok('the old model still re-prices at start (500 → 600, the current rate)', await wage(page) === 600);
    await ctx.close(); }

  console.log('\n— coming back to the app —');
  for (const stay of [true, false]) {
    const { ctx, page, errs } = await open({ stay });
    const n = await page.evaluate(async () => {
      let syncs = 0;
      if (inNewModel()) { const Y = window.StayLogSync, real = Y.sync; Y.sync = () => { syncs++; }; }
      else { const C = window.StayLogCloud; C.checkIn = () => { syncs++; }; }
      lastReturn = 0;
      window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange'));
      await new Promise(r => setTimeout(r, 50));
      return syncs; });
    ok(`${stay ? 'new' : 'old'} model: focus and visibilitychange together sync once, from app.js`, n === 1, n);
    ok('no page errors', errs.length === 0, errs);
    await ctx.close();
  }
  ok('cloud.js and sync.js no longer listen for focus or visibilitychange themselves',
    !/addEventListener\('focus'|visibilitychange/.test(fs.readFileSync(path.join(ROOT, 'cloud.js'), 'utf8'))
    && !/addEventListener\('focus'|visibilitychange/.test(fs.readFileSync(path.join(ROOT, 'sync.js'), 'utf8')));
  { const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    ok("app.js: one visibilitychange listener and one StayLogCloud.onChange", (src.match(/addEventListener\('visibilitychange'/g) || []).length === 1
      && (src.match(/StayLogCloud\.onChange\(/g) || []).length === 1); }

  await br.close(); srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
