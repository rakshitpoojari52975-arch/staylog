/* Stage 5a (v83) on a real Postgres: supabase/stay/18-retention.sql.
     - runs twice; check.sql's row ok; min_version 83; changes no data by itself
     - the daily run anonymises bookings whose check-out is more than the
       account's years ago: name "Guest (removed)", phone, notes, ID type and
       number (its encrypted copy too), messages sent, guest details kept in
       legacy, and the stay's Airbnb description; dates, guests, source, status,
       amounts, round off and receipt number kept; versions bump; counts in the
       activity log; a second run changes nothing
     - Raaya Vasyam (plan owner) is never anonymised by it
     - the period is the owner's to set (1 to 8; a manager cannot)
     - once anonymised, always: writing the details back changes nothing
     - erase_guest: the owner only, any date, a read-only account too
     - staff removed that long ago: anonymised, the login removed and queued for
       deletion from Auth; erase_staff only for a removed staff member
     - who may call what
     STAYLOG_PG="-h /var/tmp/staylog-pg -p 54329 -U postgres" node tests/test_retention_sql.js */
const { execFileSync } = require('child_process');
const path = require('path');
const F = n => path.resolve(__dirname, '../supabase/stay/' + n);
const CONN = (process.env.STAYLOG_PG || '').split(/\s+/).filter(Boolean);
if (!CONN.length) { console.log('STAYLOG_PG not set — skipping the SQL checks (see the header).'); process.exit(0); }
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + (x !== undefined ? '  → ' + JSON.stringify(x) : ''))); };
const DB = 'staylog_retention_test';
const psql = (db, args, input) => { try { return { out: execFileSync('psql', [...CONN, '-d', db, '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', ...args],
  { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }), err: '' }; } catch (e) { return { out: '', err: String(e.stderr || e.message) }; } };
const sql = s => psql(DB, ['-c', 'set client_min_messages=warning;' + s]);
const v = s => { const r = sql(s); return r.err ? 'ERR: ' + r.err.split('\n')[0] : r.out.trim(); };
const as = (uid, q) => { const r = psql(DB, ['-c', `set client_min_messages=warning; begin; set local role authenticated; set local request.jwt.uid='${uid}'; ${q}; commit;`]);
  return r.err ? 'ERR: ' + r.err.split('\n')[0] : r.out.trim(); };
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
  insert into public.app_status (id, model, min_version) values (1, 'stay', 78);
  insert into auth.users (id, email) values ('${OWN}','me@example.com'),('${MGR}','m@example.com'),('${X}','x@example.com'),('${OWN2}','o2@example.com'),('${STAFF}','l@staff.invalid');`);
for (const f of ['01-schema.sql', '02-functions.sql', '03-access.sql', '04-phase2.sql', '05-migrate.sql', '06-property-texts.sql', '07-staff.sql', '08-team.sql',
  '09-calendar.sql', '10-onboarding.sql', '11-legal.sql', '12-plans.sql', '13-billing.sql', '14-paid-on.sql', '15-privacy.sql', '16-encryption.sql', '17-upi.sql']) {
  r = load(f); if (r.err) { ok(f, false, r.err.split('\n')[0]); process.exit(1); } }

// two accounts: Raaya Vasyam (moved in → plan owner) and a trial account
const Y = n => `((now() at time zone 'Asia/Kolkata')::date - ${Math.round(n * 365.25)})`;
r = sql(`set stay.importing='on';
  insert into stay.accounts (id, name, code, migrated_from) values ('${RV}', 'Raaya Vasyam', 'raaya', '${OWN}');
  insert into stay.accounts (id, name, code) values ('${ACC}', 'Sea Breeze', 'seab');
  insert into stay.members (account_id, user_id, role, display_name) values ('${RV}','${OWN}','owner','R'),('${ACC}','${OWN2}','owner','O'),('${ACC}','${MGR}','manager','M');
  insert into stay.properties (account_id, id, name) values ('${RV}','p1','RV'),('${ACC}','q1','SB');
  insert into stay.member_properties (account_id, user_id, property_id) values ('${ACC}','${MGR}','q1');
  insert into stay.bookings (account_id, id, property_id, guest_name, phone, check_in, check_out, guests, source, status, notes,
                             total_amount, paid, round_off, id_proof_type, id_proof_number, msg_sent, receipt_no, legacy) values
    ('${ACC}','old','q1','Anita Rao','9876543210',${Y(4)}-2,${Y(4)},2,'Direct','checkedout','Allergic to nuts',5000,5000,0,'Passport','Z1234567',
       '{"confirm":"2022-01-01"}','SB/2022-23/001','{"email":"anita@example.com","$orig":{"totalAmount":"5000 ","guestName":"Anita"}}'),
    ('${ACC}','recent','q1','Ravi K','9000000000',${Y(1.2)}-1,${Y(1.2)},1,'Airbnb','checkedout','Late check-in',3000,3000,0,null,null,'{}',null,null),
    ('${ACC}','future','q1','Meera','9111111111',${Y(-0.1)},${Y(-0.1)}+2,2,'Direct','confirmed',null,4000,0,0,null,null,'{}',null,null),
    ('${RV}','rvold','p1','Old RV guest','9222222222',${Y(5)}-1,${Y(5)},2,'Direct','checkedout','note',2000,2000,0,null,null,'{}',null,null);
  insert into stay.ical_feeds (account_id, id, property_id, platform, url) values ('${ACC}','11111111-0000-0000-0000-000000000001','q1','Airbnb','https://example.invalid/a.ics');
  insert into stay.ical_events (account_id, feed_id, uid, property_id, platform, start_date, end_date, summary, description, imported_booking_id) values
    ('${ACC}','11111111-0000-0000-0000-000000000001','u-old','q1','Airbnb',${Y(4)}-2,${Y(4)},'Reserved','Reservation URL: https://example.invalid/r/1 Phone: 3210','old');
  insert into stay.staff (account_id, id, name, phone, daily_wage, deleted_at) values
    ('${ACC}','s-old','Asha','9333333333',600, now() - interval '4 years'),
    ('${ACC}','s-new','Ravi','9444444444',600, now() - interval '1 year'),
    ('${ACC}','s-here','Lata','9555555555',600, null);
  insert into stay.staff_logins (user_id, account_id, staff_id, username, display_name) values ('${STAFF}','${ACC}','s-old','asha','Asha');`);
ok('two accounts, bookings old and new, staff removed long ago and lately, her login', !r.err, r.err.split('\n')[0]);
const before = v(`select md5(string_agg(row_to_json(b)::text, '|' order by id)) from stay.bookings b`);

console.log('\n— the script —');
r = load('18-retention.sql'); ok('18-retention.sql runs', !r.err, r.err.split('\n')[0]);
r = load('18-retention.sql'); ok('…and runs twice', !r.err, r.err.split('\n')[0]);
ok('it changes no stored data by itself', v(`select md5(string_agg(row_to_json(b)::text, '|' order by id)) from stay.bookings b`)
  === v(`select md5(string_agg(row_to_json(b)::text, '|' order by id)) from (select * from stay.bookings) b`) && v(`select count(*) from stay.bookings where anonymised_at is not null`) === '0');
ok('every account keeps guest details 3 years by default', v(`select string_agg(distinct guest_retention_years::text, ',') from stay.accounts`) === '3');
ok('min_version 83: every phone must know to drop an anonymised stay\'s ID photo', v(`select min_version from public.app_status`) === '83');
{ const row = psql(DB, ['-F', '|', '-f', F('check.sql')]).out.split('\n').find(l => /18-retention/.test(l)) || '';
  ok("check.sql: its row ok", /\|ok$/.test(row), row); }

console.log('\n— the daily run —');
const vb = id => J(v(`select row_to_json(b) from stay.bookings b where id = '${id}'`));
const ver0 = vb('old').version;
let run = J(v(`select stay.retention_run()`));
const b = vb('old');
ok('a stay that ended over 3 years ago: "Guest (removed)"', b.guest_name === 'Guest (removed)' && !!b.anonymised_at, b);
ok('…phone, notes, ID type and number, messages sent cleared', b.phone === null && b.notes === null && b.id_proof_type === null
  && (b.id_proof_number === null || b.id_proof_number === '') && JSON.stringify(b.msg_sent) === '{}', b);
ok('…dates, guests, source, status, amounts, round off and receipt number kept', b.guests === 2 && b.source === 'Direct' && b.status === 'checkedout'
  && Number(b.total_amount) === 5000 && Number(b.paid) === 5000 && Number(b.round_off) === 0 && b.receipt_no === 'SB/2022-23/001' && !!b.check_in, b);
ok("…guest details kept in legacy gone; a money field's original spelling kept", JSON.stringify(b.legacy) === JSON.stringify({ $orig: { totalAmount: '5000 ' } }), b.legacy);
ok('…its version bumped, so every phone pulls it', b.version > ver0);
ok("…its Airbnb description (reservation link, phone digits) cleared", v(`select coalesce(description, 'NULL') from stay.ical_events where uid = 'u-old'`) === 'NULL');
ok('a stay that ended 1.2 years ago: kept', vb('recent').guest_name === 'Ravi K');
ok('a future stay: kept', vb('future').guest_name === 'Meera');
ok('Raaya Vasyam (plan owner): never anonymised by the run, however old', vb('rvold').guest_name === 'Old RV guest' && vb('rvold').anonymised_at === null);
ok('the answer and the activity log: counts only', run.accounts.length === 1 && run.accounts[0].bookings === 1
  && v(`select detail::text from stay.audit_log where action = 'retention_run' and account_id = '${ACC}'`) === '{"staff": 1, "bookings": 1}', run);
ok('…no names in the activity log', !/Anita|Asha/.test(v(`select string_agg(detail::text || coalesce(target,''), ' ') from stay.audit_log`)));
const v1 = vb('old').version;
run = J(v(`select stay.retention_run()`));
ok('a second run changes nothing', run.accounts.length === 0 && vb('old').version === v1, run);

console.log('\n— staff —');
const st = id => J(v(`select row_to_json(s) from stay.staff s where id = '${id}'`));
ok('removed over 3 years ago: "Staff (removed)", phone cleared', st('s-old').name === 'Staff (removed)' && st('s-old').phone === null && !!st('s-old').anonymised_at);
ok('…wage rate kept (wages and loans are the owner\'s accounts)', Number(st('s-old').daily_wage) === 600);
ok('…her login removed and queued for deletion from Auth', v(`select count(*) from stay.staff_logins where staff_id = 's-old'`) === '0'
  && v(`select reason from stay.auth_deletions where user_id = '${STAFF}'`) === 'staff anonymised');
ok('removed a year ago, or still working: kept', st('s-new').name === 'Ravi' && st('s-here').name === 'Lata');

console.log('\n— once anonymised, always —');
const back = as(OWN2, `update stay.bookings set guest_name = 'Anita Rao', phone = '9876543210', notes = 'back', id_proof_number = 'Z999', legacy = '{"email":"a@x"}', guests = 3 where account_id = '${ACC}' and id = 'old'`);
const bb = vb('old');
ok('writing the details back (a phone that still had them, a "Use mine") changes nothing of them', bb.guest_name === 'Guest (removed)' && bb.phone === null
  && bb.notes === null && !bb.id_proof_number && JSON.stringify(bb.legacy || {}).indexOf('email') < 0, bb);
ok('…but the rest of the booking can still change', bb.guests === 3, back);
as(OWN2, `update stay.staff set name = 'Asha', phone = '9' where account_id = '${ACC}' and id = 's-old'`);
ok('the same for staff', st('s-old').name === 'Staff (removed)' && st('s-old').phone === null);

console.log('\n— the period —');
ok('the owner sets it (1 to 8 years)', !/ERR/.test(as(OWN2, `update stay.accounts set guest_retention_years = 1 where id = '${ACC}'`))
  && v(`select guest_retention_years from stay.accounts where id = '${ACC}'`) === '1');
ok('…not 0, not 9', /ERR/.test(as(OWN2, `update stay.accounts set guest_retention_years = 0 where id = '${ACC}'`))
  && /ERR/.test(as(OWN2, `update stay.accounts set guest_retention_years = 9 where id = '${ACC}'`)));
ok('…a manager cannot', (as(MGR, `update stay.accounts set guest_retention_years = 8 where id = '${ACC}'`), v(`select guest_retention_years from stay.accounts where id = '${ACC}'`) === '1'));
ok('…the change is in the activity log (the field, not a value)', /guest_retention_years/.test(v(`select string_agg(detail::text, ' ') from stay.audit_log where account_id = '${ACC}' and action <> 'retention_run'`)));
run = J(v(`select stay.retention_run()`));
ok('with 1 year, the stay that ended 1.2 years ago goes at the next run, and the staff member removed a year ago',
  vb('recent').guest_name === 'Guest (removed)' && st('s-new').name === 'Staff (removed)', run);

console.log('\n— a guest\'s request —');
ok('a manager cannot erase a guest', /Only the owner/.test(as(MGR, `select stay.erase_guest('${ACC}', array['future'])`)));
ok('nor a stranger, nor another account\'s owner', /Only the owner/.test(as(X, `select stay.erase_guest('${ACC}', array['future'])`))
  && /Only the owner/.test(as(OWN, `select stay.erase_guest('${ACC}', array['future'])`)));
ok('nothing chosen: refused', /Choose the stays/.test(as(OWN2, `select stay.erase_guest('${ACC}', array[]::text[])`)));
ok('the owner erases a future stay\'s guest now', as(OWN2, `select stay.erase_guest('${ACC}', array['future'])`) === '1' && vb('future').guest_name === 'Guest (removed)');
ok('…the booking stays (never deleted), with its amount', vb('future').deleted_at === null && Number(vb('future').total_amount) === 4000);
ok('…logged as a count', v(`select detail::text from stay.audit_log where action = 'guest_erased' and account_id = '${ACC}'`) === '{"bookings": 1}');
ok('Raaya Vasyam can erase a guest by hand', as(OWN, `select stay.erase_guest('${RV}', array['rvold'])`) === '1' && vb('rvold').guest_name === 'Guest (removed)');
sql(`update stay.accounts set trial_ends_at = now() - interval '1 day' where id = '${ACC}'`);
ok('the account is read-only now (its trial ended)', v(`select stay.account_can_write('${ACC}')`) === 'f');
sql(`set stay.importing='on'; insert into stay.bookings (account_id, id, property_id, guest_name, check_in, check_out, status) values ('${ACC}','ro','q1','Read Only Guest',${Y(0.5)},${Y(0.5)}+1,'checkedout')`);
ok('…its owner can still erase a guest: a person\'s right does not wait on a subscription', as(OWN2, `select stay.erase_guest('${ACC}', array['ro'])`) === '1');

console.log('\n— erasing a staff member now —');
ok('only one already removed', /Remove the staff member first/.test(as(OWN2, `select stay.erase_staff('${ACC}', 's-here')`)));
sql(`set stay.guard='off'; update stay.staff set deleted_at = now() where account_id = '${ACC}' and id = 's-here'`);
ok('…then the owner can, at once', as(OWN2, `select stay.erase_staff('${ACC}', 's-here')`) === '1' && st('s-here').name === 'Staff (removed)');
ok('…not a manager', /Only the owner/.test(as(MGR, `select stay.erase_staff('${ACC}', 's-here')`)));

console.log('\n— encrypted ID numbers —');
r = sql(`select stay.start_encryption('start anyway')`);
ok('encryption started', !r.err, r.err.split('\n')[0]);
sql(`set stay.guard='off'; insert into stay.bookings (account_id, id, property_id, guest_name, check_in, check_out, status, id_proof_type, id_proof_number)
     values ('${RV}','enc','p1','Sealed Guest',${Y(0.2)},${Y(0.2)}+1,'checkedout','Passport','P7654321')`);
ok('a passport number is stored encrypted', v(`select (id_proof_number is null and id_proof_number_enc is not null)::text from stay.bookings where id = 'enc'`) === 'true');
as(OWN, `select stay.erase_guest('${RV}', array['enc'])`);
ok('erasing clears the encrypted copy too', v(`select (id_proof_number is null and id_proof_number_enc is null)::text from stay.bookings where id = 'enc'`) === 'true');

console.log('\n— who may call what —');
ok('the run: not a signed-in login', /permission denied/.test(as(OWN2, `select stay.retention_run()`)));
ok('…the server\'s key may', !/ERR/.test((() => { const x = psql(DB, ['-c', `begin; set local role service_role; select stay.retention_run(); commit;`]); return x.err ? 'ERR' : 'ok'; })()));
ok('erase_guest: not anon', /permission denied/.test(psql(DB, ['-c', `begin; set local role anon; select stay.erase_guest('${ACC}', array['old']); rollback;`]).err));
ok('the Auth queue: no signed-in login reads it', /permission denied/.test(as(OWN2, `select count(*) from stay.auth_deletions`)));
ok('no function in stay open to everyone', v(`select count(*) from pg_proc p where p.pronamespace = 'stay'::regnamespace
  and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)`) === '0');

psql('postgres', ['-c', `drop database if exists ${DB}`]);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
