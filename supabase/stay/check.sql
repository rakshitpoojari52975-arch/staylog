-- ─────────────────────────────────────────────────────────────────────────────
-- StayLog — check the new `stay` schema. Read-only: changes nothing.
-- Run after 01 → 02 → … → 17, in order. Every row should say "ok"; anything
-- else names what to fix (usually: run the scripts again, in order). The
-- 16-encryption row needs Supabase Vault, which only the real project has.
-- ─────────────────────────────────────────────────────────────────────────────
with expected(t) as (values
  ('accounts'),('platform_admins'),('members'),('member_properties'),('staff_logins'),('invites'),
  ('properties'),('bookings'),('staff'),('staff_properties'),('expenses'),('loans'),('loan_repayments'),
  ('attendance'),('utensil_marks'),('receipt_series'),('ical_feeds'),('ical_events'),
  ('push_subscriptions'),('notification_prefs'),('push_log'),('sync_status'),('backups')),
allowed_delete(t) as (values ('member_properties'),('staff_properties'),('push_subscriptions'),('backups'),('ical_feeds')),
checks as (
  -- 1. every table exists, with row-level security on and at least one policy
  select 'table ' || e.t as "check",
         case when c.oid is null then 'MISSING — run 01-schema.sql'
              when not c.relrowsecurity then 'row-level security OFF — run 03-access.sql'
              when not exists (select 1 from pg_policies p where p.schemaname = 'stay' and p.tablename = e.t) then 'no policy — run 03-access.sql'
              else 'ok' end as result
  from expected e
  left join pg_class c on c.relname = e.t and c.relnamespace = 'stay'::regnamespace
  union all
  -- 2. anon has nothing; signed-in users have no TRUNCATE, and DELETE only on links and devices
  select 'grants on ' || g.table_name || ' to ' || g.grantee,
         'PROBLEM: ' || string_agg(g.privilege_type, ', ') || ' — run 03-access.sql'
  from information_schema.role_table_grants g
  where g.table_schema = 'stay' and g.grantee in ('anon','authenticated','PUBLIC')
    and (g.grantee <> 'authenticated' or g.privilege_type in ('TRUNCATE','REFERENCES','TRIGGER')
         or (g.privilege_type = 'DELETE' and g.table_name not in (select t from allowed_delete)))
  group by g.table_name, g.grantee
  union all
  -- 3. every foreign key between stay tables starts with account_id
  select 'foreign key ' || con.conname,
         case when (select attname from pg_attribute where attrelid = con.conrelid and attnum = con.conkey[1]) = 'account_id'
              then 'ok' else 'PROBLEM: not composite on account_id' end
  from pg_constraint con
  where con.contype = 'f' and con.connamespace = 'stay'::regnamespace
    and con.confrelid in (select oid from pg_class where relnamespace = 'stay'::regnamespace and relname <> 'accounts')
  union all
  -- 4. the functions the app and her page will call
  select 'function ' || f, case when to_regprocedure(f) is null then 'MISSING — run 02-functions.sql' else 'ok' end
  from unnest(array['stay.apply_change(text,jsonb,integer)','stay.issue_receipt(uuid,text)','stay.balance_due(stay.bookings)',
                    'stay.staff_calendar()','stay.staff_standing()','stay.staff_mark_today()','stay.staff_unmark_today()',
                    'stay.staff_mark_utensils_today()','stay.staff_unmark_utensils_today()','stay.process_pending(uuid)',
                    'stay.reprice_wages(uuid)','stay.create_account(text,text,text)']) f
  union all
  -- 5. a platform admin exists (you, from public.owners)
  select 'platform admin', case when exists (select 1 from stay.platform_admins) then 'ok'
                                else 'none — is your user id in public.owners?' end
  union all
  -- 6. phase 2: a loan need not belong to a staff member
  select 'loans without a staff member (04-phase2.sql)',
         case when (select is_nullable from information_schema.columns
                    where table_schema = 'stay' and table_name = 'loans' and column_name = 'staff_id') = 'YES'
              then 'ok' else 'not yet — run 04-phase2.sql' end
  union all
  -- 8. phase 5: staff "Works at" and her page's profile
  select 'staff Works at and her profile (07-staff.sql)',
         case when exists (select 1 from information_schema.columns where table_schema = 'stay' and table_name = 'staff' and column_name = 'works_at')
                   and to_regprocedure('public.staff_profile()') is not null
              then 'ok' else 'not yet — run 07-staff.sql' end
  union all
  -- 9. phase 6: the team
  select 'the team: invites, my_access, team() (08-team.sql)',
         case when to_regprocedure('stay.team(uuid)') is not null and to_regprocedure('stay.my_access(uuid)') is not null
              then 'ok' else 'not yet — run 08-team.sql' end
  union all
  -- 10. phase 7: the calendar import on the server
  select 'calendar import on the server (09-calendar.sql)',
         case when to_regclass('stay.ical_runs') is not null then 'ok' else 'not yet — run 09-calendar.sql' end
  union all
  -- 11. phase 9: onboarding new accounts
  select 'platform invites and account settings (10-onboarding.sql)',
         case when to_regclass('stay.platform_invites') is not null
                   and to_regprocedure('stay.open_account(text,uuid,text,text,text,text,text)') is not null
              then 'ok' else 'not yet — run 10-onboarding.sql' end
  union all
  -- 12. stage 1 of billing and data protection: legal pages and acceptances
  select 'legal pages and acceptances (11-legal.sql)',
         case when to_regclass('stay.legal_acceptances') is not null and to_regprocedure('public.staff_notice()') is not null
              then 'ok' else 'not yet — run 11-legal.sql' end
  union all
  -- 13. stage 2: plans, the trial and read-only accounts
  select 'plans and read-only accounts (12-plans.sql)',
         case when to_regprocedure('stay.account_can_write(uuid)') is not null
                   and (select count(*) from pg_trigger where tgname = 'a_guard_write' and not tgisinternal) >= 15
              then 'ok' else 'not yet — run 12-plans.sql' end
  union all
  select 'plan of the account moved in from the old app',
         -- read through to_jsonb, so this row works before 12 has added the column
         case when not exists (select 1 from stay.accounts a where to_jsonb(a) ->> 'migrated_from' is not null)
                or not exists (select 1 from information_schema.columns where table_schema = 'stay' and table_name = 'accounts' and column_name = 'plan')
              then 'ok (none, or 12 not run)'
              when (select bool_and(to_jsonb(a) ->> 'plan' = 'owner') from stay.accounts a where to_jsonb(a) ->> 'migrated_from' is not null) then 'ok'
              else 'PROBLEM: not on plan owner' end
  union all
  -- 14. stage 3: billing with Razorpay
  select 'billing: plans, events, invoices (13-billing.sql)',
         case when to_regclass('stay.billing_events') is not null and to_regprocedure('stay.billing_record(text,jsonb)') is not null
                   and exists (select 1 from pg_trigger where tgname = 'append_only' and tgrelid = to_regclass('stay.billing_events'))
                   and exists (select 1 from pg_trigger where tgname = 'append_only' and tgrelid = to_regclass('stay.invoices'))
              then 'ok' else 'not yet — run 13-billing.sql' end
  union all
  select 'billing never on the account moved in from the old app',
         case when to_regclass('stay.billing_events') is null then 'ok (13 not run)'
              when exists (select 1 from stay.accounts a where to_jsonb(a) ->> 'migrated_from' is not null
                           and (to_jsonb(a) ->> 'razorpay_subscription_id' is not null or to_jsonb(a) ->> 'plan' <> 'owner'))
              then 'PROBLEM: it has a subscription or another plan' else 'ok' end
  union all
  -- 15. v76: her paydays on her page
  select 'her paydays on her page (14-paid-on.sql)',
         case when to_regprocedure('stay.staff_standing()') is not null
                   and position('paydays' in pg_get_functiondef(to_regprocedure('stay.staff_standing()'))) > 0
              then 'ok' else 'not yet — run 02-functions.sql again (it holds this since v80)' end
  union all
  -- 16. stage 4: Aadhaar last 4, the audit log, support access
  select 'Aadhaar last 4, audit log, support access (15-privacy.sql)',
         case when to_regclass('stay.audit_log') is not null and to_regclass('stay.support_grants') is not null
                   and exists (select 1 from pg_trigger where tgname = 'b_mask_ids' and tgrelid = to_regclass('stay.bookings'))
              then 'ok' else 'not yet — run 15-privacy.sql' end
  union all
  -- 17. stage 4b: encrypted columns (16-encryption.sql); started separately
  select 'encrypted columns ready (16-encryption.sql)',
         case when to_regprocedure('stay.open_rows(text,jsonb)') is not null
                   and exists (select 1 from pg_trigger where tgname = 'c_seal' and tgrelid = to_regclass('stay.properties'))
              then 'ok' else 'not yet — run 16-encryption.sql' end
  union all
  -- 18. v79: the UPI details encrypted too (since v80 in 16's one list)
  select 'UPI details encrypted too (17-upi.sql)',
         case when position('upi_qr' in coalesce(pg_get_functiondef(to_regprocedure('stay.sealed_columns(text)')), '')) > 0
                   and exists (select 1 from information_schema.columns where table_schema = 'stay' and table_name = 'properties' and column_name = 'upi_qr_enc')
              then 'ok' else 'not yet — run 16-encryption.sql, then 17-upi.sql' end
  union all
  -- 19. v80: nobody runs a `stay` function by default; each script's grants by name
  select 'no function open to everyone (02-functions.sql, v80)',
         case when to_regprocedure('stay.no_public_execute()') is null then 'not yet — run 02-functions.sql'
              when exists (select 1 from pg_proc p where p.pronamespace = 'stay'::regnamespace
                             and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                          where a.grantee = 0 or a.grantee = to_regrole('anon')))
              then 'PROBLEM — run 02-functions.sql to 17-upi.sql again, in order' else 'ok' end
  union all
  -- 20. v83: keeping guest details for a set time; a guest's request
  select 'keeping guest details (18-retention.sql)',
         case when to_regprocedure('stay.retention_run()') is not null
                   and to_regprocedure('stay.erase_guest(uuid,text[])') is not null
                   and exists (select 1 from pg_trigger where tgname = 'a_keep_anonymised' and tgrelid = to_regclass('stay.bookings'))
              then 'ok' else 'not yet — run 18-retention.sql' end
  union all
  -- 21. v84: deleting accounts (always confirmed by the platform admin)
  select 'deleting accounts (19-deletion.sql)',
         case when to_regprocedure('stay.delete_confirmed()') is not null and to_regprocedure('stay.deletion_queue()') is not null
              then 'ok' else 'not yet — run 19-deletion.sql' end
  union all
  -- 7. the old app's tables: kept (for a rollback, until phase 10), and
  --    read-only for the app since the switch-over (stay.cutover)
  select 'old table public.' || t,
         case when to_regclass('public.' || t) is null then 'not found'
              when old.model is distinct from 'stay' then 'ok (in use: the old model)'
              when to_regrole('authenticated') is not null
                   and has_table_privilege('authenticated', 'public.' || t, 'INSERT') then 'PROBLEM — the app can write it again: were the old scripts re-run? see supabase/README.md'
              else 'ok (read-only since the switch-over)' end
  from unnest(array['properties','bookings','expenses','staff','loans','loan_repayments','attendance']) t
  cross join (select case when to_regclass('public.app_status') is not null
                           and exists (select 1 from information_schema.columns
                                        where table_schema = 'public' and table_name = 'app_status' and column_name = 'model')
                          then (xpath('/row/model/text()', query_to_xml('select model from public.app_status where id = 1', false, true, '')))[1]::text
                     end as model) old
)
select * from checks order by (result like 'ok%'), "check";
