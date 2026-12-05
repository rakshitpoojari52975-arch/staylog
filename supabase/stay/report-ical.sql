-- ─────────────────────────────────────────────────────────────────────────────
-- StayLog · every booking the calendar import accounts for (the new system)
--
-- Read-only. Paste into the SQL editor to compare against the Airbnb calendar
-- and the Booking.com extranet. Since v82; it replaces the old ical-report.sql
-- (archive/). The import runs on the server (ical-sync), so an imported stay
-- is here as soon as the function has run, whatever the phones are doing.
--
-- One row per booking, by account and date:
--   how          imported — made from a feed ("Airbnb guest" until named)
--                matched  — a booking you already had, which a feed also lists
--   feeds        which feeds list it now; "(gone)" = no longer in that feed
--   in_no_feed   no feed lists it any more: check whether it was cancelled
-- Bookings are never deleted; cancelled ones show their status.
-- ─────────────────────────────────────────────────────────────────────────────

select ac.name                                                        as account,
       b.check_in,
       b.check_out,
       b.check_out - b.check_in                                       as nights,
       p.name                                                         as property,
       b.status,
       b.source,
       case when b.id like 'ics\_%' then 'imported' else 'matched' end as how,
       string_agg(e.platform || case when e.gone_at is not null then ' (gone)' else '' end,
                  ', ' order by e.platform)                           as feeds,
       bool_and(e.gone_at is not null)                                as in_no_feed,
       b.id                                                           as booking_id
from stay.bookings b
join stay.accounts ac on ac.id = b.account_id
join stay.ical_events e on e.account_id = b.account_id and e.imported_booking_id = b.id
left join stay.properties p on p.account_id = b.account_id and p.id = b.property_id
group by ac.name, b.account_id, b.id, p.name
order by ac.name, b.check_in, property;
