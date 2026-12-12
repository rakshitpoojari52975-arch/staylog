/* v85: the booking form no longer takes an ID photo.
   - a new booking, and one without a photo: no "Attach ID photo", no file input
   - a booking with a photo taken before: shown, kept when the booking is saved,
     and "Remove photo" still takes it off the phone
   - nothing else in the form changed: ID type and number still save */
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
      Y.access = () => ({ account: 'acct-1', user: 'u1', me: { role: 'owner', permissions: {} }, role: 'owner', properties: null, platformAdmin: false });
      Y.sync = async () => {};
      window.STAYLOG_REPLACE_DATA(seed);
      state.loggedIn = true; render();
    }, [SEED(), o]);
    await page.waitForTimeout(150);
    return { ctx, page, errs, dialogs };
  };
  const files = page => page.locator('input[type=file]').count();
  const edit = async (page, id) => { await page.evaluate(id => setState({ modal: 'addBooking', editItem: id ? state.data.bookings.find(b => b.id === id) : null }), id);
    await page.waitForTimeout(100); };
  const save = async page => { await page.locator('.btn-primary', { hasText: /Save|Update|Add/ }).last().click(); await page.waitForTimeout(150); };
  const photo = (page, id) => page.evaluate(id => state.data.bookings.find(b => b.id === id).idProofImage || null, id);

  console.log('\n— No new ID photos —');
  ok('app.js no longer has "Attach ID photo"', !/Attach ID photo/.test(fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8')));
  { const { ctx, page, errs } = await open();
    await edit(page, null);
    ok('a new booking: no photo button, no file input', await files(page) === 0 && !/Attach ID photo/.test(await page.locator('body').innerText()));
    ok('…and no old-photo block', await page.locator('[data-old-id-photo]').count() === 0);
    await edit(page, 'r1');
    ok('a booking without a photo: no file input', await files(page) === 0 && await page.locator('[data-old-id-photo]').count() === 0);
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }

  console.log('\n— A photo taken before —');
  { const { ctx, page, errs } = await open();
    await edit(page, 'a1');
    ok('is shown, with a note that new ones cannot be attached', await page.locator('[data-old-id-photo] img').count() === 1
      && /can no longer be attached/.test(await page.locator('[data-old-id-photo]').innerText()) && await files(page) === 0);
    await save(page);
    ok('saving the booking keeps it', await photo(page, 'a1') === 'data:image/png;base64,PHOTO', await photo(page, 'a1'));
    await edit(page, 'a1');
    await page.click('[data-remove-id-photo]'); await page.waitForTimeout(50);
    ok('Remove photo takes the block away', await page.locator('[data-old-id-photo]').count() === 0);
    await save(page);
    ok('…and saving removes the photo from the phone', await photo(page, 'a1') === null);
    ok('the ID type stays', await page.evaluate(() => state.data.bookings.find(b => b.id === 'a1').idProofType) === 'Passport');
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }

  await br.close(); srv.close();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
