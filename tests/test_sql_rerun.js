/* v80: every supabase/stay script is safe to run again, and a re-run never
   puts an older definition back.
     - 01 → 17 in order, then again: every function (its body, SECURITY
       DEFINER, who may call it), trigger, policy, view, constraint and grant
       in `stay` and `public` is the same as after the first pass;
     - each script run again on its own, after the full pass: the same again
       (an older script once replaced a later one's function, or revoked the
       grants of functions it did not define);
     - each function is defined in one script only (the latest definition,
       in the earliest script that needs it).
   Vault is stood in for by a table, as in test_encryption_sql.js.
     STAYLOG_PG="-h /var/tmp/staylog-pg -p 54329 -U postgres" node tests/test_sql_rerun.js */
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path');
const DIR = path.resolve(__dirname, '../supabase/stay');
const CONN = (process.env.STAYLOG_PG || '').split(/\s+/).filter(Boolean);
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + (x !== undefined ? '  → ' + JSON.stringify(x) : ''))); };

const SCRIPTS = fs.readdirSync(DIR).filter(f => /^\d\d-.*\.sql$/.test(f)).sort();

// ── without a database: one definition per function ─────────────────────────
console.log('\n— one definition of each function —');
{
  const where = {};
  for (const f of SCRIPTS) {
    const src = fs.readFileSync(path.join(DIR, f), 'utf8').replace(/--[^\n]*/g, '');
    for (const m of src.matchAll(/create\s+or\s+replace\s+function\s+([a-z_]+\.[a-z_0-9]+)\s*\(([^)]*)\)/gi)) {
      // the signature by argument types only
      const sig = m[1] + '(' + m[2].split(',').map(a => a.trim().replace(/\s+default\s+.*$/i, '').split(/\s+/).slice(-1)[0] || '').join(',') + ')';
      (where[sig] = where[sig] || new Set()).add(f);
    }
  }
  const twice = Object.entries(where).filter(([, s]) => s.size > 1).map(([k, s]) => k + ': ' + [...s].join(', '));
  ok('no function is defined in more than one script', !twice.length, twice);
  // 02's grants touch only its own functions: stay.core_functions() names them all
  const own = Object.entries(where).filter(([k, s]) => s.has('02-functions.sql') && !['stay.core_functions()', 'stay.no_public_execute()'].includes(k)).map(([k]) => k);
  const src02 = fs.readFileSync(path.join(DIR, '02-functions.sql'), 'utf8');
  const listed = (/function stay\.core_functions\(\)[\s\S]*?array\[([\s\S]*?)\]/.exec(src02) || [])[1] || '';
  const names = [...listed.matchAll(/'([^']+)'/g)].map(m => m[1]);
  const missing = own.filter(k => !names.some(n => n.split('(')[0] === k.split('(')[0]));
  const extra = names.filter(n => !own.some(k => k.split('(')[0] === n.split('(')[0]));
  ok("02's list of its own functions (core_functions) matches what it defines", !missing.length && !extra.length, { missing, extra });
  // every later script ends by taking PUBLIC's default execute away
  const noTail = SCRIPTS.filter(f => f !== '01-schema.sql' && !/perform stay\.no_public_execute\(\)/.test(fs.readFileSync(path.join(DIR, f), 'utf8')));
  ok('every script from 02 on ends with stay.no_public_execute()', !noTail.length, noTail);
}

if (!CONN.length) {
  console.log('\nSTAYLOG_PG not set — skipping the database checks (see the header).');
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
}
const DB = 'staylog_rerun_test';
const psql = (db, args, input) => { try { return { out: execFileSync('psql', [...CONN, '-d', db, '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', ...args],
  { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1 << 28 }), err: '' }; } catch (e) { return { out: '', err: String(e.stderr || e.message) }; } };
const load = f => psql(DB, ['-c', 'set client_min_messages=warning', '-f', path.join(DIR, f)]);

psql('postgres', ['-c', `drop database if exists ${DB}`]); psql('postgres', ['-c', `create database ${DB}`]);
let r = psql(DB, [], `
  do $$ begin create role anon; exception when duplicate_object then null; end $$;
  do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
  do $$ begin create role service_role; exception when duplicate_object then null; end $$;
  alter role service_role bypassrls;
  create schema auth; create table auth.users (id uuid primary key, email text);
  create table auth.audit_log_entries (id uuid primary key, payload json, created_at timestamptz, ip_address text);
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
  insert into public.app_status (id, model, min_version) values (1, 'stay', 77);`);
if (r.err) { console.log(r.err); process.exit(1); }

// Everything a script defines, as text, so two states can be compared.
const SNAP = `
  select 'function ' || p.oid::regprocedure::text || ' definer=' || p.prosecdef || ' acl=' || (select string_agg(
           case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end || ':' || a.privilege_type, ','
           order by case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end, a.privilege_type)
           from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a)
         || ' ' || md5(pg_get_functiondef(p.oid))
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('stay', 'public') and p.prokind = 'f'
  union all
  select 'trigger ' || t.tgrelid::regclass::text || '.' || t.tgname || ' ' || t.tgenabled::text || ' ' || md5(pg_get_triggerdef(t.oid))
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('stay', 'public') and not t.tgisinternal
  union all
  select 'policy ' || schemaname || '.' || tablename || '.' || policyname || ' ' || permissive || ' ' || cmd || ' '
         || array_to_string(roles, ',') || ' ' || md5(coalesce(qual, '') || '|' || coalesce(with_check, ''))
    from pg_policies where schemaname in ('stay', 'public')
  union all
  select 'relation ' || c.oid::regclass::text || ' ' || c.relkind::text || ' rls=' || c.relrowsecurity || ' acl=' || coalesce((select string_agg(
           case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end || ':' || a.privilege_type, ','
           order by case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end, a.privilege_type)
           from aclexplode(c.relacl) a), '-')
         || case when c.relkind = 'v' then ' ' || md5(pg_get_viewdef(c.oid)) else '' end
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('stay', 'public') and c.relkind in ('r', 'v', 'S')
  union all
  select 'column ' || a.attrelid::regclass::text || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
         || ' notnull=' || a.attnotnull || ' acl=' || coalesce((select string_agg(
           case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end || ':' || x.privilege_type, ','
           order by case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end, x.privilege_type)
           from aclexplode(a.attacl) x), '-')
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('stay', 'public') and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
  union all
  select 'constraint ' || conrelid::regclass::text || '.' || conname || ' ' || convalidated || ' ' || md5(pg_get_constraintdef(oid))
    from pg_constraint where connamespace in ('stay'::regnamespace, 'public'::regnamespace)
  union all
  select 'index ' || indexrelid::regclass::text || ' ' || md5(pg_get_indexdef(indexrelid))
    from pg_index i join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('stay', 'public')
  union all
  select 'schema ' || nspname || ' acl=' || coalesce(nspacl::text, '-') from pg_namespace where nspname in ('stay', 'public')
  order by 1`;
const snap = () => { const x = psql(DB, ['-c', SNAP]); if (x.err) throw new Error(x.err); return x.out.trim().split('\n'); };
// what changed, item by item: "name: before → after" (an item is its first two words)
const diff = (a, b) => { const A = new Set(a), B = new Set(b), key = x => x.split(' ').slice(0, 2).join(' ');
  const was = new Map(a.filter(x => !B.has(x)).map(x => [key(x), x])), now = new Map(b.filter(x => !A.has(x)).map(x => [key(x), x]));
  const out = [];
  for (const k of new Set([...was.keys(), ...now.keys()])) {
    const w = (was.get(k) || '(none)').slice(k.length + 1), n = (now.get(k) || '(none)').slice(k.length + 1);
    out.push(k + ': ' + w + ' → ' + n);
  }
  return out.length > 10 ? out.slice(0, 10).concat(['… ' + (out.length - 10) + ' more']) : out; };
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

console.log('\n— 01 → 17, then again —');
let first = null;
for (const f of SCRIPTS) { r = load(f); if (r.err) { ok('first pass: ' + f, false, r.err.split('\n').slice(0, 3).join(' ')); break; } }
if (!r.err) {
  ok('every script runs on a fresh database, in order', true);
  first = snap();
  let err = '';
  for (const f of SCRIPTS) { r = load(f); if (r.err) { err = f + ': ' + r.err.split('\n')[0]; break; } }
  ok('…and runs again, every script', !err, err);
  const second = snap();
  ok('the second pass leaves every definition, trigger, policy and grant as the first did', same(first, second), diff(first, second));
}

if (first) {
  console.log('\n— any one script run again on its own —');
  for (const f of SCRIPTS) {
    r = load(f);
    if (r.err) { ok(f + ' runs again', false, r.err.split('\n')[0]); continue; }
    const now = snap();
    ok(f + ' run again changes nothing', same(first, now), diff(first, now));
    // put the full state back for the next one, whatever this one did
    if (!same(first, now)) for (const g of SCRIPTS) load(g);
  }
  r = load('check.sql');
  const bad = (r.out || '').split('\n').filter(l => l && !/\|ok( \(|$)/.test(l)
    && !/16-encryption/.test(l)                 // the real Vault (stood in for here)
    && !/^old table public\./.test(l)          // the old app's tables (not made here)
    && !/^platform admin\|/.test(l));          // a fact about the data (no owner here)
  ok('check.sql: every row ok after it all', !r.err && !bad.length, r.err ? r.err.split('\n')[0] : bad.slice(0, 5));
}

psql('postgres', ['-c', `drop database if exists ${DB}`]);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
