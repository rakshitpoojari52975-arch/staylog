/* Stage 5a (v83) in the app:
   - Account settings → Keeping guest details: 1 to 8 years, saved for the
     account; Raaya Vasyam (plan owner) is told its details are kept
   - ⋯ → A guest's request (owners only): find a guest by name or phone (stays
     already anonymised are not listed), their stays, Export (no ID photo),
     Correct (opens the booking), Erase (confirmed; through the server; a
     partial answer says so)
   - an anonymised stay says "details removed" on its card
   - removing a staff member says when their details go, and offers to erase
     them now
   - sync.js: a booking the server has anonymised loses its ID photo on the
     phone; one that has not keeps it */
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
const bk = (id, name, phone, ci, o = {}) => ({ id, propertyId: 'p1', guestName: name, phone, checkIn: ci, checkOut: ci, guests: 2,
  totalAmount: 5000, paid: 5000, source: 'Direct', status: 'checkedout', msgSent: {}, ...o });
const SEED = () => ({ properties: [{ id: 'p1', name: 'Sea Breeze' }], loans: [], expenses: [], attendance: [],
  staff: [{ id: 's1', name: 'Asha', dailyWage: 600 }],
  bookings: [
    bk('a1', 'Anita Rao', '+91 98765 43210', D(-400), { idProofType: 'Passport', idProofNumber: 'Z1234567', idProofImage: 'data:image/png;base64,PHOTO' }),
    bk('a2', 'Anita Rao', '9876543210', D(-30)),
    bk('r1', 'Ravi Kumar', '9000011111', D(-20)),
    bk('gone', 'Guest (removed)', null, D(-2000), { anonymisedAt: '2026-11-01T00:00:00Z' })] });

(async () => {
  const base = 'http://127.0.0.1:' + srv.address().port, br = await chromium.launch();
  const open = async (o = {}) => {
    const ctx = await br.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    for (const g of ['**://*.supabase.co/**', '**fonts.googleapis.com**', '**cdn.jsdelivr.net**']) await ctx.route(g, r => r.abort());
    await ctx.route('**vendor/supabase.umd.js', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
    const page = await ctx.newPage(); const errs = [], dialogs = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
    await page.addInitScript(() => { if (!sessionStorage.getItem('__s')) { sessionStorage.setItem('__s', '1');
      localStorage.setItem('staylog_model', JSON.stringify({ mode: 'stay', user: 'u1', account: 'acct-1' })); } });
    await page.goto(base + '/index.html');
    await page.waitForFunction(() => typeof state !== 'undefined' && !state._loading);
    await page.evaluate(async ([seed, o]) => {
      const Y = window.StayLogSync;
      window.__calls = [];
      const settings = { name: 'Sea Breeze', code: 'seab', time_zone: 'Asia/Kolkata', currency: 'INR', pays_directly_sources: ['Direct', 'Booking.com'],
        guest_retention_years: 3 };
      Y.settings = () => settings;
      Y.plan = () => ({ plan: o.plan || 'trial', status: 'trialing', can_write: true, days_left: 5, properties_allowed: 5, properties_active: 1, paused_properties: [] });
      const me = o.role === 'manager' ? { role: 'manager', permissions: { edit_bookings: true }, properties: ['p1'] } : { role: 'owner', permissions: {} };
      Y.access = () => ({ account: 'acct-1', user: 'u1', me, role: me.role, properties: me.properties || null, platformAdmin: false });
      Y.sync = async () => { window.__calls.push(['sync']); };
      Y.saveRetention = async n => { window.__calls.push(['saveRetention', n]); settings.guest_retention_years = n; };
      Y.eraseGuest = async ids => { window.__calls.push(['eraseGuest', ids]); return o.partial ? ids.length - 1 : ids.length; };
      Y.eraseStaff = async id => { window.__calls.push(['eraseStaff', id]); return 1; };
      window.STAYLOG_REPLACE_DATA(seed);
      state.loggedIn = true; render();
    }, [SEED(), o]);
    await page.waitForTimeout(150);
    return { ctx, page, errs, dialogs };
  };
  const calls = page => page.evaluate(() => window.__calls);

  console.log('\n— Account settings → Keeping guest details —');
  { const { ctx, page, errs } = await open();
    await page.evaluate(() => setState({ modal: 'account' })); await page.waitForTimeout(100);
    ok('the section is there, 3 years by default', await page.locator('[data-retention] select').inputValue() === '3');
    ok('…and says what goes and what stays', /Guest \(removed\)/.test(await page.locator('[data-retention]').innerText())
      && /receipt numbers stay/.test(await page.locator('[data-retention]').innerText()));
    await page.selectOption('[data-retention] select', '5'); await page.click('[data-retention-save]'); await page.waitForTimeout(100);
    ok('Save: the account\'s period is 5 years', JSON.stringify((await calls(page)).find(c => c[0] === 'saveRetention')) === JSON.stringify(['saveRetention', 5])
      && /Saved/.test(await page.locator('[data-retention]').innerText()));
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }
  { const { ctx, page } = await open({ plan: 'owner' });
    await page.evaluate(() => setState({ modal: 'account' })); await page.waitForTimeout(100);
    ok('Raaya Vasyam (plan owner): "kept until you remove them", no period to set',
      await page.locator('[data-retention-kept]').count() === 1 && await page.locator('[data-retention] select').count() === 0);
    await ctx.close(); }

  console.log('\n— ⋯ → A guest\'s request —');
  { const { ctx, page, errs, dialogs } = await open();
    await page.evaluate(() => setState({ modal: 'menu' })); await page.waitForTimeout(100);
    ok('the menu has it for the owner', await page.locator('button', { hasText: 'A guest’s request' }).count() === 1);
    await page.locator('button', { hasText: 'A guest’s request' }).click(); await page.waitForTimeout(100);
    await page.fill('[data-guest-q]', 'anita'); await page.waitForTimeout(50);
    ok('by name: one guest, two stays (the same name with the same phone)', await page.locator('[data-guest-pick]').count() === 1
      && /2 stays/.test(await page.locator('[data-guest-results]').innerText()));
    await page.fill('[data-guest-q]', '11111'); await page.waitForTimeout(50);
    ok('by phone digits: Ravi', /Ravi Kumar/.test(await page.locator('[data-guest-results]').innerText()));
    await page.fill('[data-guest-q]', 'removed'); await page.waitForTimeout(50);
    ok('a stay already anonymised is not listed', await page.locator('[data-guest-pick]').count() === 0
      && /already removed are not listed/.test(await page.locator('[data-guest-results]').innerText()));
    await page.fill('[data-guest-q]', 'anita'); await page.waitForTimeout(50);
    await page.locator('[data-guest-pick]').first().click(); await page.waitForTimeout(100);
    ok('her stays, each ticked, newest first', await page.locator('[data-guest-stay]').count() === 2
      && await page.locator('[data-guest-stay]').first().getAttribute('data-guest-stay') === 'a2'
      && (await page.$$eval('[data-guest-stay]', l => l.every(x => x.checked))));

    const shared = await page.evaluate(async () => {
      let got = null; navigator.canShare = () => true; navigator.share = async o => { got = o; };
      document.querySelector('[data-guest-export]').click(); await new Promise(r => setTimeout(r, 100));
      return got && await Promise.all(got.files.map(async f => ({ name: f.name, text: await f.text() }))); });
    const json = shared && JSON.parse(shared.find(f => /\.json$/.test(f.name)).text);
    ok('Export: a JSON and a CSV of her stays', shared && shared.length === 2 && json.stays.length === 2 && json.guest === 'Anita Rao', shared && shared.map(f => f.name));
    ok('…never the ID photo; the property named', !/PHOTO/.test(shared.map(f => f.text).join('')) && json.stays[0].property === 'Sea Breeze');

    await page.locator('[data-guest-stay="a1"]').uncheck();
    await page.click('[data-guest-erase]'); await page.waitForTimeout(150);
    const c = await calls(page), i = c.findIndex(x => x[0] === 'eraseGuest');
    ok('Erase: asked first, saying what goes and what stays', dialogs.some(d => /Erase Anita Rao’s details from 1 stay/.test(d) && /Dates, amounts and receipt numbers stay/.test(d)), dialogs);
    ok('…only the ticked stays, through the server, between two syncs', i > 0 && JSON.stringify(c[i][1]) === '["a2"]' && c[i - 1][0] === 'sync' && c[i + 1] && c[i + 1][0] === 'sync', c);
    ok('…then says it is done', /details erased/.test(await page.locator('[data-toast]').innerText().catch(() => '')));
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }
  { const { ctx, page } = await open({ partial: true });
    await page.evaluate(() => { gr.q = 'anita'; gr.key = null; setState({ modal: 'guestRequest' }); }); await page.waitForTimeout(100);
    await page.locator('[data-guest-pick]').first().click(); await page.waitForTimeout(80);
    await page.click('[data-guest-erase]'); await page.waitForTimeout(150);
    ok('the server erased fewer than asked (a stay not synced yet): said, with what to do', /Erased 1 of 2.*not on the server yet/.test(await page.locator('[data-guest-msg]').innerText()));
    await page.locator('[data-guest-open="a1"]').click(); await page.waitForTimeout(100);
    ok('Correct opens the booking', await page.evaluate(() => state.modal === 'addBooking' && state.editItem && state.editItem.id === 'a1'));
    await ctx.close(); }
  { const { ctx, page } = await open({ role: 'manager' });
    await page.evaluate(() => setState({ modal: 'menu' })); await page.waitForTimeout(100);
    ok('a manager does not have it (owners only; the server refuses them too)', await page.locator('button', { hasText: 'A guest’s request' }).count() === 0);
    await ctx.close(); }

  console.log('\n— the card, and staff —');
  { const { ctx, page, dialogs } = await open();
    await page.evaluate(() => setState({ tab: 'bookings', bookingFilter: 'all', modal: null })); await page.waitForTimeout(100);
    ok('an anonymised stay says "details removed"', /details removed/.test(await page.locator('[data-booking-id="gone"]').innerText()));
    await page.evaluate(() => setState({ tab: 'loans', showStaffPanel: true, modal: null })); await page.waitForTimeout(150);
    await page.locator('.btn-danger').first().click(); await page.waitForTimeout(100);
    ok('removing a staff member says when the details go, and that wages and loans stay',
      dialogs.some(d => /Remove Asha/.test(d) && /removed 3 years from now/.test(d) && /wages and loans stay/.test(d)), dialogs);
    ok('…then offers "Erase details now"', /Erase details now/.test(await page.locator('[data-toast]').innerText().catch(() => '')));
    await page.locator('[data-toast] button').first().click(); await page.waitForTimeout(150);
    const c = await calls(page);
    ok('…which erases through the server after a sync (confirmed first)', dialogs.some(d => /Erase Asha’s name and phone now/.test(d))
      && JSON.stringify(c.find(x => x[0] === 'eraseStaff')) === '["eraseStaff","s1"]' && c.findIndex(x => x[0] === 'eraseStaff') > c.findIndex(x => x[0] === 'sync'), c);
    await ctx.close(); }

  console.log('\n— sync.js: the ID photo —');
  { const { ctx, page } = await open();
    const r = await page.evaluate(() => {
      const Y = window.StayLogSync, local = { idProofImage: 'data:image/png;base64,PHOTO' };
      const row = { id: 'x', account_id: 'acct-1', property_id: 'p1', guest_name: 'Anita', check_in: '2026-01-01', check_out: '2026-01-02', status: 'checkedout', version: 2 };
      return { kept: Y._fromRow('bookings', row, local).idProofImage || null,
               dropped: Y._fromRow('bookings', { ...row, guest_name: 'Guest (removed)', anonymised_at: '2026-12-01T00:00:00Z' }, local).idProofImage || null,
               mapped: Y._fromRow('bookings', { ...row, anonymised_at: '2026-12-01T00:00:00Z' }, null).anonymisedAt }; });
    ok('a booking the server has not anonymised keeps its photo on the phone', r.kept === 'data:image/png;base64,PHOTO');
    ok('one it has anonymised loses it', r.dropped === null, r);
    ok('…and carries anonymisedAt', r.mapped === '2026-12-01T00:00:00Z');
    await ctx.close(); }

  await br.close(); srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
