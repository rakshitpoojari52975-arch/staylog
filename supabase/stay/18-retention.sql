-- ─────────────────────────────────────────────────────────────────────────────
-- StayLog — v83 (Stage 5a): keeping guest details for a set time, and a
-- guest's request to be erased. After 17-upi.sql. Safe to run twice.
-- Changes no stored data by itself: the daily sweep (the billing function)
-- runs stay.retention_run().
--
--   accounts.guest_retention_years   1 to 8, 3 by default; the owner sets it
--   anonymised: a booking's guest name becomes "Guest (removed)"; its phone,
--     notes, ID type and number, the record of messages sent, and any guest
--     details kept in `legacy` are cleared, and the Airbnb description of its
--     calendar event too. Dates, guests, property, source, status, amounts,
--     round off and receipt number are kept (the owner's accounts stay whole).
--     A staff member removed that long ago: "Staff (removed)", phone and
--     `legacy` cleared, the login deleted; wages and loans kept.
--   Once anonymised, always: a trigger keeps those fields empty, whoever writes.
--   stay.retention_run()        every account but plan owner (Raaya Vasyam is
--                               never anonymised automatically); counts only
--                               in the activity log
--   stay.erase_guest(acct, ids) the owner, for a guest's request: those
--                               bookings now, whatever their date or plan
--   stay.erase_staff(acct, id)  the owner, a staff member already removed
--   stay.auth_deletions         logins to delete from Supabase Auth (only the
--                               server's key can); the daily sweep does it
--   min_version 83: every phone must know to drop an anonymised booking's ID
--   photo (photos never leave the phone, so the server cannot).
-- ─────────────────────────────────────────────────────────────────────────────

alter table stay.accounts add column if not exists guest_retention_years integer not null default 3
  check (guest_retention_years between 1 and 8);
alter table stay.bookings add column if not exists anonymised_at timestamptz;
alter table stay.staff    add column if not exists anonymised_at timestamptz;

-- The owner sets the period (row-level security already lets only the owner
-- update the account). The activity log records the change.
grant update (guest_retention_years) on stay.accounts to authenticated;
drop trigger if exists z_audit_retention on stay.accounts;
create trigger z_audit_retention after update of guest_retention_years on stay.accounts
  for each row when (old.guest_retention_years is distinct from new.guest_retention_years)
  execute function stay.audit_change();

-- Logins to delete from Supabase Auth: the daily sweep (billing function,
-- the server's key) deletes each and removes its row.
create table if not exists stay.auth_deletions (
  user_id    uuid primary key,
  account_id uuid,
  reason     text not null,
  queued_at  timestamptz not null default now()
);
alter table stay.auth_deletions enable row level security;
revoke all on stay.auth_deletions from public, anon, authenticated;
do $g$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, delete on stay.auth_deletions to service_role;
  end if;
end $g$;

-- ── Once anonymised, always ──────────────────────────────────────────────────
-- Runs before the Aadhaar mask and the sealing (a_keep_… sorts after
-- a_guard_write, before b_mask_ids and c_seal), so a phone that still holds
-- the old details, or a "Use mine", cannot put them back.
create or replace function stay.keep_anonymised() returns trigger
language plpgsql security definer set search_path = stay, pg_temp as $$
begin
  if old.anonymised_at is null then return new; end if;
  new.anonymised_at := old.anonymised_at;
  if tg_table_name = 'bookings' then
    new.guest_name := 'Guest (removed)'; new.phone := null; new.notes := null;
    new.id_proof_type := null; new.id_proof_number := null; new.msg_sent := '{}'::jsonb;
  else
    new.name := 'Staff (removed)'; new.phone := null;
  end if;
  new.legacy := stay.legacy_kept(new.legacy);
  return new;
end $$;
drop trigger if exists a_keep_anonymised on stay.bookings;
create trigger a_keep_anonymised before update on stay.bookings for each row execute function stay.keep_anonymised();
drop trigger if exists a_keep_anonymised on stay.staff;
create trigger a_keep_anonymised before update on stay.staff for each row execute function stay.keep_anonymised();

-- What `legacy` keeps of an anonymised row: only the original spelling of a
-- money or date field (`$orig`); any other field the phone had — which may be
-- a guest detail no column holds — goes.
create or replace function stay.legacy_kept(p jsonb) returns jsonb language sql immutable as $$
  select case when p ? '$orig' then jsonb_build_object('$orig', coalesce((
           select jsonb_object_agg(k, v) from jsonb_each(p -> '$orig') e(k, v)
            where k in ('checkIn','checkOut','guests','totalAmount','paid','roundOff','receiptOn','importedOn',
                        'dailyWage','checkoutWage','utensilRate','monthlySalary','joinedOn')), '{}'::jsonb)) end
$$;

-- ── Anonymising ──────────────────────────────────────────────────────────────
-- Bookings: the fields above; `""` for the ID number so the sealing clears its
-- encrypted copy too (16-encryption.sql: null means "not sent"). The Airbnb
-- description of the stay's calendar events (a reservation link and the last
-- digits of the guest's phone) goes with it. Returns how many.
create or replace function stay.anonymise_bookings(p_account uuid, p_ids text[]) returns integer
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare n integer;
begin
  perform set_config('stay.guard', 'off', true);
  update stay.bookings
     set guest_name = 'Guest (removed)', phone = null, notes = null, id_proof_type = null, id_proof_number = '',
         msg_sent = '{}'::jsonb, legacy = stay.legacy_kept(legacy), anonymised_at = now()
   where account_id = p_account and id = any(p_ids) and anonymised_at is null;
  get diagnostics n = row_count;
  update stay.ical_events set description = null
   where account_id = p_account and imported_booking_id = any(p_ids) and description is not null;
  perform set_config('stay.guard', 'on', true);
  return n;
end $$;

-- Staff: name, phone, `legacy`; the login switched off now and queued for
-- deletion from Auth (the sweep does it).
create or replace function stay.anonymise_staff(p_account uuid, p_ids text[]) returns integer
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare n integer;
begin
  perform set_config('stay.guard', 'off', true);
  update stay.staff
     set name = 'Staff (removed)', phone = null, legacy = stay.legacy_kept(legacy), anonymised_at = now()
   where account_id = p_account and id = any(p_ids) and anonymised_at is null;
  get diagnostics n = row_count;
  insert into stay.auth_deletions (user_id, account_id, reason)
  select l.user_id, l.account_id, 'staff anonymised'
    from stay.staff_logins l where l.account_id = p_account and l.staff_id = any(p_ids)
  on conflict (user_id) do nothing;
  delete from stay.staff_logins where account_id = p_account and staff_id = any(p_ids);
  perform set_config('stay.guard', 'on', true);
  return n;
end $$;

-- ── The daily run ────────────────────────────────────────────────────────────
-- Every account but plan owner. A booking is due once its check-out is more
-- than the account's years ago (on the account's own calendar); a staff
-- member once removed that long ago. Counts per account in the activity log.
create or replace function stay.retention_run() returns jsonb
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare a record; b text[]; s text[]; nb integer; ns integer; out jsonb := '[]'::jsonb;
begin
  for a in select id, guest_retention_years y from stay.accounts where plan is distinct from 'owner' order by id loop
    select coalesce(array_agg(id), '{}') into b from stay.bookings
     where account_id = a.id and anonymised_at is null
       and check_out < stay.account_today(a.id) - make_interval(years => a.y);
    select coalesce(array_agg(id), '{}') into s from stay.staff
     where account_id = a.id and anonymised_at is null and deleted_at is not null
       and deleted_at < now() - make_interval(years => a.y);
    nb := case when cardinality(b) > 0 then stay.anonymise_bookings(a.id, b) else 0 end;
    ns := case when cardinality(s) > 0 then stay.anonymise_staff(a.id, s) else 0 end;
    if nb + ns > 0 then
      perform stay.audit(a.id, 'retention_run', null, jsonb_build_object('bookings', nb, 'staff', ns));
      out := out || jsonb_build_object('account', a.id, 'bookings', nb, 'staff', ns);
    end if;
  end loop;
  return jsonb_build_object('accounts', out, 'logins_to_delete', (select count(*) from stay.auth_deletions));
end $$;

-- ── A guest's request, and a staff member's ──────────────────────────────────
-- The owner only (not managers), any plan, read-only included: a person's
-- right to be erased does not wait on a subscription. Bookings stay (they are
-- never deleted); their guest details go.
create or replace function stay.erase_guest(p_account uuid, p_ids text[]) returns integer
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare n integer;
begin
  if not stay.is_owner(p_account) then raise exception 'Only the owner can erase a guest''s details' using errcode = '42501'; end if;
  if p_ids is null or cardinality(p_ids) = 0 then raise exception 'Choose the stays to erase'; end if;
  n := stay.anonymise_bookings(p_account, p_ids);
  perform stay.audit(p_account, 'guest_erased', null, jsonb_build_object('bookings', n));
  return n;
end $$;

create or replace function stay.erase_staff(p_account uuid, p_staff text) returns integer
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare n integer;
begin
  if not stay.is_owner(p_account) then raise exception 'Only the owner can erase a staff member''s details' using errcode = '42501'; end if;
  if not exists (select 1 from stay.staff where account_id = p_account and id = p_staff and deleted_at is not null) then
    raise exception 'Remove the staff member first';
  end if;
  n := stay.anonymise_staff(p_account, array[p_staff]);
  perform stay.audit(p_account, 'staff_erased', null, jsonb_build_object('staff', n));
  return n;
end $$;

do $g$
declare f text;
begin
  foreach f in array array['stay.keep_anonymised()','stay.legacy_kept(jsonb)','stay.anonymise_bookings(uuid,text[])',
                           'stay.anonymise_staff(uuid,text[])','stay.retention_run()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['stay.erase_guest(uuid,text[])','stay.erase_staff(uuid,text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function stay.retention_run() to service_role';
  end if;
end $g$;

-- Every phone must drop an anonymised booking's ID photo: only v83 knows to.
do $v$ begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'app_status' and column_name = 'model') then
    update public.app_status set min_version = greatest(min_version, 83) where id = 1 and model = 'stay';
  end if;
end $v$;

select 'keeping guest details (18-retention.sql)' as "check",
       case when to_regprocedure('stay.retention_run()') is not null
                 and exists (select 1 from pg_trigger where tgname = 'a_keep_anonymised' and tgrelid = 'stay.bookings'::regclass)
            then 'ok' else 'PROBLEM — run this script again' end as result;

-- No function in `stay` may be executed by PUBLIC or anon (v80; see 02).
do $np$ begin perform stay.no_public_execute(); end $np$;
