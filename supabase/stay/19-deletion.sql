-- ─────────────────────────────────────────────────────────────────────────────
-- StayLog — v84 (Stage 5b): deleting accounts. After 18-retention.sql. Safe
-- to run twice. Changes no stored data by itself and deletes nothing: for the
-- first year every deletion waits for the platform admin's confirmation
-- (Rakshit's decision, 12 Dec 2026).
--
--   When an account is due:
--     · expired or cancelled for 180 days (inactive_since, set by the billing
--       sweep since v74) — reminders at 150 and 173 days (notify);
--     · or 30 days after its owner asked (request_deletion; cancel any time
--       before it happens).
--   stay.deletion_state(acct)      members: when, why, held, confirmed
--   stay.request_deletion(acct, code) / cancel_deletion(acct)   the owner
--   stay.deletion_queue()          the platform admin: due within 7 days
--   stay.hold_deletion(acct, days) / confirm_deletion(acct, code)   the admin;
--                                  in the admin audit
--   stay.delete_confirmed()        the daily sweep (server's key): deletes
--                                  every confirmed account's data
--   What a deletion removes: every business row (properties, bookings,
--   expenses, staff, loans, repayments, marks, receipt series), members and
--   their properties, invites, calendar links and events, devices, the inbox,
--   choices, sync records, encrypted backups, support grants; the staff logins
--   and every member login that belongs to no other account are queued for
--   deletion from Auth (stay.auth_deletions, 18). What it keeps: invoices and
--   billing events (tax records), trial fingerprints, the activity log (until
--   it ages out after a year), the admin audit, and the account row itself
--   with its name cleared — invoices point at it, and its code stays reserved
--   so staff addresses can never collide.
--   **Plan owner (Raaya Vasyam) can never be deleted**: every function
--   refuses it, and the deletion itself checks again.
-- ─────────────────────────────────────────────────────────────────────────────

alter table stay.accounts add column if not exists deletion_requested_at timestamptz;
alter table stay.accounts add column if not exists deletion_requested_by uuid;
alter table stay.accounts add column if not exists deletion_held_until timestamptz;
alter table stay.accounts add column if not exists deletion_confirmed_at timestamptz;
alter table stay.accounts add column if not exists deletion_confirmed_by uuid;
alter table stay.accounts add column if not exists deleted_at timestamptz;

-- When an account is due for deletion, and why (null: not due). Plan owner
-- and accounts already deleted: never.
create or replace function stay.deletion_due(p_account uuid) returns jsonb
language plpgsql security definer set search_path = stay, pg_temp stable as $$
declare a stay.accounts; r timestamptz; i timestamptz;
begin
  select * into a from stay.accounts where id = p_account;
  if not found or a.plan = 'owner' or a.deleted_at is not null then return null; end if;
  r := a.deletion_requested_at + interval '30 days';
  i := case when a.inactive_since is not null and not stay.account_can_write(a.id) then a.inactive_since + interval '180 days' end;
  if r is null and i is null then return null; end if;
  if i is null or (r is not null and r <= i) then return jsonb_build_object('at', r, 'reason', 'requested'); end if;
  return jsonb_build_object('at', i, 'reason', 'inactive');
end $$;

-- What the app shows: members of the account.
create or replace function stay.deletion_state(p_account uuid) returns jsonb
language plpgsql security definer set search_path = stay, pg_temp stable as $$
declare a stay.accounts; d jsonb;
begin
  if not stay.is_member(p_account) then return null; end if;
  select * into a from stay.accounts where id = p_account;
  d := stay.deletion_due(p_account);
  return jsonb_build_object(
    'can_request', a.plan <> 'owner' and stay.is_owner(p_account),
    'requested_at', a.deletion_requested_at,
    'due_at', d ->> 'at', 'reason', d ->> 'reason',
    'days_left', case when d is not null then greatest(0, ceil(extract(epoch from ((d ->> 'at')::timestamptz - now())) / 86400))::int end,
    'inactive_since', a.inactive_since);
end $$;

-- The owner asks: typed confirmation (the account code, as the app shows it).
create or replace function stay.request_deletion(p_account uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare a stay.accounts;
begin
  if not stay.is_owner(p_account) then raise exception 'Only the owner can delete the account' using errcode = '42501'; end if;
  select * into a from stay.accounts where id = p_account for update;
  if a.plan = 'owner' then raise exception 'This account cannot be deleted'; end if;
  if lower(trim(coalesce(p_code, ''))) <> a.code then raise exception 'Type the account code to confirm'; end if;
  perform set_config('stay.guard', 'off', true);
  update stay.accounts set deletion_requested_at = coalesce(deletion_requested_at, now()), deletion_requested_by = coalesce(deletion_requested_by, auth.uid())
   where id = p_account;
  perform set_config('stay.guard', 'on', true);
  perform stay.audit(p_account, 'deletion_requested', null, '{}'::jsonb);
  return stay.deletion_state(p_account);
end $$;

create or replace function stay.cancel_deletion(p_account uuid) returns jsonb
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
begin
  if not stay.is_owner(p_account) then raise exception 'Only the owner can cancel it' using errcode = '42501'; end if;
  perform set_config('stay.guard', 'off', true);
  update stay.accounts set deletion_requested_at = null, deletion_requested_by = null, deletion_confirmed_at = null, deletion_confirmed_by = null
   where id = p_account and deleted_at is null;
  perform set_config('stay.guard', 'on', true);
  perform stay.audit(p_account, 'deletion_cancelled', null, '{}'::jsonb);
  return stay.deletion_state(p_account);
end $$;

-- ── The platform admin's hold list ───────────────────────────────────────────
-- Accounts due within 7 days (or overdue), held ones included. No guest data.
create or replace function stay.deletion_queue() returns jsonb
language plpgsql security definer set search_path = stay, pg_temp stable as $$
begin
  if not stay.is_platform_admin() then raise exception 'Platform admins only' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', a.id, 'name', a.name, 'code', a.code, 'plan', a.plan, 'status', a.status,
      'due_at', d ->> 'at', 'reason', d ->> 'reason', 'requested_at', a.deletion_requested_at,
      'inactive_since', a.inactive_since, 'held_until', a.deletion_held_until, 'confirmed_at', a.deletion_confirmed_at,
      'owner', coalesce(a.owner_name, (select m.display_name from stay.members m where m.account_id = a.id and m.role = 'owner' and m.active limit 1)))
      order by (d ->> 'at'))
    from stay.accounts a cross join lateral (select stay.deletion_due(a.id) d) x
    where x.d is not null and (x.d ->> 'at')::timestamptz <= now() + interval '7 days'), '[]'::jsonb);
end $$;

create or replace function stay.hold_deletion(p_account uuid, p_days integer default 30) returns jsonb
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
begin
  if not stay.is_platform_admin() then raise exception 'Platform admins only' using errcode = '42501'; end if;
  if p_days is null or p_days < 1 or p_days > 90 then raise exception 'Between 1 and 90 days'; end if;
  perform set_config('stay.guard', 'off', true);
  update stay.accounts set deletion_held_until = now() + make_interval(days => p_days), deletion_confirmed_at = null, deletion_confirmed_by = null
   where id = p_account and deleted_at is null;
  perform set_config('stay.guard', 'on', true);
  perform stay.admin_log(p_account, 'deletion_held', jsonb_build_object('days', p_days));
  return stay.deletion_queue();
end $$;

-- "Delete now": only an account that is due within 7 days, typed by its code.
-- The daily sweep carries it out; until then a Hold undoes it.
create or replace function stay.confirm_deletion(p_account uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare a stay.accounts; d jsonb;
begin
  if not stay.is_platform_admin() then raise exception 'Platform admins only' using errcode = '42501'; end if;
  select * into a from stay.accounts where id = p_account for update;
  if not found or a.deleted_at is not null then raise exception 'No such account'; end if;
  if a.plan = 'owner' then raise exception 'This account cannot be deleted'; end if;
  d := stay.deletion_due(p_account);
  if d is null or (d ->> 'at')::timestamptz > now() + interval '7 days' then raise exception 'This account is not due for deletion'; end if;
  if lower(trim(coalesce(p_code, ''))) <> a.code then raise exception 'Type the account code to confirm'; end if;
  perform set_config('stay.guard', 'off', true);
  update stay.accounts set deletion_confirmed_at = now(), deletion_confirmed_by = auth.uid(), deletion_held_until = null where id = p_account;
  perform set_config('stay.guard', 'on', true);
  perform stay.admin_log(p_account, 'deletion_confirmed', jsonb_build_object('reason', d ->> 'reason', 'due_at', d ->> 'at'));
  return stay.deletion_queue();
end $$;

-- ── The deletion itself (the daily sweep) ────────────────────────────────────
create or replace function stay.delete_account_data(p_account uuid) returns jsonb
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare a stay.accounts; t text; n integer; out jsonb := '{}'::jsonb;
begin
  select * into a from stay.accounts where id = p_account for update;
  if not found or a.deleted_at is not null then return null; end if;
  if a.plan = 'owner' then raise exception 'Plan owner can never be deleted'; end if;
  perform set_config('stay.guard', 'off', true);
  perform set_config('stay.importing', 'on', true);          -- no mark or re-pricing triggers while rows go
  -- logins that leave with it: its staff, and members who belong to no other account
  insert into stay.auth_deletions (user_id, account_id, reason)
  select user_id, p_account, 'account deleted' from stay.staff_logins where account_id = p_account
  union
  select m.user_id, p_account, 'account deleted' from stay.members m
   where m.account_id = p_account
     and not exists (select 1 from stay.members o where o.user_id = m.user_id and o.account_id <> p_account)
     and not exists (select 1 from stay.staff_logins s where s.user_id = m.user_id and s.account_id <> p_account)
     and not exists (select 1 from stay.platform_admins pa where pa.user_id = m.user_id)
  on conflict (user_id) do nothing;
  -- children before parents (the foreign keys)
  foreach t in array array['push_log','push_subscriptions','notification_prefs','sync_status','backups','ical_events','ical_feeds',
                           'ical_runs','invites','support_grants','receipt_series','loan_repayments','expenses','attendance',
                           'utensil_marks','loans','bookings','staff_logins','staff_properties','member_properties','members',
                           'staff','properties'] loop
    if to_regclass('stay.' || t) is null then continue; end if;
    execute format('delete from stay.%I where account_id = $1', t) using p_account;
    get diagnostics n = row_count;
    if n > 0 then out := out || jsonb_build_object(t, n); end if;
  end loop;
  update stay.accounts set name = 'Deleted account', owner_name = null, gstin = null, deleted_at = now()
   where id = p_account;
  perform set_config('stay.importing', 'off', true);
  perform set_config('stay.guard', 'on', true);
  insert into stay.audit_log (account_id, actor, actor_kind, action, detail)
  values (p_account, auth.uid(), 'system', 'account_deleted', jsonb_build_object('rows', out));
  return out;
end $$;

create or replace function stay.delete_confirmed() returns jsonb
language plpgsql security definer set search_path = stay, pg_temp volatile as $$
declare a record; done jsonb := '[]'::jsonb;
begin
  for a in select id from stay.accounts
            where deletion_confirmed_at is not null and deleted_at is null and plan is distinct from 'owner'
              and (deletion_held_until is null or deletion_held_until < now())
            order by deletion_confirmed_at loop
    done := done || jsonb_build_object('account', a.id, 'rows', stay.delete_account_data(a.id));
  end loop;
  return jsonb_build_object('deleted', done);
end $$;

do $g$
declare f text;
begin
  foreach f in array array['stay.deletion_due(uuid)','stay.delete_account_data(uuid)','stay.delete_confirmed()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['stay.deletion_state(uuid)','stay.request_deletion(uuid,text)','stay.cancel_deletion(uuid)',
                           'stay.deletion_queue()','stay.hold_deletion(uuid,integer)','stay.confirm_deletion(uuid,text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function stay.delete_confirmed() to service_role';
  end if;
end $g$;

select 'deleting accounts (19-deletion.sql)' as "check",
       case when to_regprocedure('stay.delete_confirmed()') is not null then 'ok' else 'PROBLEM — run this script again' end as result;

-- No function in `stay` may be executed by PUBLIC or anon (v80; see 02).
do $np$ begin perform stay.no_public_execute(); end $np$;
