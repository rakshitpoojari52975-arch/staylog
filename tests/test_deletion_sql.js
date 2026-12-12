/* Stage 5b (v84) on a real Postgres: supabase/stay/19-deletion.sql.
     - runs twice; check.sql's row ok; deletes nothing by itself
     - Raaya Vasyam (plan owner): never due, cannot be asked for, confirmed or deleted
     - expired 180 days → due (listed 7 days ahead); the owner's request → due
       30 days later (code typed; a manager cannot; cancel any time)
     - the admin's hold list: due within 7 days; Hold undoes a confirmation;
       Delete needs the code and a due account; both in the admin audit
     - the sweep deletes only confirmed accounts: every business row, members,
       logins queued for Auth (not a member who works for another account);
       invoices kept; the account row a tombstone with its code reserved
     STAYLOG_PG="-h /var/tmp/staylog-pg -p 54329 -U postgres" node tests/test_deletion_sql.js */
const { execFileSync } = require('child_process');
const path = require('path');
const F = n => path.resolve(__dirname, '../supabase/stay/' + n);
const CONN = (process.env.STAYLOG_PG || '').split(/\s+/).filter(Boolean);
if (!CONN.length) { console.log('STAYLOG_PG not set — skipping the SQL checks (see the header).'); process.exit(0); }
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + (x !== undefined ? '  → ' + JSON.stringify(x) : ''))); };
const DB = 'staylog_deletion_test';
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
  '09-calendar.sql', '10-onboarding.sql', '11-legal.sql', '12-plans.sql', '13-billing.sql', '14-paid-on.sql', '15-privacy.sql', '16-encryption.sql', '17-upi.sql', '18-retention.sql']) {
  r = load(f); if (r.err) { ok(f, false, r.err.split('\n')[0]); process.exit(1); } }


const OWN3 = 'dddddddd-0000-0000-0000-00000000000d', ADMIN = OWN;   // Rakshit is the platform admin (and Raaya Vasyam's owner)
const ACC2 = '33333333-3333-3333-3333-333333333333';
r = sql(`set stay.importing='on';
  insert into auth.users (id, email) values ('${OWN3}','o3@example.com');
  insert into stay.platform_admins (user_id) values ('${ADMIN}');
  insert into stay.accounts (id, name, code, migrated_from) values ('${RV}', 'Raaya Vasyam', 'raaya', '${OWN}');
  insert into stay.accounts (id, name, code) values ('${ACC}', 'Sea Breeze', 'seab'), ('${ACC2}', 'Hill View', 'hill');
  insert into stay.members (account_id, user_id, role, display_name) values
    ('${RV}','${OWN}','owner','R'), ('${ACC}','${OWN2}','owner','O'), ('${ACC}','${MGR}','manager','M'),
    ('${ACC2}','${OWN3}','owner','H'), ('${ACC2}','${MGR}','manager','M');          -- the manager also works for Hill View
  insert into stay.properties (account_id, id, name) values ('${RV}','p1','RV'),('${ACC}','q1','SB'),('${ACC2}','h1','HV');
  insert into stay.member_properties (account_id, user_id, property_id) values ('${ACC}','${MGR}','q1'),('${ACC2}','${MGR}','h1');
  insert into stay.staff (account_id, id, name, daily_wage) values ('${ACC}','s1','Asha',600);
  insert into stay.staff_logins (user_id, account_id, staff_id, username, display_name) values ('${STAFF}','${ACC}','s1','asha','Asha');
  insert into stay.bookings (account_id, id, property_id, guest_name, check_in, check_out, status, total_amount) values
    ('${ACC}','b1','q1','Anita','2026-10-01','2026-10-03','checkedout',5000), ('${ACC2}','hb','h1','Hari','2026-10-01','2026-10-02','checkedout',3000);
  insert into stay.expenses (account_id, id, date, category, amount, paid) values ('${ACC}','e1','2026-10-01','utilities',900,true);
  insert into stay.invoices (account_id, number, description, amount_paise, taxable_paise, seller, buyer)
    values ('${ACC}','SL/2026-27/0001','StayLog Starter — monthly',49900,49900,'{"name":"S"}','{"name":"Sea Breeze"}');`);
ok('three accounts (Raaya Vasyam, Sea Breeze, Hill View), a manager in two, staff with a login, an invoice', !r.err, r.err.split('\n')[0]);
const count = (t, a) => v(`select count(*) from stay.${t} where account_id = '${a}'`);

console.log('\n— the script —');
r = load('19-deletion.sql'); ok('19-deletion.sql runs', !r.err, r.err.split('\n')[0]);
r = load('19-deletion.sql'); ok('…and runs twice', !r.err, r.err.split('\n')[0]);
ok('nothing is due, nothing deleted by it', v(`select count(*) from stay.accounts where deleted_at is not null or deletion_requested_at is not null`) === '0'
  && count('bookings', ACC) === '1');
{ const row = psql(DB, ['-F', '|', '-f', F('check.sql')]).out.split('\n').find(l => /19-deletion/.test(l)) || '';
  ok("check.sql: its row ok", /\|ok$/.test(row), row); }

console.log('\n— Raaya Vasyam —');
ok('never due', v(`select coalesce(stay.deletion_due('${RV}')::text, 'none')`) === 'none');
ok('its owner cannot ask for it', /cannot be deleted/.test(as(OWN, `select stay.request_deletion('${RV}', 'raaya')`)));
sql(`set stay.guard='off'; update stay.accounts set deletion_requested_at = now() - interval '40 days', inactive_since = now() - interval '400 days' where id = '${RV}'`);
ok('…even with a request and a long expiry forced in, it is never due nor listed', v(`select coalesce(stay.deletion_due('${RV}')::text, 'none')`) === 'none'
  && !as(ADMIN, `select stay.deletion_queue()`).includes(RV));
ok('the admin cannot confirm it', /cannot be deleted|not due/.test(as(ADMIN, `select stay.confirm_deletion('${RV}', 'raaya')`)));
ok('and the deletion itself refuses it', /never be deleted/.test(v(`select stay.delete_account_data('${RV}')`)));
sql(`set stay.guard='off'; update stay.accounts set deletion_requested_at = null, inactive_since = null where id = '${RV}'`);

console.log('\n— 180 days after it expired —');
sql(`update stay.accounts set trial_ends_at = now() - interval '200 days', status = 'expired', inactive_since = now() - interval '175 days' where id = '${ACC}'`);
let st = J(as(OWN2, `select stay.deletion_state('${ACC}')`));
ok('expired 175 days ago: due in 5 days, because it expired', st.reason === 'inactive' && st.days_left === 5, st);
ok('…listed for the admin (due within 7 days), with no guest data', (() => { const q = J(as(ADMIN, `select stay.deletion_queue()`));
  return q.length === 1 && q[0].id === ACC && q[0].reason === 'inactive' && !JSON.stringify(q).includes('Anita'); })());
sql(`update stay.accounts set inactive_since = now() - interval '100 days' where id = '${ACC}'`);
ok('expired 100 days ago: due in 80, not listed yet', J(as(OWN2, `select stay.deletion_state('${ACC}')`)).days_left === 80
  && J(as(ADMIN, `select stay.deletion_queue()`)).length === 0);
ok('the queue: the platform admin only', /Platform admins only/.test(as(OWN2, `select stay.deletion_queue()`)));
ok('a stranger reads no deletion state', as(X, `select coalesce(stay.deletion_state('${ACC}')::text, 'null')`) === 'null');

console.log('\n— the owner asks —');
ok('a manager cannot ask', /Only the owner/.test(as(MGR, `select stay.request_deletion('${ACC}', 'seab')`)));
ok('the wrong code: refused', /Type the account code/.test(as(OWN2, `select stay.request_deletion('${ACC}', 'nope')`)));
st = J(as(OWN2, `select stay.request_deletion('${ACC}', ' SEAB ')`));
ok('the code (any case, spaces trimmed): due in 30 days, because it was asked', st.reason === 'requested' && st.days_left === 30 && !!st.requested_at, st);
ok('…in the activity log', v(`select count(*) from stay.audit_log where account_id = '${ACC}' and action = 'deletion_requested'`) === '1');
st = J(as(OWN2, `select stay.cancel_deletion('${ACC}')`));
ok('cancelled: back to the expiry clock (80 days)', st.reason === 'inactive' && st.days_left === 80 && st.requested_at === null, st);

console.log('\n— the hold list —');
sql(`set stay.guard='off'; update stay.accounts set deletion_requested_at = now() - interval '27 days' where id = '${ACC}'`);
ok('asked 27 days ago: listed, due in 3 days', (() => { const q = J(as(ADMIN, `select stay.deletion_queue()`)); return q.length === 1 && q[0].reason === 'requested'; })());
ok('not due yet (Hill View): cannot be confirmed', /not due/.test(as(ADMIN, `select stay.confirm_deletion('${ACC2}', 'hill')`)));
ok('the wrong code: refused', /Type the account code/.test(as(ADMIN, `select stay.confirm_deletion('${ACC}', 'seabx')`)));
ok('not an admin: refused', /Platform admins only/.test(as(OWN2, `select stay.confirm_deletion('${ACC}', 'seab')`)));
as(ADMIN, `select stay.confirm_deletion('${ACC}', 'seab')`);
ok('the admin confirms it: in the admin audit', !!v(`select deletion_confirmed_at from stay.accounts where id = '${ACC}'`)
  && v(`select count(*) from stay.admin_audit where account_id = '${ACC}' and action = 'deletion_confirmed'`) === '1');
as(ADMIN, `select stay.hold_deletion('${ACC}', 30)`);
ok('Hold 30 days: the confirmation is undone, held until then', v(`select (deletion_confirmed_at is null and deletion_held_until > now() + interval '29 days')::text from stay.accounts where id = '${ACC}'`) === 'true'
  && v(`select count(*) from stay.admin_audit where account_id = '${ACC}' and action = 'deletion_held'`) === '1');
const svc = q => { const x = psql(DB, ['-c', `set client_min_messages=warning; begin; set local role service_role; ${q}; commit;`]); return x.err ? 'ERR: ' + x.err.split('\n')[0] : x.out.trim(); };
ok('the sweep deletes nothing that is not confirmed', J(svc(`select stay.delete_confirmed()`)).deleted.length === 0 && count('bookings', ACC) === '1');

console.log('\n— the deletion —');
as(ADMIN, `select stay.confirm_deletion('${ACC}', 'seab')`);
const res = J(svc(`select stay.delete_confirmed()`));
ok('the sweep carries out a confirmed deletion', res.deleted.length === 1 && res.deleted[0].account === ACC, res);
ok('every business row gone: bookings, expenses, staff, properties, members, logins', ['bookings', 'expenses', 'staff', 'properties', 'members', 'member_properties', 'staff_logins']
  .every(t => count(t, ACC) === '0'), ['bookings', 'expenses', 'staff', 'properties', 'members'].map(t => t + ' ' + count(t, ACC)));
ok('the invoice is kept (tax records)', count('invoices', ACC) === '1');
ok('the account row stays as a tombstone: name cleared, code reserved', v(`select name || '|' || code || '|' || (deleted_at is not null) from stay.accounts where id = '${ACC}'`) === 'Deleted account|seab|true');
ok('her login and the owner\'s are queued for deletion from Auth', v(`select string_agg(user_id::text, ',' order by user_id) from stay.auth_deletions where account_id = '${ACC}'`)
  === [OWN2, STAFF].sort().join(','));
ok('…not the manager, who still works for Hill View', v(`select count(*) from stay.auth_deletions where user_id = '${MGR}'`) === '0'
  && count('members', ACC2) === '2' && count('bookings', ACC2) === '1');
ok('the activity log says it, as counts', /"bookings": 1/.test(v(`select detail::text from stay.audit_log where account_id = '${ACC}' and action = 'account_deleted'`)));
ok('never due again; a second sweep changes nothing', v(`select coalesce(stay.deletion_due('${ACC}')::text, 'none')`) === 'none'
  && J(svc(`select stay.delete_confirmed()`)).deleted.length === 0);
ok('Raaya Vasyam untouched throughout', count('bookings', RV) === '0' && count('members', RV) === '1' && v(`select name from stay.accounts where id = '${RV}'`) === 'Raaya Vasyam');

console.log('\n— who may call what —');
ok('delete_confirmed: not a signed-in login', /permission denied/.test(as(ADMIN, `select stay.delete_confirmed()`)));
ok('delete_account_data: not a signed-in login', /permission denied/.test(as(ADMIN, `select stay.delete_account_data('${ACC2}')`)));
ok('no function in stay open to everyone', v(`select count(*) from pg_proc p where p.pronamespace = 'stay'::regnamespace
  and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)`) === '0');

psql('postgres', ['-c', `drop database if exists ${DB}`]);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
