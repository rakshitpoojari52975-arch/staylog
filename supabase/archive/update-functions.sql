-- ═════════════════════════════════════════════════════════════════════════════
-- DO NOT RUN — superseded on 11 Oct 2026 by attendance.sql (then supabase/stay/02-functions.sql, 15 Nov 2026).
-- Kept for the record, and for the tests that rebuild an old database.
-- It refuses to run once StayLog is on the new system.
-- ═════════════════════════════════════════════════════════════════════════════
do $guard$ begin
  -- Refuses once StayLog has moved to the new system (public.app_status.model
  -- = 'stay'): it would put old definitions back over the live ones.
  -- (read dynamically: a database before app_status has no such table)
  if to_regclass('public.app_status') is not null
     and exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'app_status' and column_name = 'model')
     and (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.app_status where model = ''stay''', false, true, '')))[1]::text <> '0' then
    raise exception 'Do not run this script: StayLog has moved to the new system (supabase/stay). See supabase/README.md.';
  end if;
end $guard$;

-- StayLog · function update
--
-- Run this whole file in the Supabase SQL editor. It replaces two functions
-- and touches no data, so it is safe on a live project.
--
--   · wages now come from the expense records rather than a salary figure
--   · the calendar is limited to the next 15 days
--   · both use IST dates rather than the server's UTC
--
-- The calendar function loses its argument, so the old version is dropped
-- first — otherwise both signatures would exist and the page would keep
-- calling the old one.

drop function if exists public.staff_calendar(date);

create or replace function public.staff_calendar()
returns table (
  check_in  date,
  check_out date,
  guests    integer,
  status    text,
  property  text
)
language sql security definer set search_path = public stable as $$
  -- The next fortnight only: what she needs to plan around, and no more of
  -- the owner's forward book than that. Dates are taken in IST rather than
  -- the server's UTC, so the window does not shift before dawn.
  with today as (select (now() at time zone 'Asia/Kolkata')::date as d)
  select b.check_in, b.check_out, b.guests, b.status, p.name
  from public.staff_access a
  join public.bookings b  on b.owner_id = a.owner_id
  left join public.properties p on p.id = b.property_id and p.owner_id = b.owner_id
  cross join today t
  where a.user_id = auth.uid()
    and a.active
    and b.deleted_at is null
    and b.status <> 'cancelled'
    and b.check_out >  t.d                       -- still running or yet to start
    and b.check_in  <= t.d + 15                  -- begins within the window
  order by b.check_in;
$$;

create or replace function public.staff_standing()
returns jsonb
language sql security definer set search_path = public stable as $$
  with me as (
    select a.display_name, s.id as staff_id
    from public.staff_access a
    join public.staff s on s.id = a.staff_id and s.deleted_at is null
    where a.user_id = auth.uid() and a.active
  ),
  -- Every expense booked against her IS a wage payment; the app only sets
  -- staff_id on a staff payout. amount is the cash she receives, after any
  -- loan instalment has come off; loan_deduction is what went to the loan.
  wages as (
    select e.* from public.expenses e
    join me on e.staff_id = me.staff_id
    where e.deleted_at is null
  )
  select jsonb_build_object(
    'name', me.display_name,
    'pending', jsonb_build_object(
      'amount', coalesce((select sum(amount) from wages where not paid), 0),
      'count',  (select count(*) from wages where not paid),
      'oldest', (select min(date) from wages where not paid)
    ),
    'this_month', jsonb_build_object(
      'amount',   coalesce((select sum(amount) from wages
                            where date >= date_trunc('month', (now() at time zone 'Asia/Kolkata')::date)), 0),
      'deducted', coalesce((select sum(loan_deduction) from wages
                            where date >= date_trunc('month', (now() at time zone 'Asia/Kolkata')::date)), 0)
    ),
    'overall', jsonb_build_object(
      'paid',     coalesce((select sum(amount) from wages where paid), 0),
      'deducted', coalesce((select sum(loan_deduction) from wages where paid), 0)
    ),
    'last_payout', (select jsonb_build_object('date', date, 'amount', amount)
                    from wages where paid order by date desc limit 1),
    'loans', coalesce((
      select jsonb_agg(jsonb_build_object(
               'principal',    l.principal,
               'instalment',   l.installment_amount,
               'disbursed_on', l.disbursed_on,
               'first_due',    l.first_due_date,
               'status',       l.status,
               'repaid',       coalesce((
                   select sum(r.amount) from public.loan_repayments r
                   where r.loan_id = l.id and r.deleted_at is null), 0)
             ) order by l.disbursed_on desc)
      from public.loans l
      where l.staff_id = me.staff_id and l.deleted_at is null
    ), '[]'::jsonb)
  )
  from me;
$$;

revoke all on function public.staff_calendar() from public, anon;
revoke all on function public.staff_standing()    from public, anon;
grant execute on function public.staff_calendar() to authenticated;
grant execute on function public.staff_standing()     to authenticated;


revoke all on function public.staff_calendar() from public, anon;
revoke all on function public.staff_standing()  from public, anon;
grant execute on function public.staff_calendar() to authenticated;
grant execute on function public.staff_standing()  to authenticated;
