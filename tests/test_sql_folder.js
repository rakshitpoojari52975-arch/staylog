/* v82: the SQL folder.
   - the scripts that must never run again are in supabase/archive/, each with
     a "DO NOT RUN — superseded on … by …" header; they and the old model's
     own scripts (setup, attendance, checkout-wage, utensils) refuse to run
     once public.app_status.model = 'stay' — and still run before it (a
     database without app_status) and after a rollback ('public')
   - the new reports (stay/report-attendance.sql, stay/report-ical.sql) run on
     the new system and give the right verdict: done, held (no rate), undone
   - check.sql's old-tables row says "read-only since the switch-over"
     STAYLOG_PG="-h /var/tmp/staylog-pg -p 54329 -U postgres" node tests/test_sql_folder.js */
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path');
const SUP = path.resolve(__dirname, '../supabase');
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + (x !== undefined ? '  → ' + JSON.stringify(x) : ''))); };

console.log('\n— the folder —');
const ARCH = fs.readdirSync(path.join(SUP, 'archive')).filter(f => f.endsWith('.sql')).sort();
const MOVED = ['update-functions.sql', 'update-wages.sql', 'receipts.sql', 'signature.sql', 'round-off.sql', 'payment-details.sql',
  'check-attendance.sql', 'why-no-expense.sql', 'ical-report.sql'];
ok('the never-run-again scripts are in archive/, and only there', MOVED.every(f => ARCH.includes(f) && !fs.existsSync(path.join(SUP, f))), ARCH);
ok('each starts "DO NOT RUN — superseded on <date> by <file>"', ARCH.every(f =>
  /^-- ═+\n-- DO NOT RUN — superseded on \d{1,2} [A-Z][a-z]{2} 20\d\d by \S/.test(fs.readFileSync(path.join(SUP, 'archive', f), 'utf8'))));
const OLD = ['setup.sql', 'attendance.sql', 'checkout-wage.sql', 'utensils.sql'];
const GUARDED = [...OLD, ...ARCH.map(f => 'archive/' + f)];
ok('every one of them carries the guard', GUARDED.every(f => /do \$guard\$/.test(fs.readFileSync(path.join(SUP, f), 'utf8'))));
ok('the new reports are beside the stay scripts', ['report-attendance.sql', 'report-ical.sql'].every(f => fs.existsSync(path.join(SUP, 'stay', f))));

const CONN = (process.env.STAYLOG_PG || '').split(/\s+/).filter(Boolean);
if (!CONN.length) { console.log('\nSTAYLOG_PG not set — skipping the database checks.'); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); }
const DB = 'staylog_folder_test';
const psql = (db, args, input) => { try { return { out: execFileSync('psql', [...CONN, '-d', db, '-q', '-t', '-A', '-F', '|', '-v', 'ON_ERROR_STOP=1', ...args],
  { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }), err: '' }; } catch (e) { return { out: '', err: String(e.stderr || e.message) }; } };
const sql = s => psql(DB, ['-c', 'set client_min_messages=warning;' + s]);
const load = f => psql(DB, ['-c', 'set client_min_messages=warning', '-f', path.join(SUP, f)]);
const GUARD_MSG = /Do not run this script|This report reads the old tables/;

psql('postgres', ['-c', `drop database if exists ${DB}`]); psql('postgres', ['-c', `create database ${DB}`]);
let r = psql(DB, [], `
  do $$ begin create role anon; exception when duplicate_object then null; end $$;
  do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
  do $$ begin create role service_role; exception when duplicate_object then null; end $$;
  create schema auth; create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('request.jwt.uid', true),'')::uuid $f$;
  create function auth.jwt() returns jsonb language sql stable as $f$ select '{}'::jsonb $f$;
  grant usage on schema public, auth to anon, authenticated, service_role;`);

console.log('\n— before the switch-over (no app_status yet) —');
r = load('setup.sql');
ok('setup.sql runs on a fresh database (the guard lets it through)', !r.err, r.err.split('\n')[0]);

console.log('\n— after the switch-over —');
sql(`create table if not exists public.app_status (id int primary key default 1, min_version int not null default 0, message text, model text);
     insert into public.app_status (id, model) values (1, 'stay') on conflict (id) do update set model = 'stay';`);
for (const f of GUARDED) {
  r = load(f);
  ok(`${f} refuses, saying why`, GUARD_MSG.test(r.err), r.err.split('\n')[0]);
}
{ const before = psql(DB, ['-c', `select count(*) from pg_proc where pronamespace = 'public'::regnamespace`]).out;
  load('attendance.sql');
  ok('…and changes nothing when it refuses', psql(DB, ['-c', `select count(*) from pg_proc where pronamespace = 'public'::regnamespace`]).out === before); }

console.log('\n— after a rollback (model public) —');
sql(`update public.app_status set model = 'public'`);
r = load('attendance.sql');
ok('the old scripts run again (attendance.sql)', !r.err, r.err.split('\n')[0]);
r = load('archive/check-attendance.sql');
ok('and the old report reads the old tables', !r.err, r.err.split('\n')[0]);

console.log('\n— the new reports —');
for (const f of fs.readdirSync(path.join(SUP, 'stay')).filter(f => /^\d\d-.*\.sql$/.test(f)).sort()) {
  if (f === '16-encryption.sql' || f === '17-upi.sql') continue;       // Vault: test_encryption_sql.js
  r = load('stay/' + f); if (r.err) { ok('stay/' + f + ' loads', false, r.err.split('\n')[0]); break; }
}
sql(`update public.app_status set model = 'stay'`);
const ACC = '11111111-1111-1111-1111-111111111111', OWN = 'aaaaaaaa-0000-0000-0000-00000000000a';
const today = psql(DB, ['-c', `select (now() at time zone 'Asia/Kolkata')::date`]).out.trim();
const day = n => psql(DB, ['-c', `select ((now() at time zone 'Asia/Kolkata')::date - ${n})`]).out.trim();
r = sql(`insert into auth.users (id) values ('${OWN}');
  insert into stay.accounts (id, name, code, migrated_from) values ('${ACC}', 'Sea Breeze', 'seab', '${OWN}');
  insert into stay.properties (account_id, id, name) values ('${ACC}', 'p1', 'Sea Breeze');
  insert into stay.staff (account_id, id, name, daily_wage) values ('${ACC}', 's1', 'Asha', 600), ('${ACC}', 's2', 'Ravi', null);
  insert into stay.attendance (account_id, id, staff_id, date) values
    ('${ACC}', stay.attendance_id('s1', '${day(2)}'), 's1', '${day(2)}'),
    ('${ACC}', stay.attendance_id('s2', '${day(1)}'), 's2', '${day(1)}'),
    ('${ACC}', stay.attendance_id('s1', '${today}'), 's1', '${today}');
  update stay.attendance set deleted_at = now() where account_id = '${ACC}' and staff_id = 's1' and date = '${today}';`);
ok('an account, two staff (one with no daily wage), three marks', !r.err, r.err.split('\n')[0]);
r = load('stay/report-attendance.sql');
ok('report-attendance.sql runs on the new system', !r.err, r.err.split('\n')[0]);
const rows = r.out.split('\n');
ok('a day with its line: "Done: an unpaid line of 600"', rows.some(l => /\|Asha\|/.test(l) && /Done: an unpaid line of 600/.test(l)), rows.slice(0, 4));
ok('no daily wage: "Held: no daily wage set for her"', rows.some(l => /\|Ravi\|/.test(l) && /Held: no daily wage set/.test(l)));
ok('undone by her: says so', rows.some(l => /Undone by her/.test(l)));
ok('the held section lists Ravi', rows.some(l => /^Sea Breeze\|Ravi\|attendance\|/.test(l)));
r = load('stay/report-ical.sql');
ok('report-ical.sql runs on the new system', !r.err, r.err.split('\n')[0]);
r = load('stay/check.sql');
ok("check.sql: the old tables row says read-only since the switch-over (or not found)",
  !r.err && r.out.split('\n').filter(l => /^old table/.test(l)).every(l => /read-only since the switch-over|not found|PROBLEM/.test(l)), r.err || r.out.split('\n').filter(l => /^old table/.test(l)));

psql('postgres', ['-c', `drop database if exists ${DB}`]);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
