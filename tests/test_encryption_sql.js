/* Stage 4b of billing and data protection (v78) on a real Postgres:
   supabase/stay/16-encryption.sql (Vault stood in for by a table here).
     - runs twice; the key made once inside the database; nothing encrypted
       until started; check.sql's row ok
     - start refuses: without the word, while full Aadhaar numbers remain,
       while a phone used in 14 days is on an app older than v77 (named);
       "start anyway" goes ahead; a phone silent longer is not counted
     - started: every stored value moved into its _enc column, the readable
       column empty, versions bumped, min_version 78, audited
     - reading: members open their account's values, a calendar link only its
       owner; a stranger or her staff login with the ciphertext gets nothing;
       the server's key opens feeds
     - writing: a new value through apply_change_open comes back opened and
       is stored encrypted; untouched columns keep theirs; "" clears; an
       Aadhaar number from the server's key is shortened, then encrypted
     - support access never shows the values or their ciphertext
     - stop: everything readable again; start again
     STAYLOG_PG="-h /var/tmp/staylog-pg -p 54329 -U postgres" node tests/test_encryption_sql.js */
const { execFileSync } = require('child_process');
const path = require('path');
const F = n => path.resolve(__dirname, '../supabase/stay/' + n);
const CONN = (process.env.STAYLOG_PG || '').split(/\s+/).filter(Boolean);
if (!CONN.length) { console.log('STAYLOG_PG not set — skipping the SQL checks (see the header).'); process.exit(0); }
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + (x !== undefined ? '  → ' + JSON.stringify(x) : ''))); };
const DB = 'staylog_encryption_test';
const psql = (db, args, input) => { try { return { out: execFileSync('psql', [...CONN, '-d', db, '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', ...args],
  { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }), err: '' }; } catch (e) { return { out: '', err: String(e.stderr || e.message) }; } };
const sql = s => psql(DB, ['-c', 'set client_min_messages=warning;' + s]);
const v = s => { const r = sql(s); return r.err ? 'ERR: ' + r.err.split('\n')[0] : r.out.trim(); };
const as = (uid, q) => { const r = psql(DB, ['-c', `set client_min_messages=warning; begin; set local role authenticated; set local request.jwt.uid='${uid}'; ${q}; commit;`]);
  return r.err ? 'ERR: ' + r.err.split('\n')[0] : r.out.trim(); };
const svc = q => { const r = psql(DB, ['-c', `set client_min_messages=warning; begin; set local role service_role; ${q}; commit;`]); return r.err ? 'ERR: ' + r.err.split('\n')[0] : r.out.trim(); };
const load = f => psql(DB, ['-c', 'set client_min_messages=warning', '-f', F(f)]);
const J = s => { try { return JSON.parse(s); } catch { return s; } };
const RV = '22222222-2222-2222-2222-222222222222', ACC = '11111111-1111-1111-1111-111111111111';
const OWN = 'aaaaaaaa-0000-0000-0000-00000000000a', MGR = 'bbbbbbbb-0000-0000-0000-00000000000b', X = 'ffffffff-0000-0000-0000-00000000000f',
  OWN2 = 'cccccccc-0000-0000-0000-00000000000c', STAFF = 'eeeeeeee-0000-0000-0000-00000000000e';

psql('postgres', ['-c', `drop database if exists ${DB}`]); psql('postgres', ['-c', `create database ${DB}`]);
let r = psql(DB, [], `
  do $$ begin create role anon; exception when duplicate_object then null; end $$;
  do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
  do $$ begin create role service_role; exception when duplicate_object then null; end $$;
  alter role service_role bypassrls;
  create schema auth; create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('request.jwt.uid', true),'')::uuid $f$;
  create function auth.jwt() returns jsonb language sql stable as $f$ select '{}'::jsonb $f$;
  -- Supabase Vault, as far as the script uses it
  create schema vault;
  create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, secret text, description text);
  create view vault.decrypted_secrets as select id, name, secret as decrypted_secret, description from vault.secrets;
  create function vault.create_secret(new_secret text, new_name text, new_description text default '') returns uuid language sql as
    $f$ insert into vault.secrets (name, secret, description) values (new_name, new_secret, new_description) returning id $f$;
  revoke all on schema vault from public;
  create schema extensions;
  grant usage on schema public, auth, extensions to anon, authenticated, service_role;
  create table public.owners (user_id uuid primary key);
  create table public.app_status (id int primary key default 1, min_version int not null default 0, message text, model text, updated_at timestamptz default now());
  insert into public.app_status (id, model, min_version) values (1, 'stay', 77);
  insert into auth.users (id, email) values ('${OWN}','me@example.com'),('${MGR}','m@example.com'),('${X}','x@example.com'),('${OWN2}','o2@example.com'),('${STAFF}','l@staff.invalid');`);
for (const f of ['01-schema.sql', '02-functions.sql', '03-access.sql', '04-phase2.sql', '05-migrate.sql', '07-staff.sql', '08-team.sql',
  '09-calendar.sql', '10-onboarding.sql', '11-legal.sql', '12-plans.sql', '13-billing.sql', '14-paid-on.sql', '15-privacy.sql']) { r = load(f); if (r.err) { ok(f, false, r.err); break; } }
r = sql(`set stay.importing='on';
  insert into stay.platform_admins (user_id) values ('${OWN}');
  insert into stay.accounts (id, name, code, migrated_from) values ('${RV}', 'Raaya Vasyam', 'raaya', '${OWN}');
  insert into stay.accounts (id, name, code) values ('${ACC}', 'Elsewhere', 'else');
  insert into stay.members (account_id, user_id, role, display_name) values ('${RV}','${OWN}','owner','Rakshit'),('${RV}','${MGR}','manager','Priya'),('${ACC}','${OWN2}','owner','Other');
  insert into stay.properties (account_id, id, name, wifi_password, bank_details, arrival_instructions) values
    ('${RV}','p1','Raaya Vasyam','wifi-secret-1','A/c 1234 at a made-up bank','Key under the blue pot'),('${ACC}','q1','Elsewhere','other-wifi',null,null);
  update stay.properties set upi_id = 'fakeuser@fakebank', upi_payee = 'Fake Payee', upi_qr = 'data:image/png;base64,FAKEQR' where id = 'p1';
  insert into stay.member_properties (account_id, user_id, property_id) values ('${RV}','${MGR}','p1');
  insert into stay.bookings (account_id, id, property_id, guest_name, check_in, check_out, id_proof_type, id_proof_number) values
    ('${RV}','b1','p1','Anita','2026-12-01','2026-12-03','Passport','Z1234567');
  -- one full Aadhaar number from before v77 (15's trigger would shorten a new one)
  alter table stay.bookings disable trigger b_mask_ids;
  insert into stay.bookings (account_id, id, property_id, guest_name, check_in, check_out, id_proof_type, id_proof_number) values
    ('${RV}','b2','p1','Ravi','2026-12-05','2026-12-06','Aadhaar','1234 5678 9012');
  alter table stay.bookings enable trigger b_mask_ids;
  insert into stay.ical_feeds (account_id, id, property_id, platform, url) values
    ('${RV}','f0000000-0000-0000-0000-000000000001','p1','Airbnb','https://www.airbnb.com/calendar/ical/1.ics?s=made-up-token');
  insert into stay.staff (account_id, id, name) values ('${RV}','s1','Lakshmi');
  insert into stay.staff_logins (account_id, user_id, staff_id, username) values ('${RV}','${STAFF}','s1','laxmi');
  insert into stay.sync_status (account_id, device_id, user_id, device_name, app_version, last_pull_at) values
    ('${RV}','d1','${OWN}','iPhone','v77', now()), ('${RV}','d2','${MGR}','Android phone','v76', now() - interval '2 days'),
    ('${RV}','d3','${MGR}','old tablet','v60', now() - interval '40 days');`);
ok('set up', !r.err, r.err);

console.log('\n— the script —');
r = load('16-encryption.sql'); ok('16-encryption.sql runs', !r.err, r.err);
const key1 = v(`select secret from vault.secrets where name = 'stay_data_key'`);
r = load('16-encryption.sql'); ok('runs twice', !r.err, r.err);
ok('the key: made once, inside the database (64 hex), not changed by a re-run', /^[0-9a-f]{64}$/.test(key1)
  && v(`select count(*) from vault.secrets where name = 'stay_data_key'`) === '1' && v(`select secret from vault.secrets where name = 'stay_data_key'`) === key1);
ok('nothing encrypted yet: every value still readable', v(`select wifi_password from stay.properties where id = 'p1'`) === 'wifi-secret-1'
  && v(`select count(*) from stay.properties where wifi_password_enc is not null`) === '0');
const row = psql(DB, ['-F', '|', '-f', F('check.sql')]).out.split('\n').find(l => /16-encryption/.test(l)) || '';
ok('check.sql: its row ok', /\|ok$/.test(row), row);
as(OWN, `update stay.properties set bank_details = '' where account_id = '${ACC}' and id = 'q1'`);
ok('before starting, an empty string is stored as nothing', v(`select bank_details is null from stay.properties where id = 'q1'`) === 't');
ok('the app cannot reach the key or the switch', /permission denied/.test(as(OWN, `select stay.data_key()`))
  && /permission denied/.test(as(OWN, `select stay.start_encryption('start')`)) && /permission denied/.test(as(OWN, `select * from stay.encryption_state`)));

console.log('\n— starting —');
const rd = J(v(`select stay.encryption_readiness()`));
ok('readiness names the phone used lately on an old app, not one silent for 40 days', rd.old_phones.length === 1 && rd.old_phones[0].person === 'Priya'
  && rd.old_phones[0].app === 'v76' && rd.full_aadhaar_numbers === 1 && rd.started === false && rd.key === true, rd);
ok('without the word: refused', /Check first/.test(v(`select stay.start_encryption('yes')`)));
ok('with a full Aadhaar number stored: refused, saying how to shorten it', /full Aadhaar numbers are still stored/.test(v(`select stay.start_encryption('start')`)));
v(`select stay.mask_aadhaar('I have a fresh backup')`);
const old = v(`select stay.start_encryption('start')`);
ok('a phone on an old app: refused, naming it', /Priya — Android phone on v76/.test(old) && v(`select count(*) from stay.properties where wifi_password_enc is not null`) === '0', old);
const ver0 = v(`select version from stay.bookings where id = 'b1'`);
const st = J(v(`select stay.start_encryption('start anyway')`));
ok('"start anyway": every stored value encrypted, nothing left readable', st.properties === 2 && st.bookings === 2 && st.calendar_links === 1 && st.left_readable === 0, st);
ok('…the readable columns empty, the _enc ones set', v(`select (wifi_password is null and bank_details is null and arrival_instructions is null
  and wifi_password_enc is not null and arrival_instructions_enc is not null)::text from stay.properties where id = 'p1'`) === 'true'
  && v(`select (url is null and url_enc is not null)::text from stay.ical_feeds`) === 'true');
ok('…the ciphertext holds no trace of the value', !v(`select encode(wifi_password_enc, 'escape') from stay.properties where id = 'p1'`).includes('wifi-secret'));
ok('…versions bumped (every phone pulls the row again)', Number(v(`select version from stay.bookings where id = 'b1'`)) > Number(ver0));
ok('…min_version 78, and the start is in the audit log', v(`select min_version from public.app_status`) === '78'
  && v(`select detail->>'bookings' from stay.audit_log where action = 'encryption_started'`) === '2');

console.log('\n— reading —');
const raw = as(OWN, `select jsonb_agg(to_jsonb(p)) from stay.properties p where account_id = '${RV}'`);
ok('a plain read (as the API does) shows no value', !raw.includes('wifi-secret') && J(raw)[0].wifi_password === null);
const open = J(as(OWN, `select stay.open_rows('properties', (select jsonb_agg(to_jsonb(p)) from stay.properties p where account_id = '${RV}'))`));
ok('the owner opens them, and the _enc keys are taken out', open[0].wifi_password === 'wifi-secret-1' && open[0].arrival_instructions === 'Key under the blue pot'
  && open[0].bank_details === 'A/c 1234 at a made-up bank' && !Object.keys(open[0]).some(k => k.endsWith('_enc')), open[0]);
const mb = J(as(MGR, `select stay.open_rows('bookings', (select jsonb_agg(to_jsonb(b) order by id) from stay.bookings b))`));
ok('a manager opens the bookings they can read', mb.length === 2 && mb[0].id_proof_number === 'Z1234567' && mb[1].id_proof_number === 'XXXX XXXX 9012', mb);
const feedRows = v(`select jsonb_agg(to_jsonb(f)) from stay.ical_feeds f`);
ok('a calendar link: a manager cannot open it even holding the ciphertext', J(as(MGR, `select stay.open_rows('ical_feeds', '${feedRows}'::jsonb)`))[0].url === null);
ok('…the owner can', /made-up-token/.test(J(as(OWN, `select stay.open_rows('ical_feeds', '${feedRows}'::jsonb)`))[0].url));
ok('…and the server\'s key (the calendar import)', /made-up-token/.test(J(svc(`select stay.open_rows('ical_feeds', '${feedRows}'::jsonb)`))[0].url));
const propRows = v(`select jsonb_agg(to_jsonb(p)) from stay.properties p where account_id = '${RV}'`);
ok('a stranger, another account\'s owner and her staff login get nothing from the ciphertext',
  [X, OWN2, STAFF].every(u => { const o = J(as(u, `select stay.open_rows('properties', '${propRows}'::jsonb)`)); return Array.isArray(o) && o[0].wifi_password === null; }));

console.log('\n— writing —');
const pv = v(`select version from stay.properties where id = 'p1'`);
const res = J(as(OWN, `select stay.apply_change_open('properties', '{"account_id":"${RV}","id":"p1","wifi_password":"new-wifi-2"}', ${pv})`));
ok('a new value through apply_change_open: the answer is opened', res.status === 'ok' && res.row.wifi_password === 'new-wifi-2'
  && res.row.bank_details === 'A/c 1234 at a made-up bank' && !Object.keys(res.row).some(k => k.endsWith('_enc')), res);
ok('…and it is stored encrypted', v(`select wifi_password is null and stay.unseal_text(wifi_password_enc) = 'new-wifi-2' from stay.properties where id = 'p1'`) === 't');
as(OWN, `update stay.properties set name = 'Raaya Vasyam Homestay' where account_id = '${RV}' and id = 'p1'`);
ok('an edit to another field keeps the encrypted ones', v(`select stay.unseal_text(arrival_instructions_enc) from stay.properties where id = 'p1'`) === 'Key under the blue pot');
const pv2 = v(`select version from stay.properties where id = 'p1'`);
const clr = J(as(OWN, `select stay.apply_change_open('properties', '{"account_id":"${RV}","id":"p1","arrival_instructions":""}', ${pv2})`));
ok('"" clears it', clr.row.arrival_instructions === null && v(`select arrival_instructions_enc is null and arrival_instructions is null from stay.properties where id = 'p1'`) === 't');
svc(`insert into stay.bookings (account_id, id, property_id, guest_name, check_in, check_out, id_proof_type, id_proof_number)
  values ('${RV}','b3','p1','Mina','2026-12-10','2026-12-11','Aadhaar','8765 4321 0987')`);
ok('an Aadhaar number from the server\'s key: shortened, then encrypted', v(`select id_proof_number is null and stay.unseal_text(id_proof_number_enc) = 'XXXX XXXX 0987' from stay.bookings where id = 'b3'`) === 't');
const conf = J(as(OWN, `select stay.apply_change_open('properties', '{"account_id":"${RV}","id":"p1","wifi_password":"stale"}', 1)`));
ok('a conflict answers with the server row opened', conf.status === 'conflict' && conf.server.wifi_password === 'new-wifi-2', conf);

ok('a calendar link must still be https (checked before it is encrypted)', /should start with https/.test(as(OWN, `update stay.ical_feeds set url = 'http://x.example' where account_id = '${RV}'`)));

console.log('\n— the UPI details (17-upi.sql, run after encryption started) —');
ok('since v80 the UPI details are on 16\'s list: encrypted when it started, with the rest', v(`select (upi_id is null and upi_id_enc is not null)::text from stay.properties where id = 'p1'`) === 'true');
r = load('17-upi.sql'); ok('17-upi.sql runs', !r.err, r.err);
r = load('17-upi.sql'); ok('runs twice', !r.err, r.err);
ok('…and, encryption being on, encrypts the stored UPI ID, payee and QR', v(`select (upi_id is null and upi_payee is null and upi_qr is null
  and stay.unseal_text(upi_id_enc) = 'fakeuser@fakebank' and stay.unseal_text(upi_qr_enc) = 'data:image/png;base64,FAKEQR')::text from stay.properties where id = 'p1'`) === 'true');
const row17 = psql(DB, ['-F', '|', '-f', F('check.sql')]).out.split('\n').find(l => /17-upi/.test(l)) || '';
ok('check.sql: its row ok', /\|ok$/.test(row17), row17);
const op = J(as(OWN, `select stay.open_rows('properties', (select jsonb_agg(to_jsonb(p)) from stay.properties p where id = 'p1'))`))[0];
ok('the owner opens them; the _enc keys are taken out', op.upi_id === 'fakeuser@fakebank' && op.upi_payee === 'Fake Payee' && !('upi_qr_enc' in op), op);
const pv3 = v(`select version from stay.properties where id = 'p1'`);
as(OWN, `select stay.apply_change_open('properties', '{"account_id":"${RV}","id":"p1","upi_id":"other@fakebank"}', ${pv3})`);
ok('a new UPI ID is stored encrypted', v(`select upi_id is null and stay.unseal_text(upi_id_enc) = 'other@fakebank' from stay.properties where id = 'p1'`) === 't');
ok('nothing readable is left anywhere', v(`select stay.left_readable()`) === '0');

console.log('\n— support access —');
as(OWN, `select stay.grant_support('${RV}', 2)`);
const sp = as(OWN, `select stay.support_read('${RV}', 'properties', 10)`) + as(OWN, `select stay.support_read('${RV}', 'bookings', 10)`);
ok('support reads neither the values nor their ciphertext', !/_enc|new-wifi|made-up bank|Z1234567|fakebank|FAKEQR/.test(sp) && /Raaya Vasyam/.test(sp), sp.slice(0, 200));

console.log('\n— the way back —');
ok('stop needs its words', /decrypt everything/.test(v(`select stay.stop_encryption('yes')`)));
const sp2 = J(v(`select stay.stop_encryption('decrypt everything')`));
ok('stopped: every value readable again, no ciphertext left', sp2.decrypted_rows >= 4 && v(`select wifi_password from stay.properties where id = 'p1'`) === 'new-wifi-2'
  && v(`select url from stay.ical_feeds`).includes('made-up-token') && v(`select id_proof_number from stay.bookings where id = 'b1'`) === 'Z1234567'
  && v(`select count(*) from stay.bookings where id_proof_number_enc is not null`) === '0'
  && v(`select upi_id || '|' || upi_qr from stay.properties where id = 'p1'`) === 'other@fakebank|data:image/png;base64,FAKEQR');
as(OWN, `update stay.properties set wifi_password = 'plain-again' where account_id = '${RV}' and id = 'p1'`);
ok('…and new writes stay readable', v(`select wifi_password from stay.properties where id = 'p1'`) === 'plain-again');
const again = J(v(`select stay.start_encryption('start anyway')`));
ok('start again: encrypted again', again.left_readable === 0 && v(`select stay.unseal_text(wifi_password_enc) from stay.properties where id = 'p1'`) === 'plain-again');

if (!process.env.KEEP_DB) psql('postgres', ['-c', `drop database if exists ${DB}`]);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
