-- ─────────────────────────────────────────────────────────────────────────────
-- StayLog — stage 4b of billing and data protection (v78): the most sensitive
-- fields encrypted in the database.
-- After 15-privacy.sql. Safe to run twice. **Running it encrypts nothing**:
-- it prepares the columns, the key and the functions. Encryption starts only
-- when Rakshit runs stay.start_encryption(...) (see the end), which checks
-- first that no phone in use would be caught out.
--
--   encrypted      properties.wifi_password, bank_details, arrival_instructions;
--                  bookings.id_proof_number; ical_feeds.url (the calendar
--                  links, which hold a token)
--   how            each has a <column>_enc beside it (pgcrypto, AES via
--                  pgp_sym_encrypt). Once started, a trigger (c_seal) moves
--                  every value written — by the app, an old app, the API or
--                  the server's own key — into _enc and leaves the readable
--                  column empty. An empty string clears the value.
--   the key        a random 32-byte key made here inside Supabase Vault
--                  (name stay_data_key): never typed, never shown, never in the
--                  repository. Vault keeps it encrypted under Supabase's own
--                  root key.
--   reading        stay.open_rows(table, rows) puts the values back, for a
--                  member of the row's account (calendar links: its owner) or
--                  the server's own functions. Everyone else gets nothing.
--                  stay.apply_change_open = apply_change with its row opened.
--   what it is for a copy of the database, a backup file or the SQL editor's
--                  table view no longer shows these values. Anyone holding
--                  the project's dashboard can still read them through these
--                  functions: that is said plainly in the Privacy Policy.
-- ─────────────────────────────────────────────────────────────────────────────

create extension if not exists pgcrypto with schema extensions;

-- ── The encrypted columns ────────────────────────────────────────────────────
alter table stay.properties add column if not exists wifi_password_enc bytea;
alter table stay.properties add column if not exists bank_details_enc bytea;
alter table stay.properties add column if not exists arrival_instructions_enc bytea;
alter table stay.bookings   add column if not exists id_proof_number_enc bytea;
alter table stay.ical_feeds add column if not exists url_enc bytea;
-- A calendar link is held in one of its two columns (the https check moves
-- into the trigger, before the link is encrypted).
alter table stay.ical_feeds alter column url drop not null;
do $c$ begin
  if not exists (select 1 from pg_constraint where conname = 'ical_feeds_url_kept' and conrelid = 'stay.ical_feeds'::regclass) then
    alter table stay.ical_feeds add constraint ical_feeds_url_kept check (url is not null or url_enc is not null);
  end if;
end $c$;

-- v79 added the UPI details (upi_id, upi_payee, upi_qr). Since v80 this is
-- the one list (17-upi.sql once redefined it): the trigger, opening,
-- start and stop all work from it.
alter table stay.properties add column if not exists upi_id_enc bytea;
alter table stay.properties add column if not exists upi_payee_enc bytea;
alter table stay.properties add column if not exists upi_qr_enc bytea;

create or replace function stay.sealed_columns(p_table text) returns text[] language sql immutable as $$
  select case p_table
    when 'properties' then array['wifi_password','bank_details','arrival_instructions','upi_id','upi_payee','upi_qr']
    when 'bookings'   then array['id_proof_number']
    when 'ical_feeds' then array['url']
    else '{}'::text[] end
$$;

-- On or off: one row. Off until stay.start_encryption.
create table if not exists stay.encryption_state (
  id         integer primary key default 1 check (id = 1),
  sealing    boolean not null default false,
  started_at timestamptz,
  stopped_at timestamptz
);
insert into stay.encryption_state (id) values (1) on conflict (id) do nothing;
alter table stay.encryption_state enable row level security;
revoke all on stay.encryption_state from anon, authenticated;

-- ── The key ──────────────────────────────────────────────────────────────────
do $k$
begin
  if to_regclass('vault.secrets') is null then
    raise exception 'Supabase Vault is not available in this project (Database → Extensions → supabase_vault). Turn it on, then run this script again.';
  end if;
  if not exists (select 1 from vault.secrets where name = 'stay_data_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'stay_data_key',
      'StayLog: the key for encrypted columns (16-encryption.sql). Never delete or change it.');
  end if;
end $k$;

-- pgcrypto must answer from the extensions schema (Supabase puts it there):
-- found out now, not at the first encrypted write.
do $p$
begin
  perform extensions.pgp_sym_decrypt(extensions.pgp_sym_encrypt('check', 'k'), 'k');
exception when undefined_function or invalid_schema_name then
  raise exception 'pgcrypto is not in the extensions schema here. In Database → Extensions, check pgcrypto is on (schema: extensions), then run this script again.';
end $p$;

create or replace function stay.data_key() returns text
language sql security definer set search_path = stay, pg_temp stable as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'stay_data_key' limit 1
$$;

create or replace function stay.seal_text(p text) returns bytea
language sql security definer set search_path = stay, pg_temp volatile as $$
  select case when p is null or p = '' then null else extensions.pgp_sym_encrypt(p, stay.data_key()) end
$$;
create or replace function stay.unseal_text(p bytea) returns text
language sql security definer set search_path = stay, pg_temp stable as $$
  select case when p is null then null else extensions.pgp_sym_decrypt(p, stay.data_key()) end
$$;

-- ── The trigger: every write ─────────────────────────────────────────────────
-- Off: an empty string is stored as nothing (so the app's "clear" works the
-- same before and after). On: a value written goes into <column>_enc and the
-- readable column stays empty; a column not written keeps its _enc.
create or replace function stay.seal() returns trigger
language plpgsql security definer set search_path = stay, pg_temp as $$
declare j jsonb := to_jsonb(new); ch jsonb := '{}'::jsonb; c text; v text; on_ boolean;
begin
  select sealing into on_ from stay.encryption_state where id = 1;
  foreach c in array stay.sealed_columns(tg_table_name) loop
    v := j ->> c;
    if v is null then continue; end if;
    if tg_table_name = 'ical_feeds' and c = 'url' and v !~* '^https://' then
      raise exception 'The link should start with https://' using errcode = '23514';
    end if;
    if v = '' then
      ch := ch || jsonb_build_object(c, null) || case when coalesce(on_, false) then jsonb_build_object(c || '_enc', null) else '{}'::jsonb end;
    elsif coalesce(on_, false) then
      ch := ch || jsonb_build_object(c, null, c || '_enc', '\x' || encode(stay.seal_text(v), 'hex'));
    end if;
  end loop;
  if ch <> '{}'::jsonb then new := jsonb_populate_record(new, ch); end if;   -- only the columns changed here
  return new;
end $$;
do $t$
declare t text;
begin
  foreach t in array array['properties','bookings','ical_feeds'] loop
    execute format('drop trigger if exists c_seal on stay.%I', t);
    execute format('create trigger c_seal before insert or update on stay.%I for each row execute function stay.seal()', t);
  end loop;
end $t$;

-- ── Reading ──────────────────────────────────────────────────────────────────
-- Rows as the API returns them (bytea as "\x…" hex). Each sealed value is
-- opened if the caller is a member of the row's account (calendar links: its
-- owner) or the server's own key; the _enc keys are always taken out.
create or replace function stay.open_rows(p_table text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = stay, pg_temp stable as $$
declare out jsonb := '[]'::jsonb; r jsonb; c text; e text; acct uuid; ok boolean; cols text[] := stay.sealed_columns(p_table);
        -- the server's own key (the Edge Functions), or the SQL editor. Read from
        -- the session's role: inside this function current_user is its owner.
        server boolean := coalesce(current_setting('role', true), '') = 'service_role'
                          or (coalesce(current_setting('role', true), 'none') = 'none' and session_user <> 'authenticator');
begin
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'open_rows: an array of rows'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    begin acct := (r ->> 'account_id')::uuid; exception when others then acct := null; end;
    ok := server or (acct is not null and case when p_table = 'ical_feeds' then stay.is_owner(acct) else stay.is_member(acct) end);
    foreach c in array cols loop
      e := r ->> (c || '_enc');
      if e is not null and ok and (r ->> c) is null then
        r := r || jsonb_build_object(c, stay.unseal_text(decode(regexp_replace(e, '^\\x', ''), 'hex')));
      end if;
      r := r - (c || '_enc');
    end loop;
    out := out || jsonb_build_array(r);
  end loop;
  return out;
end $$;

-- apply_change with its answer opened (the phone keeps the row it gets back
-- as what the server holds; an empty sealed column would read as a change).
create or replace function stay.apply_change_open(p_table text, p_row jsonb, p_base_version integer) returns jsonb
language plpgsql set search_path = stay, pg_temp as $$
declare r jsonb := stay.apply_change(p_table, p_row, p_base_version);
begin
  if r ? 'row' then r := jsonb_set(r, '{row}', stay.open_rows(p_table, jsonb_build_array(r -> 'row')) -> 0); end if;
  if r ? 'server' then r := jsonb_set(r, '{server}', stay.open_rows(p_table, jsonb_build_array(r -> 'server')) -> 0); end if;
  return r;
end $$;

-- Support access never shows the encrypted values or their ciphertext:
-- 15-privacy.sql's support_read hides every _enc column.

-- ── Starting, and the way back ───────────────────────────────────────────────
-- What would be caught out: phones used in the last 14 days on an app older
-- than v77 (they do not know to stop syncing, and would see these fields
-- blank until they update); full Aadhaar numbers still stored (they must be
-- shortened first — once encrypted they cannot be counted).
create or replace function stay.encryption_readiness() returns jsonb
language sql security definer set search_path = stay, pg_temp stable as $$
  select jsonb_build_object(
    'started', (select sealing from stay.encryption_state where id = 1),
    'key', exists (select 1 from vault.secrets where name = 'stay_data_key'),
    'old_phones', coalesce((select jsonb_agg(jsonb_build_object('device', d.device_name, 'app', d.app_version,
         'last_sync', d.last_pull_at, 'person', coalesce(m.display_name, d.user_id::text), 'account', a.name) order by d.last_pull_at desc)
       from stay.sync_status d
       left join stay.members m on m.account_id = d.account_id and m.user_id = d.user_id
       left join stay.accounts a on a.id = d.account_id
       where d.last_pull_at > now() - interval '14 days'
         and coalesce(nullif(regexp_replace(coalesce(d.app_version, ''), '[^0-9]', '', 'g'), '')::int, 0) < 77), '[]'::jsonb),
    'full_aadhaar_numbers', (select count(*) from stay.bookings b where stay.is_full_aadhaar(b.id_proof_type, b.id_proof_number)))
$$;

-- Every stored readable value written again (the trigger encrypts it, while
-- sealing is on). Counts per table.
create or replace function stay.reseal_all() returns jsonb
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare t text; cols text[]; n integer; out jsonb := '{}'::jsonb;
begin
  perform set_config('stay.guard', 'off', true);
  foreach t in array array['properties','bookings','ical_feeds'] loop
    cols := stay.sealed_columns(t);
    execute format('update stay.%I set %s where %s', t,
      (select string_agg(format('%1$I = %1$I', c), ', ') from unnest(cols) c),
      (select string_agg(format('%I is not null', c), ' or ') from unnest(cols) c));
    get diagnostics n = row_count;
    out := out || jsonb_build_object(t, n);
  end loop;
  perform set_config('stay.guard', 'on', true);
  return out;
end $$;

-- Readable values still stored (0 once everything is encrypted).
create or replace function stay.left_readable() returns integer
language plpgsql security definer set search_path = stay, pg_temp stable as $$
declare t text; n integer; total integer := 0;
begin
  foreach t in array array['properties','bookings','ical_feeds'] loop
    execute format('select count(*) from stay.%I where %s', t,
      (select string_agg(format('%I is not null', c), ' or ') from unnest(stay.sealed_columns(t)) c)) into n;
    total := total + n;
  end loop;
  return total;
end $$;

create or replace function stay.start_encryption(p_confirm text) returns jsonb
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare rd jsonb := stay.encryption_readiness(); r jsonb;
begin
  if p_confirm not in ('start', 'start anyway') then
    raise exception 'Check first with select stay.encryption_readiness(); then select stay.start_encryption(''start'');';
  end if;
  if (rd ->> 'full_aadhaar_numbers')::int > 0 then
    raise exception '% full Aadhaar numbers are still stored. Shorten them first: select stay.mask_aadhaar(''I have a fresh backup'');',
      rd ->> 'full_aadhaar_numbers';
  end if;
  if jsonb_array_length(rd -> 'old_phones') > 0 and p_confirm <> 'start anyway' then
    raise exception 'These phones synced in the last 14 days on an app older than v77 and would show these fields blank until they update: %. Open StayLog on each (with internet), or run select stay.start_encryption(''start anyway'');',
      (select string_agg(coalesce(x ->> 'person', '?') || ' — ' || coalesce(x ->> 'device', 'a device') || ' on ' || coalesce(x ->> 'app', 'an old app'), '; ')
       from jsonb_array_elements(rd -> 'old_phones') x);
  end if;
  update stay.encryption_state set sealing = true, started_at = coalesce(started_at, now()), stopped_at = null where id = 1;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'app_status' and column_name = 'model') then
    update public.app_status set min_version = greatest(min_version, 78) where id = 1 and model = 'stay';
  end if;
  r := stay.reseal_all();
  insert into stay.audit_log (account_id, actor, actor_kind, action, detail)
  values (null, auth.uid(), 'system', 'encryption_started', jsonb_build_object('properties', r -> 'properties',
    'bookings', r -> 'bookings', 'calendar_links', r -> 'ical_feeds'));
  return jsonb_build_object('properties', r -> 'properties', 'bookings', r -> 'bookings', 'calendar_links', r -> 'ical_feeds',
    'left_readable', stay.left_readable());
end $$;

create or replace function stay.stop_encryption(p_confirm text) returns jsonb
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare t text; cols text[]; n integer := 0; m integer;
begin
  if p_confirm is distinct from 'decrypt everything' then raise exception 'Run select stay.stop_encryption(''decrypt everything'');'; end if;
  update stay.encryption_state set sealing = false, stopped_at = now() where id = 1;
  perform set_config('stay.guard', 'off', true);
  foreach t in array array['properties','bookings','ical_feeds'] loop
    cols := stay.sealed_columns(t);
    execute format('update stay.%I set %s where %s', t,
      (select string_agg(format('%1$I = coalesce(%1$I, stay.unseal_text(%2$I)), %2$I = null', c, c || '_enc'), ', ') from unnest(cols) c),
      (select string_agg(format('%I is not null', c || '_enc'), ' or ') from unnest(cols) c));
    get diagnostics m = row_count; n := n + m;
  end loop;
  perform set_config('stay.guard', 'on', true);
  insert into stay.audit_log (account_id, actor, actor_kind, action, detail)
  values (null, auth.uid(), 'system', 'encryption_stopped', jsonb_build_object('rows', n));
  return jsonb_build_object('decrypted_rows', n);
end $$;

-- ── Grants ───────────────────────────────────────────────────────────────────
do $g$
declare f text;
begin
  foreach f in array array['stay.data_key()','stay.seal_text(text)','stay.unseal_text(bytea)','stay.encryption_readiness()',
                           'stay.start_encryption(text)','stay.stop_encryption(text)','stay.reseal_all()','stay.left_readable()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['stay.open_rows(text,jsonb)','stay.apply_change_open(text,jsonb,integer)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function stay.open_rows(text,jsonb) to service_role;
  end if;
end $g$;

-- No function in `stay` may be executed by PUBLIC or anon (v80; see 02).
do $np$ begin perform stay.no_public_execute(); end $np$;
