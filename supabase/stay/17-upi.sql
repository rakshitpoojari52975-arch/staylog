-- ─────────────────────────────────────────────────────────────────────────────
-- StayLog — v79: the UPI details encrypted too.
-- After 16-encryption.sql. Safe to run twice.
--
--   properties.upi_id, upi_payee, upi_qr join the encrypted columns
--   (<column>_enc, the same key, the same trigger, opened by the same
--   stay.open_rows). If encryption has already been started, the UPI values
--   already stored are encrypted by this script; if not, they are when it
--   starts.
--   stay.start_encryption / stop_encryption now work from the one list
--   (stay.sealed_columns), so a column added to it later is covered by both.
-- ─────────────────────────────────────────────────────────────────────────────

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

-- Support access never shows any encrypted column (16's list plus the UPI ones).
create or replace function stay.support_read(p_account uuid, p_table text, p_limit integer default 50) returns jsonb
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare rows jsonb; n integer;
        hide text[] := array['wifi_password','bank_details','upi_id','upi_payee','upi_qr','signature','arrival_instructions']
                       || (select array_agg(c || '_enc') from unnest(stay.sealed_columns('properties') || stay.sealed_columns('bookings')) c);
begin
  if not stay.is_platform_admin() then raise exception 'Platform admins only' using errcode = '42501'; end if;
  if (stay.live_support_grant(p_account)).id is null then
    raise exception 'This account has not allowed support access (or it has ended)' using errcode = '42501';
  end if;
  if p_table not in ('properties','bookings','expenses','staff','loans','loan_repayments','attendance','utensil_marks') then
    raise exception 'Not readable under support access';
  end if;
  execute format('select coalesce(jsonb_agg(x), ''[]''::jsonb) from (select to_jsonb(t) - $2 as x from stay.%I t
                  where t.account_id = $1 order by t.updated_at desc limit $3) s', p_table)
    into rows using p_account, hide, greatest(1, least(coalesce(p_limit, 50), 200));
  n := jsonb_array_length(rows);
  perform stay.audit(p_account, 'support_read', p_table, jsonb_build_object('rows', n));
  return rows;
end $$;

do $g$
declare f text;
begin
  foreach f in array array['stay.reseal_all()','stay.left_readable()','stay.start_encryption(text)','stay.stop_encryption(text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $g$;

-- Already started: the UPI details stored so far are encrypted now.
do $s$
begin
  if (select sealing from stay.encryption_state where id = 1) then
    perform set_config('stay.guard', 'off', true);
    update stay.properties set upi_id = upi_id, upi_payee = upi_payee, upi_qr = upi_qr
     where upi_id is not null or upi_payee is not null or upi_qr is not null;
    perform set_config('stay.guard', 'on', true);
  end if;
end $s$;
