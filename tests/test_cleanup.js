/* v81, the clean-up's second group (nothing a user sees changes, but for the
   three texts that now come from data):
   - util.js: one copy of the shared helpers, loaded first and cached; one
     name for "the new model is on" (inNewModel) everywhere
   - the dead code and stale copies are gone
   - texts from data: the Face ID row names this device; a plan's property
     limit comes from the plan rows (or the account's allowance); a manager's
     invite names the business */
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const T = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + (x !== undefined ? '  → ' + JSON.stringify(x) : ''))); };
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');   // code without comments
const srv = http.createServer((q, r) => { const p = path.join(ROOT, (q.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': T[path.extname(p)] || 'text/plain' }); r.end(fs.readFileSync(p)); }).listen(0);
const STUB = `window.supabase={createClient:()=>({
  auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
  from(){const api={select(){return api;},eq(){return api;},is(){return api;},not(){return api;},order(){return api;},limit(){return api;},
    update(){return api;},async upsert(){return{error:null};},then(res){return Promise.resolve(res({data:[],error:null}));}};return api;}})};`;

(async () => {
  console.log('\n— util.js —');
  const app = read('app.js'), cloud = read('cloud.js'), sync = read('sync.js'), backup = read('backup.js'), html = read('index.html'), sw = read('sw.js');
  const order = ['util.js', 'cloud-config.js', 'cloud.js', 'sync.js', 'backup.js', 'app.js'].map(f => html.indexOf(`<script src="${f}"`));
  ok('index.html loads util.js first, before every other script', order.every(i => i > 0) && order.every((v, i) => !i || v > order[i - 1]), order);
  ok('the worker caches it with the app', /'\.\/util\.js'/.test(sw));
  ok('one name for "the new model is on": stayActive, newModel and stayAcct are gone',
    ![app, cloud, sync, backup].some(s => /\b(stayActive|newModel|stayAcct)\(/.test(s)) && /inNewModel/.test(app) && /inNewModel/.test(cloud));
  ok('isActive() is asked in util.js only', ![app, cloud, backup].some(s => /\.isActive\(\)/.test(strip(s))));
  ok('one copy of the helpers: randomUUID, the local date, the device id and label, base64 — util.js only',
    ![app, cloud, sync, backup].some(s => /randomUUID|padStart\(2, ?'0'\)\}-\$\{|localStorage\.getItem\('staylog_device'\)\s*;\s*if|btoa\(String\.fromCharCode/.test(strip(s))));
  ok('StayLogCloud no longer exports deviceId, newId or staffEmail (nobody used them)', !/\bdeviceId, newId,|staffEmail:/.test(cloud));

  console.log('\n— gone —');
  for (const n of ['propFilterChips', 'expPaidBadge', 'downloadReceipt', 'openWhatsApp', 'homeName', 'ensureDarkTokens', 'THEME_KEY'])
    ok(`${n} is gone from app.js`, !new RegExp(`\\b${n}\\b`).test(app));
  ok("app.js keeps no copy of index.html's theme functions", !/function (getTheme|applyTheme|setTheme)\(/.test(app) && /window\.applyTheme = function/.test(html));
  ok('unused CSS gone: .card-flat, --radius-xs (index.html), --accent-line (staff.html)',
    !/card-flat|--radius-xs/.test(html) && !/--accent-line/.test(read('staff.html')));
  ok("staff.js no longer clears the old shared cache (every phone has since v64)", !/rv_staff_cache/.test(read('staff.js')));
  ok('stale comments fixed: no v7/v8 header, no "DORMANT", no "no plain export", no "not in MIRROR", no "for the tests" on live hooks',
    !/^\s*v7:|^\s*v8:/m.test(app) && !/DORMANT/.test(sync) && !/There is no\s*\n?\s*\/\/\s*plain export/.test(app)
    && !/not in MIRROR/.test(app) && !/coverageGaps,\s*\/\/ for the tests/.test(cloud) && !/Exposed for the tests/.test(cloud));
  { const cfg = read('cloud-config.js'); const i = cfg.indexOf('vapidPublicKey:'), c = cfg.lastIndexOf('VAPID', i), s = cfg.indexOf('storeBuild:');
    ok("cloud-config.js: the VAPID comment sits over the VAPID key, not over storeBuild", c > s && c < i); }
  { const n = read('supabase/functions/notify/index.ts');
    ok('notify: no path for a database before inbox.sql or before minimal-cloud.sql', !/d\.legacy/.test(n) && !/',source,total_amount,paid'\)/.test(n)); }

  console.log('\n— texts from data —');
  const br = await chromium.launch();
  const ctx = await br.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 },
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36' });
  for (const g of ['**://*.supabase.co/**', '**fonts.googleapis.com**', '**cdn.jsdelivr.net**']) await ctx.route(g, r => r.abort());
  await ctx.route('**vendor/supabase.umd.js', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
  const page = await ctx.newPage(); const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.goto('http://127.0.0.1:' + srv.address().port + '/index.html');
  await page.waitForFunction(() => typeof state !== 'undefined' && !state._loading);
  ok('this device in words, from util.js (an Android phone is "phone")', await page.evaluate(() => deviceName()) === 'phone');
  ok('the Face ID row names the device, not "this iPhone"', /`Off · uses this \$\{deviceName\(\)\}’s Face ID`/.test(app) && !/this iPhone’s Face ID/.test(app));
  const names = await page.evaluate(() => {
    const out = {};
    out.noData = [planName('starter'), planName('pro'), planName('trial'), planName('owner')];
    out.account = [planName('starter', 1), planName('pro', 8)];
    bl.plans = [{ plan: 'starter', properties_allowed: 2 }, { plan: 'pro', properties_allowed: 10 }];
    out.rows = [planName('starter'), planName('pro')];
    bl.plans = null; return out; });
  ok('plan names carry no limit written in the code', JSON.stringify(names.noData) === JSON.stringify(['Starter', 'Pro', 'Free trial', 'Owner (no billing)']), names.noData);
  ok("…the account's own allowance when it has one", JSON.stringify(names.account) === JSON.stringify(['Starter — 1 property', 'Pro — up to 8 properties']), names.account);
  ok('…else the plan rows (stay.plans)', JSON.stringify(names.rows) === JSON.stringify(['Starter — up to 2 properties', 'Pro — up to 10 properties']), names.rows);
  const text = await page.evaluate(async () => {
    let got = null; navigator.share = async o => { got = o.text; };
    window.StayLogSync.settings = () => ({ name: 'Sea Breeze Cottages' });
    await shareInvite('abc', 'Priya'); return got; });
  ok("a manager's invite names the business", /^Priya, you're invited to help manage Sea Breeze Cottages on StayLog\./.test(text || ''), text);
  ok('no page errors', errs.length === 0, errs);
  await br.close(); srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
