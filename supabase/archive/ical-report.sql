-- ═════════════════════════════════════════════════════════════════════════════
-- DO NOT RUN — superseded on 5 Dec 2026 by supabase/stay/report-ical.sql (the old model's
-- report; the old tables are read-only since the switch-over). Kept for a
-- rollback, and for the tests that rebuild an old database.
-- ═════════════════════════════════════════════════════════════════════════════
do $guard$ begin
  -- Reads the old tables. Refuses once StayLog is on the new system, where they
  -- no longer change: use supabase/stay/report-*.sql instead.
  -- (read dynamically: a database before app_status has no such table)
  if to_regclass('public.app_status') is not null
     and exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'app_status' and column_name = 'model')
     and (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.app_status where model = ''stay''', false, true, '')))[1]::text <> '0' then
    raise exception 'This report reads the old tables. StayLog has moved to the new system: run supabase/stay/report-attendance.sql or report-ical.sql.';
  end if;
end $guard$;

-- StayLog · every booking that came from the calendar import
-- ─────────────────────────────────────────────────────────────────────────────
-- Paste into the Supabase SQL editor to compare against Airbnb and the
-- Booking.com extranet. Read-only; changes nothing.
--
-- One row per booking, in date order:
--   how            imported — created from a feed ("Airbnb guest" until named)
--                  matched  — a booking you already had, which a feed also lists
--   feeds          which feeds list it now; "(gone)" = no longer in that feed
--   in_no_feed     no feed lists it any more: check whether it was cancelled
-- Bookings you deleted are left out. Guest names, sources and amounts are not
-- in the cloud (they stay on the phone): match on property and dates.
-- Only what this phone has synced is here: an imported stay appears after the
-- phone's next sync, not straight after the fetch.
-- ─────────────────────────────────────────────────────────────────────────────

select
  b.check_in,
  b.check_out,
  b.check_out - b.check_in                                    as nights,
  p.name                                                      as property,
  b.status,
  case when b.id like 'ics\_%' then 'imported' else 'matched' end as how,
  string_agg(e.platform || case when e.gone_at is not null then ' (gone)' else '' end,
             ', ' order by e.platform)                        as feeds,
  bool_and(e.gone_at is not null)                             as in_no_feed,
  b.id                                                        as booking_id
from public.bookings b
join public.ical_events e
  on e.imported_booking_id = b.id and e.owner_id = b.owner_id
left join public.properties p
  on p.id = b.property_id
where b.deleted_at is null
group by b.id, p.name
order by b.check_in, property;
