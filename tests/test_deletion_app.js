/* Stage 5b (v84) in the app:
   - Account settings → Delete this account (owner, never plan owner): the
     account code typed and the PIN, then the server; once asked, the date and
     Cancel the deletion
   - a banner in the last 30 days: "will be deleted on …" — Cancel when asked
     for, Export everything when it expired; nothing earlier
   - ⋯ → All accounts → Deletions waiting (platform admin): Hold 30 days,
     Delete (its code typed); a confirmed one shows it and offers only Hold */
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
const inDays = n => new Date(Date.now() + n * 864e5).toISOString();
const SEED = () => ({ properties: [{ id: 'p1', name: 'Sea Breeze' }], loans: [], expenses: [], attendance: [], staff: [], bookings: [] });

(async () => {
  const base = 'http://127.0.0.1:' + srv.address().port, br = await chromium.launch();
  const open = async (o = {}) => {
    const ctx = await br.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    for (const g of ['**://*.supabase.co/**', '**fonts.googleapis.com**', '**cdn.jsdelivr.net**']) await ctx.route(g, r => r.abort());
    await ctx.route('**vendor/supabase.umd.js', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
    const page = await ctx.newPage(); const errs = [], dialogs = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('dialog', d => { dialogs.push(d.message()); d.type() === 'prompt' ? d.accept(o.typed || '') : d.accept(); });
    await page.addInitScript(() => { if (!sessionStorage.getItem('__s')) { sessionStorage.setItem('__s', '1');
      localStorage.setItem('staylog_model', JSON.stringify({ mode: 'stay', user: 'u1', account: 'acct-1' })); } });
    await page.goto(base + '/index.html');
    await page.waitForFunction(() => typeof state !== 'undefined' && !state._loading);
    await page.evaluate(async ([seed, o]) => {
      const Y = window.StayLogSync;
      window.__calls = [];
      let del = o.deletion || null;
      Y.settings = () => ({ name: 'Sea Breeze', code: 'seab', time_zone: 'Asia/Kolkata', currency: 'INR', pays_directly_sources: ['Direct'], guest_retention_years: 3 });
      Y.plan = () => ({ plan: o.plan || 'trial', status: o.status || 'trialing', can_write: o.status !== 'expired', days_left: 5, properties_allowed: 5, properties_active: 1, paused_properties: [],
        reason: o.status === 'expired' ? 'Your free trial has ended.' : null });
      Y.access = () => ({ account: 'acct-1', user: 'u1', me: { role: 'owner', permissions: {} }, role: 'owner', properties: null, platformAdmin: !!o.admin });
      Y.deletion = () => del;
      Y.requestDeletion = async code => { window.__calls.push(['requestDeletion', code]);
        del = { ...del, requested_at: new Date().toISOString(), due_at: new Date(Date.now() + 30 * 864e5).toISOString(), days_left: 30, reason: 'requested' }; return del; };
      Y.cancelDeletion = async () => { window.__calls.push(['cancelDeletion']); del = { ...del, requested_at: null, due_at: null, days_left: null, reason: null }; return del; };
      Y.admin = { accounts: async () => [], plans: async () => [], settings: async () => ({}), billing: async () => ({}), supportAccounts: async () => [],
        deletionQueue: async () => o.queue || [],
        holdDeletion: async (id, days) => { window.__calls.push(['holdDeletion', id, days]); return []; },
        confirmDeletion: async (id, code) => { window.__calls.push(['confirmDeletion', id, code]); return []; } };
      window.STAYLOG_REPLACE_DATA(seed);
      state.auth = await makeAuth('1234');
      state.loggedIn = true; render();
    }, [SEED(), o]);
    await page.waitForTimeout(150);
    return { ctx, page, errs, dialogs };
  };
  const calls = page => page.evaluate(() => window.__calls);

  console.log('\n— Account settings → Delete this account —');
  { const { ctx, page, errs } = await open({ deletion: { can_request: true, requested_at: null, due_at: null, days_left: null } });
    await page.evaluate(() => setState({ modal: 'account' })); await page.waitForTimeout(100);
    const sec = page.locator('[data-delete-account]');
    ok('the section is there, saying what goes, the 30 days, and that invoices stay', /30 days after you ask/.test(await sec.innerText())
      && /Invoices for your plan are kept/.test(await sec.innerText()) && /cancel any time/i.test(await sec.innerText()));
    await page.fill('[data-delete-code]', 'nope'); await page.fill('[data-delete-pin]', '1234'); await page.click('[data-delete-go]'); await page.waitForTimeout(100);
    ok('the wrong code: refused before anything is sent', /Type the account code exactly/.test(await sec.innerText()) && !(await calls(page)).length);
    await page.fill('[data-delete-code]', 'SEAB'); await page.fill('[data-delete-pin]', '9999'); await page.click('[data-delete-go]'); await page.waitForTimeout(200);
    ok('the wrong PIN: refused', /PIN is not right/.test(await sec.innerText()) && !(await calls(page)).length);
    await page.fill('[data-delete-pin]', '1234'); await page.click('[data-delete-go]'); await page.waitForTimeout(300);
    ok('the code and the PIN: asked of the server', JSON.stringify((await calls(page))[0]) === '["requestDeletion","SEAB"]', await calls(page));
    await page.evaluate(() => setState({ modal: 'account' })); await page.waitForTimeout(100);
    ok('…then it shows the date, and Cancel the deletion', /It will be deleted on/.test(await page.locator('[data-delete-account]').innerText())
      && await page.locator('[data-delete-cancel]').count() === 1);
    await page.click('[data-delete-cancel]'); await page.waitForTimeout(150);
    ok('Cancel: asked of the server', (await calls(page)).some(c => c[0] === 'cancelDeletion'));
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }
  { const { ctx, page } = await open({ plan: 'owner', deletion: { can_request: false, requested_at: null } });
    await page.evaluate(() => setState({ modal: 'account' })); await page.waitForTimeout(100);
    ok('Raaya Vasyam (plan owner): no Delete this account', await page.locator('[data-delete-account]').count() === 0);
    await ctx.close(); }

  console.log('\n— the banner —');
  { const { ctx, page } = await open({ status: 'expired', deletion: { can_request: true, due_at: inDays(20), days_left: 20, reason: 'inactive' } });
    const t = await page.locator('[data-delete-banner]').innerText().catch(() => '');
    ok('expired, 20 days left: "will be deleted on …", choose a plan or export', /This account will be deleted on .*Choose a plan in Account settings to keep it, or export everything first/.test(t), t);
    ok('…with Export everything', await page.locator('[data-delete-banner-export]').count() === 1);
    await ctx.close(); }
  { const { ctx, page } = await open({ deletion: { can_request: true, requested_at: inDays(-5), due_at: inDays(25), days_left: 25, reason: 'requested' } });
    ok('asked for: "as you asked", with Cancel the deletion', /as you asked/.test(await page.locator('[data-delete-banner]').innerText().catch(() => ''))
      && await page.locator('[data-delete-banner-cancel]').count() === 1);
    await page.click('[data-delete-banner-cancel]'); await page.waitForTimeout(150);
    ok('…which cancels it', (await calls(page)).some(c => c[0] === 'cancelDeletion') && await page.locator('[data-delete-banner]').count() === 0);
    await ctx.close(); }
  { const { ctx, page } = await open({ status: 'expired', deletion: { can_request: true, due_at: inDays(60), days_left: 60, reason: 'inactive' } });
    ok('60 days left: no banner yet (the read-only banner is enough)', await page.locator('[data-delete-banner]').count() === 0);
    await ctx.close(); }

  console.log('\n— ⋯ → All accounts → Deletions waiting —');
  const Q = [{ id: 'a1', name: 'Sea Breeze', code: 'seab', reason: 'requested', requested_at: inDays(-27), due_at: inDays(3), owner: 'Asha' },
             { id: 'a2', name: 'Hill View', code: 'hill', reason: 'inactive', inactive_since: inDays(-176), due_at: inDays(4), confirmed_at: inDays(0) }];
  { const { ctx, page, dialogs, errs } = await open({ admin: true, queue: Q, typed: 'seab' });
    await page.evaluate(() => { adm.list = null; adm.err = ''; setState({ modal: 'admin' }); }); await page.waitForTimeout(300);
    const blk = page.locator('[data-admin-deletions]');
    ok('the list: each with why and when, nothing deleted until Delete', /Its owner asked on/.test(await blk.innerText()) && /Read-only since/.test(await blk.innerText())
      && /Nothing is deleted until you choose Delete/.test(await blk.innerText()));
    ok('a confirmed one says so and offers only Hold', /deletion confirmed: at the next daily run/.test(await page.locator('[data-admin-deletion="a2"]').innerText())
      && await page.locator('[data-del-confirm="a2"]').count() === 0 && await page.locator('[data-del-hold="a2"]').count() === 1);
    await page.click('[data-del-confirm="a1"]'); await page.waitForTimeout(250);
    ok('Delete: its code typed, then the server', dialogs.some(d => /Type its code \(seab\)/.test(d)) && JSON.stringify((await calls(page)).find(c => c[0] === 'confirmDeletion')) === '["confirmDeletion","a1","seab"]');
    await page.evaluate(() => { adm.list = []; render(); }); await page.waitForTimeout(150);
    await page.click('[data-del-hold="a2"]'); await page.waitForTimeout(250);
    ok('Hold 30 days (confirmed; it says it undoes the deletion)', dialogs.some(d => /Hold Hill View for 30 days\? This undoes the deletion/.test(d))
      && JSON.stringify((await calls(page)).find(c => c[0] === 'holdDeletion')) === '["holdDeletion","a2",30]');
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }
  { const { ctx, page } = await open({ admin: true, queue: [] });
    await page.evaluate(() => { adm.list = null; adm.err = ''; setState({ modal: 'admin' }); }); await page.waitForTimeout(300);
    ok('nothing waiting: no block at all', await page.locator('[data-admin-deletions]').count() === 0);
    await ctx.close(); }

  await br.close(); srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
