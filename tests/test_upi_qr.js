/* v86: the UPI QR, drawn on the phone with the balance filled in; the old
   uploaded QR image retired (its data kept until phase 10).
   - the link: upi://pay?pa&pn&am&cu=INR&tn, every value encoded, 2 decimals,
     no tr / mc; nothing for ₹0 or without a UPI ID
   - the QR decodes back to the exact link (jsQR, in the page), on screen, in
     the shared PNG and in the PDF image; medium error correction, 4-module
     quiet zone, 240 px or more on screen, 32 mm or more in the PDF
   - the Send sheet: UPI QR code (shared as a PNG with the payment message) and
     Show UPI QR; hidden for a login that cannot send messages, platform
     guests, cancelled or paid stays; "Add your UPI ID in Settings"
   - PDFs: the confirmation and a PART PAID / UNPAID receipt carry it; a PAID
     receipt never
   - the property form: no upload; Pay by UPI; the UPI ID checked; Test QR
   - the move from the old image: pa / pn found, filled in only on "Use it",
     saved only with Save; "Please type your UPI ID" when it cannot be read
   - the old image untouched: kept on the phone, never pulled, pushed, put in
     legacy or backed up; nothing else reads it */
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
const FAKE = { upi: 'staylog.test@fakebank', payee: 'Test Payee' };
const PROP = o => ({ id: 'p1', name: 'Sea Breeze', receiptPrefix: 'SB', upiId: FAKE.upi, upiPayee: FAKE.payee, bankDetails: '', ...o });
const BK = o => ({ id: 'b1', propertyId: 'p1', guestName: 'Anita Rao', phone: '9876543210', checkIn: '2026-12-14', checkOut: '2026-12-16',
  guests: 2, totalAmount: 6300, paid: 2000, source: 'Direct', status: 'confirmed', notes: '', msgSent: {}, ...o });
const SEED = (props, bookings) => ({ properties: props, staff: [], loans: [], expenses: [], attendance: [], bookings });

(async () => {
  const base = 'http://127.0.0.1:' + srv.address().port, br = await chromium.launch();
  const open = async (seed, o = {}) => {
    const ctx = await br.newContext({ serviceWorkers: 'block', viewport: { width: o.width || 390, height: 844 } });
    for (const g of ['**://*.supabase.co/**', '**fonts.googleapis.com**', '**cdn.jsdelivr.net**']) await ctx.route(g, r => r.abort());
    await ctx.route('**vendor/supabase.umd.js', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
    const page = await ctx.newPage(); const errs = [], dialogs = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
    await page.addInitScript(() => { if (!sessionStorage.getItem('__s')) { sessionStorage.setItem('__s', '1');
      localStorage.setItem('staylog_model', JSON.stringify({ mode: 'stay', user: 'u1', account: 'acct-1' })); }
      window.__shared = []; navigator.canShare = () => true;
      navigator.share = async x => { window.__shared.push({ text: x.text || '', files: (x.files || []).map(f => f) }); }; });
    await page.goto(base + '/index.html');
    await page.waitForFunction(() => typeof state !== 'undefined' && !state._loading);
    await page.evaluate(async ([seed, o]) => {
      const Y = window.StayLogSync;
      Y.settings = () => ({ name: 'Sea Breeze', code: 'seab', time_zone: 'Asia/Kolkata', currency: 'INR', pays_directly_sources: ['Direct', 'Booking.com'] });
      Y.plan = () => ({ plan: 'trial', status: 'trialing', can_write: true, days_left: 5, properties_allowed: 5, properties_active: 1, paused_properties: [] });
      const me = o.role === 'manager' ? { role: 'manager', permissions: o.perms || {}, properties: ['p1'] } : { role: 'owner', permissions: {} };
      Y.access = () => ({ account: 'acct-1', user: 'u1', me, role: me.role, properties: me.properties || null, platformAdmin: false });
      Y.sync = async () => {};
      window.STAYLOG_REPLACE_DATA(seed);
      state.loggedIn = true; render();
      // decode helpers for the test: jsQR from the app's own vendored copy
      const jsQR = await loadQrReader();
      window.__decodeCanvas = c => { const r = jsQR(c.getContext('2d').getImageData(0, 0, c.width, c.height).data, c.width, c.height); return r && r.data; };
      window.__decodeUrl = async u => { const i = await new Promise((res, rej) => { const x = new Image(); x.onload = () => res(x); x.onerror = rej; x.src = u; });
        const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(i, 0, 0); return window.__decodeCanvas(c); };
    }, [seed, o]);
    await page.waitForTimeout(150);
    return { ctx, page, errs, dialogs };
  };
  const sheet = async (page, id = 'b1') => { await page.evaluate(id => setState({ modal: 'sendConfirm', editItem: state.data.bookings.find(b => b.id === id) }), id);
    await page.waitForTimeout(150); };

  console.log('\n— the link —');
  { const { ctx, page, errs } = await open(SEED([PROP()], [BK()]));
    const L = await page.evaluate(() => ({
      a: upiLink({ upiId: 'staylog.test@fakebank', payee: 'Test Payee', amount: 4300, note: 'SB stay 14 Dec' }),
      b: upiLink({ upiId: 'staylog.test@fakebank', payee: 'Test Payee', amount: 4300.5, note: 'SB stay 14 Dec' }),
      zero: upiLink({ upiId: 'staylog.test@fakebank', payee: 'Test Payee', amount: 0, note: 'x' }),
      special: upiLink({ upiId: 'staylog.test@fakebank', payee: 'Rao & Sons / "Raaya" #1 ₹=?', amount: 10, note: 'a&b' }),
      noId: upiLink({ upiId: '', payee: 'X', amount: 10 }),
      badId: upiLink({ upiId: 'not an id', payee: 'X', amount: 10 }),
      longNote: upiLink({ upiId: 'staylog.test@fakebank', payee: 'X', amount: 1, note: 'N'.repeat(60) }),
      ok1: upiIdOk('name@okbank'), ok2: upiIdOk('a@b'), ok3: upiIdOk('name@1bank'), ok4: upiIdOk(' x.y_z-1@bank.co ') }));
    ok('4300 → am=4300.00', L.a === 'upi://pay?pa=staylog.test%40fakebank&pn=Test%20Payee&am=4300.00&cu=INR&tn=SB%20stay%2014%20Dec', L.a);
    ok('4300.5 → am=4300.50', /&am=4300\.50&/.test(L.b), L.b);
    ok('₹0 → no link', L.zero === null);
    ok('special characters in the payee are encoded', L.special.includes('pn=' + encodeURIComponent('Rao & Sons / "Raaya" #1 ₹=?') + '&')
      && L.special.includes('tn=a%26b') && (L.special.match(/&/g) || []).length === 4, L.special);
    ok('no UPI ID → no link; a malformed one → no link', L.noId === null && L.badId === null);
    ok('no tr, mc or other merchant field', ![L.a, L.b, L.special].some(x => /[?&](tr|mc|mode|purpose|orgid|sign|url)=/.test(x)));
    ok('the note is cut to 40 characters', decodeURIComponent(L.longNote.split('tn=')[1]).length === 40);
    ok('the UPI ID check: name@bank yes, a@b (too short) and a digit-first handle no, spaces trimmed', L.ok1 && !L.ok2 && !L.ok3 && L.ok4);
    const bk = await page.evaluate(() => { const b = state.data.bookings[0];
      return { link: bookingUpiLink(b), withNo: upiNote({ ...b, receiptNo: 'SB/2026-27/014' }, state.data.properties[0]), bal: balanceDue(b) }; });
    ok('the booking: its balance, after round off, with the note "SB stay 14 Dec"', bk.link === `upi://pay?pa=staylog.test%40fakebank&pn=Test%20Payee&am=${bk.bal.toFixed(2)}&cu=INR&tn=SB%20stay%2014%20Dec`, bk);
    ok('…and "SB SB/2026-27/014" once a receipt is issued', bk.withNo === 'SB SB/2026-27/014', bk.withNo);
    const ro = await page.evaluate(() => bookingUpiLink({ ...state.data.bookings[0], totalAmount: 6302.5, paid: 2000, roundOff: 2.5 }));
    ok('a round off comes off the amount', /&am=4300\.00&/.test(ro), ro);
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }

  console.log('\n— the QR decodes back to the exact link —');
  { const { ctx, page, errs } = await open(SEED([PROP({ upiPayee: 'Rao & Sons / "Raaya"' })], [BK()]));
    const r = await page.evaluate(async () => {
      const link = bookingUpiLink(state.data.bookings[0]);
      const c = await upiQrCanvas(link, { px: 720 });
      const q = qrcode(0, 'M'); q.addData(link, 'Byte'); q.make(); const n = q.getModuleCount(), scale = c.width / (n + 8);
      const px = c.getContext('2d').getImageData(0, 0, c.width, Math.round(scale * 4)).data;
      let white = true; for (let i = 0; i < px.length; i += 4) if (px[i] < 250) { white = false; break; }
      const png = await bookingQrPng(state.data.bookings[0]);
      const pdf = await bookingQrDataUrl(state.data.bookings[0]);
      return { link, canvas: window.__decodeCanvas(c), white, scale, size: c.width,
        png: await window.__decodeUrl(URL.createObjectURL(png.blob)), pngType: png.blob.type, pdf: await window.__decodeUrl(pdf) };
    });
    ok('the drawn QR decodes to the exact link', r.canvas === r.link, r);
    ok('…with a quiet zone of 4 white modules', r.white && Number.isInteger(r.scale));
    ok('the shared PNG decodes to it too', r.png === r.link && r.pngType === 'image/png');
    ok('and the PDF image', r.pdf === r.link);
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }

  console.log('\n— the Send sheet —');
  { const { ctx, page, errs } = await open(SEED([PROP()], [BK()]), { width: 360 });
    await sheet(page);
    ok('UPI QR code and Show UPI QR beside the payment request', await page.locator('[data-pay-qr-share]').count() === 1 && await page.locator('[data-pay-qr-show]').count() === 1);
    await page.click('[data-pay-qr-show]'); await page.waitForSelector('[data-upi-qr-full] img');
    const full = await page.evaluate(async () => { const i = document.querySelector('[data-upi-qr-img]'); await i.decode();
      return { w: i.getBoundingClientRect().width, data: await window.__decodeUrl(i.src), link: bookingUpiLink(state.data.bookings[0]),
        text: document.querySelector('[data-upi-qr-full]').innerText }; });
    ok('Show UPI QR: full screen, 240 px or more on a 360 px phone', full.w >= 240, full.w);
    ok('…it decodes to the link, and says to scan with any UPI app', full.data === full.link && /Scan with any UPI app/.test(full.text) && /₹4,300/.test(full.text), full);
    await page.click('[data-upi-qr-close]');
    ok('Close takes it away', await page.locator('[data-upi-qr-full]').count() === 0);
    await page.click('[data-pay-qr-share]');
    await page.waitForFunction(() => window.__shared.length > 0, null, { timeout: 5000 }).catch(() => {});
    const sh = await page.evaluate(async () => { const s = window.__shared[0]; if (!s) return null; const f = s.files[0];
      return { text: s.text, type: f.type, name: f.name, data: await window.__decodeUrl(URL.createObjectURL(f)), link: bookingUpiLink(state.data.bookings[0]),
        sent: !!(state.data.bookings[0].msgSent || {}).payment }; });
    ok('UPI QR code: the share sheet gets one PNG…', sh && sh.type === 'image/png' && sh.name === 'UPI-QR-Sea-Breeze.png', sh);
    ok('…that decodes to the link', sh && sh.data === sh.link);
    ok('…with the payment message as its text', sh && /\*Balance due:\* ₹4,300/.test(sh.text) && sh.text.includes(FAKE.upi));
    ok('…and the payment request counts as sent', sh && sh.sent);
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }
  for (const [label, seed, o, hint] of [
    ['a manager who cannot send messages', SEED([PROP()], [BK()]), { role: 'manager', perms: { edit_bookings: true } }, false],
    ['an Airbnb guest', SEED([PROP()], [BK({ source: 'Airbnb' })]), {}, false],
    ['a cancelled stay', SEED([PROP()], [BK({ status: 'cancelled' })]), {}, false],
    ['a stay paid in full', SEED([PROP()], [BK({ paid: 6300 })]), {}, false],
    ['a property with bank details but no UPI ID', SEED([PROP({ upiId: '', bankDetails: 'Test Account' })], [BK()]), {}, true],
  ]) {
    const { ctx, page } = await open(seed, o);
    await sheet(page);
    const r = await page.evaluate(() => ({ link: bookingUpiLink(state.data.bookings[0]), btn: document.querySelectorAll('[data-pay-qr-share],[data-pay-qr-show]').length,
      body: document.body.innerText }));
    ok(`${label}: no QR, no button`, r.link === null && r.btn === 0 && !r.body.includes(FAKE.upi), r.btn);
    if (hint) ok('…and the sheet says "Add your UPI ID in Settings"', /Add your UPI ID in Settings/.test(r.body));
    await ctx.close();
  }
  { const sj = fs.readFileSync(path.join(ROOT, 'staff.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'staff.html'), 'utf8');
    ok('her page (staff.html / staff.js) has no QR, UPI ID or payment details', !/upi|qrcode|jsqr|bankDetails/i.test(sj)); }

  console.log('\n— the PDFs —');
  const pdfImages = async (page, fn, id = 'b1') => page.evaluate(async ([fn, id]) => {
    const b = state.data.bookings.find(x => x.id === id);
    const doc = await (fn === 'confirm' ? buildConfirmationPDF(b) : buildReceiptPDF(b));
    const out = doc.output(); return { images: (out.match(/\/Subtype \/Image/g) || []).length, pages: doc.getNumberOfPages(),
      caption: out.includes('Scan with any UPI app') };
  }, [fn, id]);
  { const { ctx, page, errs } = await open(SEED([PROP()], [BK(), BK({ id: 'paid', paid: 6300, receiptNo: 'SB/2026-27/001' }),
      BK({ id: 'part', receiptNo: 'SB/2026-27/002' }), BK({ id: 'air', source: 'Airbnb' })]));
    const c = await pdfImages(page, 'confirm');
    ok('the booking confirmation carries the QR, captioned', c.images >= 1 && c.caption, c);
    const p = await pdfImages(page, 'receipt', 'part');
    ok('a PART PAID receipt carries it too, on one page', p.images >= 1 && p.caption && p.pages === 1, p);
    const f = await pdfImages(page, 'receipt', 'paid');
    ok('a PAID receipt never', f.images === 0 && !f.caption, f);
    const a = await pdfImages(page, 'confirm', 'air');
    ok('nor an Airbnb guest\'s confirmation (and the QR adds no page)', a.images === 0 && !a.caption && a.pages === c.pages, a);
    const size = await page.evaluate(() => PDF_QR / 72 * 25.4);
    ok('the PDF QR is 32 mm or more', size >= 32, size);
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }

  console.log('\n— the property form —');
  { const { ctx, page, errs } = await open(SEED([PROP({ upiId: '', upiPayee: '' })], []));
    await page.evaluate(() => setState({ modal: 'addProp', editItem: state.data.properties[0] })); await page.waitForTimeout(150);
    ok('no QR upload, preview or remove', await page.locator('[data-pay-qr],[data-pay-qr-input]').count() === 0
      && !/Upload QR|Replace QR|QR image/.test(await page.locator('.modal, body').first().innerText()));
    ok('Pay by UPI: UPI ID and Payee name', await page.locator('[data-pay-upi] [data-pay="upiId"]').count() === 1 && await page.locator('[data-pay-upi] [data-pay="upiPayee"]').count() === 1);
    await page.fill('[data-pay="upiId"]', 'name at bank');
    await page.locator('button', { hasText: 'Update Property' }).click(); await page.waitForTimeout(100);
    ok('a bad UPI ID: "This doesn\'t look like a UPI ID", not saved', await page.locator('[data-upi-error]').isVisible() && await page.evaluate(() => state.data.properties[0].upiId) === '');
    await page.fill('[data-pay="upiId"]', FAKE.upi); await page.fill('[data-pay="upiPayee"]', FAKE.payee);
    await page.click('[data-upi-test]'); await page.waitForSelector('[data-upi-qr-full] img');
    const t = await page.evaluate(async () => { const i = document.querySelector('[data-upi-qr-img]'); await i.decode(); return window.__decodeUrl(i.src); });
    ok('Test QR: a ₹1 QR of the typed details', t === 'upi://pay?pa=staylog.test%40fakebank&pn=Test%20Payee&am=1.00&cu=INR&tn=Test%20from%20StayLog', t);
    await page.click('[data-upi-qr-close]');
    await page.locator('button', { hasText: 'Update Property' }).click(); await page.waitForTimeout(100);
    ok('a good one saves', await page.evaluate(() => state.data.properties[0].upiId) === FAKE.upi);
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }

  console.log('\n— the move from the old QR image —');
  // the old image: a real QR made in the page, never pasted into the repo
  const withOld = async content => {
    const { ctx, page, errs } = await open(SEED([PROP({ upiId: '', upiPayee: '' })], [BK()]));
    const img = await page.evaluate(async t => (await upiQrCanvas(t, { px: 400 })).toDataURL('image/png'), content);
    await page.evaluate(img => { state.data.properties[0].upiQr = img; saveData(state.data); }, img);
    await page.evaluate(() => setState({ modal: 'addProp', editItem: state.data.properties[0] }));
    return { ctx, page, errs, img };
  };
  { const { ctx, page, errs, img } = await withOld('upi://pay?pa=old.id@fakebank&pn=Old%20Name&cu=INR');
    await page.waitForSelector('[data-upi-use]', { timeout: 5000 }).catch(() => {});
    ok('"We found UPI ID old.id@fakebank in your old QR. Use it?"', /We found UPI ID old\.id@fakebank in your old QR\. Use it\?/.test(await page.locator('[data-upi-old]').innerText()));
    ok('…nothing filled in or saved before the owner says so', await page.inputValue('[data-pay="upiId"]') === '' && await page.evaluate(() => state.data.properties[0].upiId) === '');
    await page.click('[data-upi-use]');
    ok('Use it: UPI ID and Payee name filled in', await page.inputValue('[data-pay="upiId"]') === 'old.id@fakebank' && await page.inputValue('[data-pay="upiPayee"]') === 'Old Name');
    ok('…still not saved until Save', await page.evaluate(() => state.data.properties[0].upiId) === '');
    await page.locator('button', { hasText: 'Update Property' }).click(); await page.waitForTimeout(100);
    const p = await page.evaluate(() => state.data.properties[0]);
    ok('Save keeps them', p.upiId === 'old.id@fakebank' && p.upiPayee === 'Old Name');
    ok('the old image is left exactly as it was on the phone', p.upiQr === img);
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }
  for (const [label, content] of [['a QR that is not a UPI link', 'hello, this is not a payment'], ['a UPI link with a bad ID', 'upi://pay?pa=bad&pn=X']]) {
    const { ctx, page } = await withOld(content);
    await page.waitForSelector('[data-upi-type]', { timeout: 5000 }).catch(() => {});
    ok(`${label}: "Please type your UPI ID"`, /Please type your UPI ID/.test(await page.locator('[data-upi-old]').innerText()) && await page.locator('[data-upi-use]').count() === 0);
    await ctx.close();
  }
  { const { ctx, page } = await open(SEED([PROP({ upiId: '', upiPayee: '', upiQr: 'data:image/png;base64,bm90IGFuIGltYWdl' })], []));
    await page.evaluate(() => setState({ modal: 'addProp', editItem: state.data.properties[0] }));
    await page.waitForSelector('[data-upi-type]', { timeout: 5000 }).catch(() => {});
    ok('an image that cannot be read: "Please type your UPI ID"', /Please type your UPI ID/.test(await page.locator('[data-upi-old]').innerText()));
    await ctx.close(); }
  { const { ctx, page } = await open(SEED([PROP({ upiQr: 'data:image/png;base64,bm90IGFuIGltYWdl' })], []));
    await page.evaluate(() => setState({ modal: 'addProp', editItem: state.data.properties[0] })); await page.waitForTimeout(300);
    ok('with a UPI ID already set, the old image is not even read', await page.locator('[data-upi-old]').isHidden());
    await ctx.close(); }

  console.log('\n— the old image is untouched and goes nowhere —');
  { const { ctx, page } = await open(SEED([PROP({ upiQr: 'data:image/png;base64,OLDIMAGE' })], [BK()]));
    const r = await page.evaluate(() => { const Y = window.StayLogSync, p = state.data.properties[0];
      const row = Y._toRow('properties', p, 'acct-1');
      const back = Y._fromRow('properties', { id: 'p1', name: 'Sea Breeze', upi_id: 'staylog.test@fakebank', upi_qr: 'data:image/png;base64,SERVER' }, p);
      return { row, back, spec: Y.SPEC.properties.map(s => s[0]), local: Y.LOCAL_ONLY.properties,
        exp: (() => { const D = JSON.parse(JSON.stringify(state.data)); (D.properties || []).forEach(p => { delete p.signature; delete p.upiQr; }); return D; })() }; });
    ok('the sync never pushes it: no upi_qr column, nothing in legacy', !('upi_qr' in r.row) && !JSON.stringify(r.row).includes('OLDIMAGE'), r.row);
    ok('nor takes it from the server: the phone keeps its own copy', r.back.upiQr === 'data:image/png;base64,OLDIMAGE', r.back.upiQr);
    ok('it is a phone-only field, out of the column list', !r.spec.includes('upiQr') && r.local.includes('upiQr'));
    await ctx.close(); }
  { const sync = fs.readFileSync(path.join(ROOT, 'sync.js'), 'utf8'), bk = fs.readFileSync(path.join(ROOT, 'backup.js'), 'utf8');
    ok('a pull drops upi_qr and upi_qr_enc before rows are opened (the server never decrypts it for the phone)',
      /table === 'properties'\) for \(const r of data \|\| \[\]\) \{ delete r\.upi_qr; delete r\.upi_qr_enc; \}\s*\n\s*rows\.push\(\.\.\.\(await openRows/.test(sync));
    ok('it is not sealed or sent as "" any more', !/SEALED = \{ properties: \[[^\]]*'upi_qr'/.test(sync));
    ok('new encrypted backups leave it out', /\(copy\.properties \|\| \[\]\)\.forEach\(p => \{ delete p\.upiQr; \}\)/.test(bk));
    const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const uses = app.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /\bupiQr\b/.test(l))
      .filter(([, l]) => !/delete p\.upiQr|'signature','upiQr'\];   \/\/ the last two: images|qrs\[p\.id\]|if\(f\.upiQr&&!String\(f\.upiId|readOldUpiQr\(f\.upiQr\)/.test(l));
    ok('app.js reads the old image nowhere but the one-time move (and export / restore keep it out)', uses.length === 0, uses);
    ok('no SQL in this release touches upi_qr', !fs.readdirSync(path.join(ROOT, 'supabase/stay')).some(f => /^2\d-/.test(f))); }

  await br.close(); srv.close();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
