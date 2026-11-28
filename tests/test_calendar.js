/* v79: the Bookings calendar redesigned for an iPhone.
   - List | Calendar switch, remembered; the bottom tab opens the last view
   - at 360, 390 and 430px: no sideways overflow, all seven columns inside
     the 16px gutters
   - a stay is one bar per week, from the middle of check-in day to the middle
     of check-out day; crossing a week it wraps with squared edges; a
     check-out and a same-day check-in sit side by side
   - "Ananya · 2n", colour by source, past faded, cancelled hidden, a double
     booking outlined red
   - a row per property with All properties (named above), one with one
     property selected
   - ‹ › (44px), swipe, Today; today highlighted
   - tapping a day lists who checks in, out and stays; a tap opens the booking
   - the day card and last week clear of the tab bar; dark mode uses tokens */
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
const bk = (id, prop, name, ci, co, o = {}) => ({ id, propertyId: prop, guestName: name, phone: '9876543210', checkIn: ci, checkOut: co, guests: 2,
  totalAmount: 5000, paid: 0, source: 'Direct', status: 'confirmed', msgSent: {}, ...o });
// March 2027: the 1st is a Monday; weeks start on Sunday (28 Feb, 7 Mar, 14 Mar, …)
const SEED = () => ({ properties: [{ id: 'p1', name: 'Sea Breeze Cottage' }, { id: 'p2', name: 'Hill View' }], staff: [], loans: [], expenses: [], attendance: [],
  bookings: [
    bk('wrap', 'p1', 'Vikram Rao', '2027-03-05', '2027-03-09'),                              // Fri → Tue: crosses into the week of 7 Mar
    bk('out', 'p1', 'Ananya Shetty', '2027-03-15', '2027-03-17'),                            // leaves Wed 17th…
    bk('in', 'p1', 'Rahul Nair', '2027-03-17', '2027-03-19', { source: 'Airbnb' }),          // …arrives Wed 17th
    bk('p2stay', 'p2', 'Meera Iyer', '2027-03-16', '2027-03-18', { source: 'Booking.com', guests: 3 }),
    bk('cxl', 'p1', 'Cancelled Guest', '2027-03-20', '2027-03-22', { status: 'cancelled' }),
    bk('c1', 'p2', 'Clash One', '2027-03-24', '2027-03-26', { source: 'Agoda' }),
    bk('c2', 'p2', 'Clash Two', '2027-03-25', '2027-03-27'),
    bk('past', 'p1', 'Old Stay', D(-12), D(-10)),
  ] });

(async () => {
  const base = 'http://127.0.0.1:' + srv.address().port, br = await chromium.launch();
  const open = async (o = {}) => {
    const ctx = await br.newContext({ serviceWorkers: 'block', viewport: { width: o.width || 390, height: 844 }, colorScheme: o.dark ? 'dark' : 'light' });
    for (const g of ['**://*.supabase.co/**', '**fonts.googleapis.com**', '**cdn.jsdelivr.net**']) await ctx.route(g, r => r.abort());
    await ctx.route('**vendor/supabase.umd.js', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
    const page = await ctx.newPage(); const errs = [];
    page.on('pageerror', e => errs.push(e.message)); page.on('dialog', d => d.accept());
    await page.addInitScript(s => { if (!sessionStorage.getItem('__s')) { sessionStorage.setItem('__s', '1'); localStorage.setItem('staylog_v2', JSON.stringify(s)); } }, SEED());
    await page.goto(base + '/index.html');
    await page.waitForFunction(() => typeof state !== 'undefined' && !state._loading);
    await page.evaluate(m => { state.loggedIn = true; setState({ tab: 'calendar', calMonth: m || { year: 2027, month: 2 }, calDay: null }); }, o.month || null);
    await page.waitForTimeout(250);
    return { ctx, page, errs };
  };
  const bars = (page, id) => page.$$eval(`[data-cal-bar="${id}"]`, els => els.map(e => { const r = e.getBoundingClientRect();
    return { lane: e.dataset.lane, from: +e.dataset.from, to: +e.dataset.to, openStart: !!e.dataset.openStart, openEnd: !!e.dataset.openEnd,
      left: r.left, right: r.right, top: r.top, text: e.textContent, week: e.closest('[data-cal-week]').dataset.calWeek,
      bg: getComputedStyle(e).backgroundColor, opacity: getComputedStyle(e).opacity, shadow: getComputedStyle(e).boxShadow,
      radius: getComputedStyle(e).borderRadius }; }));
  const month = page => page.locator('[data-cal-month]').innerText();

  console.log('\n— it fits the phone —');
  for (const w of [360, 390, 430]) {
    const { ctx, page, errs } = await open({ width: w });
    const m = await page.evaluate(() => {
      const vw = window.innerWidth, doc = document.documentElement.scrollWidth;
      const grid = document.querySelector('[data-cal-grid]').getBoundingClientRect();
      const days = [...document.querySelectorAll('[data-cal-week] [data-day]')].map(e => e.getBoundingClientRect());
      const over = [...document.querySelectorAll('[data-calendar] *')].filter(e => e.getBoundingClientRect().right > vw + 0.5).length;
      return { vw, doc, gl: grid.left, gr: grid.right, minL: Math.min(...days.map(r => r.left)), maxR: Math.max(...days.map(r => r.right)),
        widths: [...new Set(days.slice(0, 7).map(r => Math.round(r.width)))], over };
    });
    ok(`${w}px: no sideways scroll, nothing past the edge`, m.doc <= m.vw && m.over === 0, m);
    ok(`${w}px: the grid sits in the 16px gutters and all 7 columns are fully inside it`, Math.abs(m.gl - 16) <= 1 && Math.abs(m.vw - m.gr - 16) <= 1
      && m.minL >= m.gl - 0.5 && m.maxR <= m.gr + 0.5 && m.widths.length <= 2, m);
    ok(`${w}px: no page errors`, errs.length === 0, errs);
    await ctx.close();
  }

  console.log('\n— stays as bars —');
  { const { ctx, page, errs } = await open();
    const w = await bars(page, 'wrap');
    ok('a stay crossing a week: two pieces, the first squared at its end, the second at its start', w.length === 2
      && w[0].week === '2027-02-28' && w[0].from === 5.5 && w[0].to === 7 && w[0].openEnd && !w[0].openStart
      && w[1].week === '2027-03-07' && w[1].from === 0 && w[1].to === 2.5 && w[1].openStart && !w[1].openEnd, w);
    ok('…squared edges: no rounding on the open sides', /^0px 6px 6px 0px$/.test(w[1].radius) && /^6px 0px 0px 6px$/.test(w[0].radius), [w[0].radius, w[1].radius]);
    const [o] = await bars(page, 'out'), [i] = await bars(page, 'in');
    ok('a check-out and a same-day check-in: side by side, not overlapping, in the same row', o.lane === i.lane && o.to === i.from && o.to === 3.5
      && o.right <= i.left + 0.5, { o, i });
    ok('the label is first name and nights', o.text === 'Ananya · 2n' && w[0].text === 'Vikram · 4n', [o.text, w[0].text]);
    ok('one bar per stay per week (not a chip on every day)', (await page.$$('[data-cal-bar="out"]')).length === 1);
    const tokens = await page.evaluate(() => { const c = document.createElement('div'); document.body.appendChild(c);
      const out = {}; for (const k of ['direct', 'airbnb', 'booking', 'other']) { c.style.background = `var(--src-${k})`; out[k] = getComputedStyle(c).backgroundColor; } c.remove(); return out; });
    const [p2] = await bars(page, 'p2stay'), [c1] = await bars(page, 'c1');
    ok('colour by source: Direct green, Airbnb red, Booking.com blue, others grey', o.bg === tokens.direct && i.bg === tokens.airbnb
      && p2.bg === tokens.booking && c1.bg === tokens.other && new Set(Object.values(tokens)).size === 4, { o: o.bg, i: i.bg, p2: p2.bg, c1: c1.bg, tokens });
    ok('a small key above the grid', /Direct/.test(await page.locator('[data-cal-key]').innerText()) && /Booking\.com/.test(await page.locator('[data-cal-key]').innerText()));
    ok('cancelled stays are hidden', (await page.$$('[data-cal-bar="cxl"]')).length === 0);
    const c2 = (await bars(page, 'c2'))[0];
    ok('a double booking is outlined in red', /rgb/.test(c1.shadow) && c1.shadow !== 'none' && c2.shadow !== 'none' && o.shadow === 'none', [c1.shadow, o.shadow]);
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }
  { const now = new Date(Date.now() - 11 * 864e5);
    const { ctx, page } = await open({ month: { year: now.getFullYear(), month: now.getMonth() } });
    const p = await bars(page, 'past');
    ok('a past stay is faded', p.length >= 1 && Number(p[0].opacity) < 0.6, p);
    await ctx.close(); }

  console.log('\n— a row per property —');
  { const { ctx, page } = await open();
    const lanes = { p1: (await bars(page, 'out'))[0].lane, p2: (await bars(page, 'p2stay'))[0].lane };
    ok('All properties: each property its own row, in a fixed order', lanes.p1 === '0' && lanes.p2 === '1', lanes);
    const names = await page.locator('[data-cal-rows]').innerText();
    ok('…the rows named above the grid, top to bottom', /1 Sea Breeze Cottage · 2 Hill View/.test(names), names);
    const [o] = await bars(page, 'out'), [p2] = await bars(page, 'p2stay');
    ok('…the second row sits below the first in the same week', p2.top > o.top);
    await page.evaluate(() => setState({ filterProp: 'p2' })); await page.waitForTimeout(150);
    ok('one property selected: a single row, only its stays, no row names', (await page.$$('[data-cal-bar="out"]')).length === 0
      && (await bars(page, 'p2stay'))[0].lane === '0' && await page.locator('[data-cal-rows]').count() === 0);
    await ctx.close(); }

  console.log('\n— changing month —');
  { const { ctx, page } = await open();
    const sz = await page.locator('[data-cal-next]').boundingBox();
    ok('‹ › are at least 44px', sz.width >= 44 && sz.height >= 44, sz);
    await page.click('[data-cal-next]'); await page.waitForTimeout(150);
    ok('› goes to the next month', await month(page) === 'April 2027');
    await page.click('[data-cal-prev]'); await page.click('[data-cal-prev]'); await page.waitForTimeout(150);
    ok('‹ goes back', await month(page) === 'February 2027');
    const swipe = (from, to) => page.evaluate(([a, b]) => { const g = document.querySelector('[data-cal-grid]');
      g.dispatchEvent(new PointerEvent('pointerdown', { clientX: a, clientY: 400, bubbles: true }));
      g.dispatchEvent(new PointerEvent('pointerup', { clientX: b, clientY: 410, bubbles: true })); }, [from, to]);
    await swipe(320, 80); await page.waitForTimeout(150);
    ok('swiping left: the next month', await month(page) === 'March 2027');
    await swipe(80, 320); await page.waitForTimeout(150);
    ok('swiping right: the month before', await month(page) === 'February 2027');
    await swipe(200, 220); await page.waitForTimeout(150);
    ok('a small movement is not a swipe', await month(page) === 'February 2027');
    ok('on another month, a Today button', await page.locator('[data-cal-today]').count() === 1);
    await page.click('[data-cal-today]'); await page.waitForTimeout(150);
    const now = new Date(), MN = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    ok('Today returns to this month, and the button goes', await month(page) === `${MN[now.getMonth()]} ${now.getFullYear()}` && await page.locator('[data-cal-today]').count() === 0);
    ok('today\'s date is highlighted', await page.locator(`[data-day-num="${D(0)}"][data-today]`).count() === 1);
    await ctx.close(); }

  console.log('\n— tapping a day —');
  { const { ctx, page, errs } = await open();
    await page.click('[data-day="2027-03-17"]'); await page.waitForTimeout(200);
    const g = await page.$$eval('[data-cal-guest]', els => els.map(e => e.dataset.calGuest + ':' + e.dataset.kind));
    ok('the card lists that day: in, out and staying', g.join() === 'in:in,out:out,p2stay:staying', g);
    const t = await page.locator('[data-cal-day]').innerText();
    ok('…with name, property and guests', /Meera Iyer/.test(t) && /Hill View · 3 guests/.test(t) && /Checking in · 1/i.test(t) && /Checking out · 1/i.test(t) && /Staying · 1/i.test(t), t);
    await page.click('[data-day="2027-03-21"]'); await page.waitForTimeout(150);
    ok('a day with only a cancelled stay: no guests', /No guests this day/.test(await page.locator('[data-cal-day]').innerText()));
    await page.click('[data-day="2027-03-17"]'); await page.waitForTimeout(150);
    await page.click('[data-cal-guest="p2stay"]'); await page.waitForTimeout(300);
    ok('tapping a guest opens the booking', await page.evaluate(() => state.tab === 'bookings' && state.expandedBooking === 'p2stay'));
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }
  { const { ctx, page } = await open();
    await page.click('[data-day="2027-03-30"]'); await page.waitForTimeout(150);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await page.waitForTimeout(200);
    const r = await page.evaluate(() => ({ card: document.querySelector('[data-cal-day]').getBoundingClientRect().bottom,
      week: [...document.querySelectorAll('[data-cal-week]')].pop().getBoundingClientRect().bottom,
      bar: document.querySelector('[data-tabbar]').getBoundingClientRect().top }));
    ok('scrolled to the end, the day card and the last week are above the tab bar', r.card <= r.bar && r.week <= r.bar, r);
    await ctx.close(); }

  console.log('\n— List | Calendar —');
  { const { ctx, page } = await open();
    ok('the switch at the top, Calendar on; no separate calendar icon', await page.locator('[data-view="calendar"][aria-selected="true"]').count() === 1
      && await page.locator('[aria-label="Calendar"]').count() === 0);
    ok('the bottom tab says Bookings, and is the current one', /Bookings/.test(await page.locator('[data-tab="bookings"]').innerText())
      && await page.locator('[data-tab="bookings"][aria-current="page"]').count() === 1);
    await page.click('[data-view="list"]'); await page.waitForTimeout(150);
    ok('List: the list, and the choice remembered', await page.evaluate(() => state.tab) === 'bookings'
      && await page.evaluate(() => localStorage.getItem('staylog_bookings_view')) === 'list');
    await page.click('[data-view="calendar"]'); await page.waitForTimeout(150);
    await page.evaluate(() => setState({ tab: 'dashboard' })); await page.waitForTimeout(100);
    await page.click('[data-tab="bookings"]'); await page.waitForTimeout(150);
    ok('the bottom tab opens the view last chosen (Calendar)', await page.evaluate(() => state.tab) === 'calendar');
    await page.reload(); await page.waitForFunction(() => typeof state !== 'undefined' && !state._loading);
    await page.evaluate(() => { state.loggedIn = true; render(); }); await page.waitForTimeout(150);
    await page.click('[data-tab="bookings"]'); await page.waitForTimeout(150);
    ok('…and after closing and opening the app', await page.evaluate(() => state.tab) === 'calendar');
    await ctx.close(); }

  console.log('\n— dark mode —');
  { const { ctx, page } = await open({ dark: true });
    const [o] = await bars(page, 'out');
    const light = await (async () => { const x = await open(); const [b] = await bars(x.page, 'out'); await x.ctx.close(); return b.bg; })();
    const ink = await page.$eval('[data-cal-bar="out"]', e => getComputedStyle(e).color);
    ok('dark mode: the bars take the dark tokens', o.bg !== light && ink !== 'rgb(255, 255, 255)', { dark: o.bg, light, ink });
    await ctx.close(); }

  await br.close(); srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
