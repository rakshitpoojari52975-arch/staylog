/* v78 in the app: fields kept encrypted on the server (16-encryption.sql).
   - pulled rows are opened through stay.open_rows; the phone's data never
     holds ciphertext; a second sync sends nothing back
   - changes go up through apply_change_open; a cleared value as ""
   - before 16 has run, apply_change as before
   - a phone that synced before v78 reads everything again once */
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const T = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + (x !== undefined ? '  → ' + JSON.stringify(x) : ''))); };
const srv = http.createServer((q, r) => { const p = path.join(ROOT, (q.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': T[path.extname(p)] || 'text/plain' }); r.end(fs.readFileSync(p)); }).listen(0);
const D = n => { const d = new Date(); d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const PLAN = {
  trial5: { plan: 'trial', status: 'trialing', can_write: true, reason: null, days_left: 5, trial_ends_at: new Date(Date.now() + 5 * 864e5).toISOString(),
    properties_allowed: 5, properties_active: 2, paused_properties: [] },
  expired: { plan: 'trial', status: 'expired', can_write: false, days_left: null, trial_ends_at: new Date(Date.now() - 864e5).toISOString(),
    reason: 'Your free trial has ended — subscribe to keep adding bookings. Your data is safe and you can still view and export it.',
    properties_allowed: 5, properties_active: 2, paused_properties: [] },
  pro: { plan: 'pro', status: 'active', can_write: true, reason: null, current_period_end: '2026-12-21T00:00:00Z',
    properties_allowed: 5, properties_active: 2, paused_properties: [] },
  owner: { plan: 'owner', status: 'active', can_write: true, reason: null, properties_allowed: null, properties_active: 2, paused_properties: [] },
};
const BILL = {
  closed: { open: false, has_subscription: false, cancel_at_period_end: false, pending: false, gstin: null, repeat_trial: false },
  open: { open: true, has_subscription: false, cancel_at_period_end: false, pending: false, gstin: null, repeat_trial: false },
  pending: { open: true, has_subscription: false, cancel_at_period_end: false, pending: true, gstin: null, repeat_trial: false },
  live: { open: true, subscription_plan: 'pro_monthly', has_subscription: true, cancel_at_period_end: false, pending: false, gstin: '29ABCDE1234F1Z5', repeat_trial: false },
  cancelling: { open: true, subscription_plan: 'pro_monthly', has_subscription: true, cancel_at_period_end: true, pending: false, gstin: null, repeat_trial: false },
  repeat: { open: true, has_subscription: false, cancel_at_period_end: false, pending: false, gstin: null, repeat_trial: true },
};
const PLANS = [{ id: 'starter_monthly', plan: 'starter', period: 'monthly', amount_paise: 49900, currency: 'INR', properties_allowed: 1, active: true, sort: 1 },
  { id: 'pro_yearly', plan: 'pro', period: 'yearly', amount_paise: 999900, currency: 'INR', properties_allowed: 5, active: true, sort: 4 }];
const INVOICES = [
  { id: 'i2', number: 'SL/2026-27/0002', issued_at: '2026-11-20T10:00:00Z', description: 'StayLog Pro — monthly subscription', amount_paise: 118000, taxable_paise: 100000,
    gst_paise: 18000, gst_rate: 18, tax_invoice: true, seller: { name: 'Rakshit Poojari', address: '1331, 3rd floor, Sector 37, Faridabad - 121003', gstin: '06ABCDE1234F1Z5', sac: '998314' },
    buyer: { name: 'Sea Breeze', gstin: '29ABCDE1234F1Z5' }, razorpay_payment_id: 'pay_2', period_start: '2026-11-20T00:00:00Z', period_end: '2026-12-20T00:00:00Z' },
  { id: 'i1', number: 'SL/2026-27/0001', issued_at: '2026-10-20T10:00:00Z', description: 'StayLog Pro — monthly subscription', amount_paise: 99900, taxable_paise: 99900,
    gst_paise: 0, gst_rate: 0, tax_invoice: false, seller: { name: 'Rakshit Poojari', address: '1331, 3rd floor, Sector 37, Faridabad - 121003', gstin: null },
    buyer: { name: 'Sea Breeze', gstin: null }, razorpay_payment_id: 'pay_1' }];
const STUB = o => `(function(){
  const S=window.__server={admin:${!!o.admin},calls:[],invokes:[],updates:[],plan:${JSON.stringify(PLAN[o.plan] || null)},
    billing:${JSON.stringify(BILL[o.bill] || null)},plans:${JSON.stringify(PLANS)},invoices:${JSON.stringify(o.invoices ? INVOICES : [])},
    pset:{id:1,billing_open:true,gst_enabled:false,gst_rate:18,seller_name:'Rakshit Poojari',seller_address:'1331, 3rd floor, Sector 37, Faridabad - 121003',seller_gstin:null,sac_code:null,invoice_prefix:'SL'},
    allPlans:${JSON.stringify([...PLANS, { id: 'pro_monthly', plan: 'pro', period: 'monthly', amount_paise: null, razorpay_plan_id: null, properties_allowed: 5, active: false, sort: 3 }])},
    invokeAnswer:${JSON.stringify(o.invokeAnswer || null)},pulls:[],applies:[],noApplyOpen:${!!o.noApplyOpen},
    props:[{account_id:'acct-1',id:'p1',name:'Sea Breeze',version:3,updated_at:'2026-11-20T00:00:00Z',deleted_at:null,legacy:null,
      wifi_password:null,wifi_password_enc:'\\x0102',bank_details:null,bank_details_enc:null,arrival_instructions:null,arrival_instructions_enc:'\\x0304'}],
    session:{user:{id:'u1',email:'me@example.com'},access_token:'t'},
    settings:{name:'Sea Breeze',code:'seabreeze',time_zone:'Asia/Kolkata',currency:'INR',pays_directly_sources:['Direct','Booking.com'],owner_name:'Asha',migrated_from:${o.plan === 'owner' ? "'old'" : 'null'}},
    accounts:[{id:'acct-1',name:'Sea Breeze',code:'seabreeze',plan:'trial',status:'trialing',can_write:true,trial_ends_at:'2026-11-28T00:00:00Z',properties:2,properties_allowed:5,owner:'Asha',last_activity:'2026-11-20T00:00:00Z'},
      {id:'acct-2',name:'Hill View',code:'hill',plan:'pro',status:'active',can_write:true,properties:1,properties_allowed:5,owner:'Ravi',last_activity:'2026-11-20T00:00:00Z'},
      {id:'acct-rv',name:'Raaya Vasyam',code:'raaya',plan:'owner',status:'active',can_write:true,properties:1,properties_allowed:null,owner:'Rakshit',last_activity:'2026-11-21T00:00:00Z'}]};
  const access=()=>({role:'owner',permissions:{edit_bookings:true,send_messages:true,mark_paid:true,see_money:true,add_expenses:true,manage_staff:true,edit_properties:true},properties:null});
  function q(table){const st={op:'select'};
    const api={select(){return api;},eq(){return api;},in(){return api;},is(){return api;},gt(){st.gt=true;return api;},order(){return api;},range(){return api;},not(){return api;},gte(){return api;},limit(){return api;},
      update(v){st.op='update';st.v=v;return api;},insert(){st.op='insert';return api;},delete(){st.op='delete';return api;},upsert(){st.op='upsert';return api;},
      then(res,rej){let data=[],error=null;
        if(st.op==='select')S.pulls.push(table+(st.gt?':since':':all'));
        if(table==='app_status')data=[{id:1,min_version:62,model:'stay'}];
        else if(table==='properties'&&st.op==='select')data=S.props;
        else if(table==='ical_feeds'&&st.op==='select')data=[{account_id:'acct-1',id:'f1',property_id:'p1',platform:'Airbnb',url:null,url_enc:'\\x0506',connected:false}];
        else if(table==='members'&&st.op==='select')data=[{account_id:'acct-1',role:'owner',active:true,accounts:{name:'Sea Breeze',code:'seabreeze'}}];
        else if(table==='accounts'&&st.op==='update'){S.updates.push(st.v);if(S.billing&&'gstin' in st.v)S.billing={...S.billing,gstin:st.v.gstin};}
        else if(table==='accounts')data=[S.settings];
        else if(table==='plans')data=S.admin?S.allPlans:S.plans;
        else if(table==='platform_settings')data=[S.pset];
        else if(table==='invoices')data=S.invoices;
        return Promise.resolve({data,error}).then(res,rej);}};
    return api;}
  window.supabase={createClient:()=>({
    auth:{getSession:async()=>({data:{session:S.session}}),signOut:async()=>({error:null}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
    functions:{async invoke(name,{body}){S.invokes.push([name,body]);
      if(S.invokeAnswer&&S.invokeAnswer.error)return{data:null,error:{message:'non-2xx',context:{json:async()=>({error:S.invokeAnswer.error})}}};
      if(body.action==='subscribe'){S.billing={...S.billing,pending:true};return{data:{ok:true,url:'https://rzp.io/i/abc',subscription:'sub_1'},error:null};}
      if(body.action==='cancel'){S.billing={...S.billing,cancel_at_period_end:true};return{data:{ok:true,until:'2026-12-21T00:00:00Z'},error:null};}
      return{data:{},error:null};}},
    from:t=>q(t), rpc:async()=>({data:null,error:null}),
    schema:()=>({from:t=>q(t),async rpc(n,a){S.calls.push([n,a]);
      if(n==='my_access')return{data:access(),error:null};
      if(n==='am_platform_admin')return{data:S.admin,error:null};
      if(n==='legal_pending')return{data:[],error:null};
      if(n==='account_state')return{data:S.plan,error:null};
      if(n==='billing_state')return{data:S.billing,error:null};
      if(n==='open_rows'){S.opened=(S.opened||0)+1;const dec={'\\x0102':'wifi-secret','\\x0304':'Take the left lane','\\x0506':'https://www.airbnb.com/calendar/ical/1.ics?s=made-up'};
        return{data:a.p_rows.map(r=>{const o={...r};for(const c of ['wifi_password','bank_details','arrival_instructions','id_proof_number','url']){
          if(o[c+'_enc'])o[c]=dec[o[c+'_enc']];delete o[c+'_enc'];}return o;}),error:null};}
      if(n==='apply_change_open'&&S.noApplyOpen)return{data:null,error:{code:'PGRST202',message:'Could not find the function stay.apply_change_open'}};
      if(n==='apply_change_open'||n==='apply_change'){S.applies.push([n,a]);
        // as the server does: the whole row back (opened for _open), the change in it
        S.plain=S.plain||{wifi_password:'wifi-secret',bank_details:null,arrival_instructions:'Take the left lane'};
        const base=a.p_table==='properties'?{...S.props[0],...S.plain}:{};
        for(const k of ['wifi_password','bank_details','arrival_instructions'])if(k in a.p_row)S.plain[k]=a.p_row[k]===''?null:a.p_row[k];
        const row={...base,...a.p_row,...(a.p_table==='properties'?S.plain:{}),version:(a.p_base_version||0)+1,updated_at:new Date().toISOString(),deleted_at:null,legacy:null};
        for(const k of Object.keys(row))if(k.endsWith('_enc'))delete row[k];
        return{data:{status:'ok',row},error:null};}
      if(n==='admin_accounts')return{data:S.accounts,error:null};
      if(n==='admin_billing')return{data:{'acct-1':{repeat_trial:true,repeat_of:'Old Stay',invoices:0,paid_paise:0},'acct-2':{subscription_plan:'pro_monthly',invoices:2,paid_paise:217900,has_subscription:true}},error:null};
      if(n==='admin_save_plan'||n==='admin_save_settings')return{data:{ok:true},error:null};
      if(n==='apply_change')return{data:{status:'ok',row:{...a.p_row,version:1,updated_at:new Date().toISOString(),deleted_at:null,legacy:null}},error:null};
      return{data:null,error:null};}}),
  })};})();`;
const DATA = { properties: [{ id: 'p1', name: 'Sea Breeze' }], staff: [], loans: [], expenses: [], attendance: [],
  bookings: [{ id: 'b1', propertyId: 'p1', guestName: 'Anita Rao', phone: '9876543210', checkIn: D(1), checkOut: D(3), guests: 2, totalAmount: 6000, paid: 1000,
    source: 'Direct', status: 'confirmed', msgSent: {}, idProofType: 'Passport', idProofNumber: 'Z1234567', idProofImage: 'data:image/png;base64,AAAA' },
    { id: 'b2', propertyId: 'p2', guestName: 'Kiran', phone: '9876500000', checkIn: D(4), checkOut: D(6), guests: 2, totalAmount: 5000, paid: 0,
    source: 'Direct', status: 'confirmed', msgSent: {} }] };

(async () => {
  const base = 'http://127.0.0.1:' + srv.address().port, br = await chromium.launch();
  const open = async (o) => {
    const ctx = await br.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    for (const g of ['**fonts.googleapis.com**', '**cdn.jsdelivr.net**']) await ctx.route(g, r => r.abort());
    if (o.store) await ctx.route('**/cloud-config.js', r => r.fulfill({ contentType: 'text/javascript',
      body: fs.readFileSync(path.join(ROOT, 'cloud-config.js'), 'utf8').replace('storeBuild: false', 'storeBuild: true') }));
    await ctx.route('**vendor/supabase.umd.js', r => r.fulfill({ contentType: 'text/javascript', body: STUB(o) }));
    const page = await ctx.newPage(); const errs = [], dialogs = [];
    page.on('pageerror', e => errs.push(e.message)); page.on('dialog', async d => { dialogs.push(d.message()); await d.accept(); });
    await page.addInitScript(() => { window.__opened = []; window.open = (u) => { const w = { u, location: {}, closed: false, close() { this.closed = true; }, opener: 1 };
      window.__opened.push(w); return w; }; });
    if (o.seedState) await page.addInitScript(st => {
      // on the first load and the reload the harness does (then the app's own)
      const n = Number(sessionStorage.getItem('__st') || 0); if (n >= 2) return; sessionStorage.setItem('__st', String(n + 1));
      const r = indexedDB.open('staylog_stay', 1);
      r.onupgradeneeded = e => e.target.result.createObjectStore('state');
      r.onsuccess = e => e.target.result.transaction('state', 'readwrite').objectStore('state').put(st, 'u1:acct-1');
    }, o.seedState);
    await page.addInitScript(s => {
      if (sessionStorage.getItem('__s')) return; sessionStorage.setItem('__s', '1');
      localStorage.setItem('staylog_model', JSON.stringify({ mode: 'stay', user: 'u1', account: 'acct-1' }));
      const r = indexedDB.open('staylog_db', 1);
      r.onupgradeneeded = e => e.target.result.createObjectStore('appdata');
      r.onsuccess = e => e.target.result.transaction('appdata', 'readwrite').objectStore('appdata').put(s, 'staylog_stay_data:u1:acct-1');
    }, DATA);
    await page.goto(base + '/index.html' + (o.hash || ''));
    await page.waitForFunction(() => typeof state !== 'undefined' && !state._loading);
    await page.reload(); await page.waitForFunction(() => typeof state !== 'undefined' && !state._loading);
    await page.evaluate(() => { state.loggedIn = true; state.auth = { pin: '1234' }; render(); });
    await page.waitForTimeout(300);
    await page.evaluate(() => window.StayLogSync.sync()); await page.waitForTimeout(400);
    await page.evaluate(() => { if (state.modal === 'legalAccept') closeModal(); render(); });
    return { ctx, page, errs, dialogs };
  };
  const toast = page => page.locator('[data-toast]').innerText().catch(() => '');
  const account = async page => { await page.evaluate(() => setState({ modal: 'account' })); await page.waitForTimeout(400);
    return page.locator('[data-plan]').innerText().catch(() => ''); };
  const S = (page, k) => page.evaluate(k => window.__server[k], k);

  const prop = page => page.evaluate(() => JSON.parse(JSON.stringify(state.data.properties.find(p => p.id === 'p1'))));

  console.log('\n— reading encrypted fields —');
  { const { ctx, page, errs } = await open({ plan: 'owner' });
    let p = await prop(page);
    ok('a pulled property is opened: its Wi-Fi password and arrival instructions are there', p.wifiPassword === 'wifi-secret'
      && p.arrivalInstructions === 'Take the left lane', p);
    ok('…through stay.open_rows', (await S(page, 'opened')) >= 1);
    ok('…and the ciphertext never reaches the phone\'s data', !JSON.stringify(await page.evaluate(() => state.data)).includes('\\x0102')
      && !JSON.stringify(p).includes('_enc'));
    await page.evaluate(() => window.__server.applies = []);
    await page.evaluate(() => window.StayLogSync.sync()); await page.waitForTimeout(400);
    ok('a second sync sends nothing back (what was opened is what the server holds)', (await S(page, 'applies')).length === 0, await S(page, 'applies'));

    console.log('\n— writing —');
    await page.evaluate(() => mutateData(d => { d.properties[0].wifiPassword = 'new-wifi'; }));
    await page.evaluate(() => window.StayLogSync.sync()); await page.waitForTimeout(500);
    let ap = await S(page, 'applies');
    ok('a changed value goes up through apply_change_open', ap.length === 1 && ap[0][0] === 'apply_change_open' && ap[0][1].p_row.wifi_password === 'new-wifi', ap);
    await page.evaluate(() => window.__server.applies = []);
    await page.evaluate(() => mutateData(d => { d.properties[0].arrivalInstructions = ''; }));
    await page.evaluate(() => window.StayLogSync.sync()); await page.waitForTimeout(500);
    ap = await S(page, 'applies');
    ok('a cleared value goes up as "" (null would read as "not sent")', ap.length === 1 && ap[0][1].p_row.arrival_instructions === '', ap);
    const feeds = await page.evaluate(() => window.StayLogCloud.listFeeds());
    ok('the calendar links screen opens an encrypted link, and holds no ciphertext', feeds.length === 1 && /made-up/.test(feeds[0].url)
      && !('url_enc' in feeds[0]), feeds);
    ok('no page errors', errs.length === 0, errs);
    await ctx.close(); }
  { const { ctx, page } = await open({ plan: 'owner', noApplyOpen: true });
    await page.evaluate(() => mutateData(d => { d.properties[0].wifiPassword = 'other'; }));
    await page.evaluate(() => window.StayLogSync.sync()); await page.waitForTimeout(500);
    const ap = await S(page, 'applies');
    const pa = ap.filter(x => x[1].p_table === 'properties');
    ok('before 16 has run (no apply_change_open): apply_change, as before', pa.length === 1 && pa[0][0] === 'apply_change'
      && pa[0][1].p_row.wifi_password === 'other' && ap.every(x => x[0] === 'apply_change'), ap.map(x => x[0] + ':' + x[1].p_table));
    await ctx.close(); }

  console.log('\n— the one full re-read —');
  { const { ctx, page } = await open({ plan: 'owner', seedState: { cursor: { properties: '2026-11-25T00:00:00Z', bookings: '2026-11-25T00:00:00Z' }, base: {} } });
    const first = (await S(page, 'pulls')).filter(x => x.startsWith('properties'));
    ok('a phone that synced before v78: its first sync reads everything from the start', first[0] === 'properties:all', first);
    ok('…once: the sync after it reads what changed since', first.slice(1).every(x => x.endsWith(':since')), first);
    await page.evaluate(() => window.__server.pulls = []);
    await page.evaluate(() => window.StayLogSync.sync()); await page.waitForTimeout(400);
    const next = (await S(page, 'pulls')).filter(x => x.startsWith('properties'));
    ok('…and only once: the next reads what changed since', next.length >= 1 && next.every(x => x.endsWith(':since')), next);
    await ctx.close(); }

  await br.close(); srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
