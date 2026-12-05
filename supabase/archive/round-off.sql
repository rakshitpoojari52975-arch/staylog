-- ═════════════════════════════════════════════════════════════════════════════
-- DO NOT RUN — superseded on 28 Oct 2026 by purge-private.sql (the column left the cloud); today stay.bookings.round_off.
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

-- ─────────────────────────────────────────────────────────────────────────────
-- StayLog · Round off on bookings
--
-- For guests who pay us directly (Direct and Booking.com): the rupees settled
-- without being paid. Signed: positive = what we let go (₹4,632.47 billed,
-- ₹4,630 taken → 2.47), negative = what the guest paid over (₹4,995 billed,
-- ₹5,000 taken → −5.00). Always 0 for Airbnb and other platforms, which
-- collect payment themselves.
--
--   balance = total_amount − paid − round_off      (the app's balanceDue)
--   revenue = total_amount − round_off             (= the money received)
--
-- Until this has run, the app keeps round offs on the phone, syncs without
-- them, and Cloud sync names this script. Run in the Supabase SQL editor after
-- setup.sql. Safe to run twice.
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.bookings add column if not exists round_off numeric(12,2) not null default 0;

comment on column public.bookings.round_off is
  'Signed rupees settled without being paid: + let go, − paid over. 0 unless Direct or Booking.com.';
