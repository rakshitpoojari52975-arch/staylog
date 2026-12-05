-- ═════════════════════════════════════════════════════════════════════════════
-- DO NOT RUN — superseded on 28 Oct 2026 by purge-private.sql (the column left the cloud); today stay.properties.signature.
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
-- StayLog · the signature that goes on receipts
--
-- It belongs here rather than in app.js. The app's repository is public, and a
-- signature committed into it is a signature anybody can lift and put on a
-- document of their own. Stored as property data it is covered by the policies
-- already on this table — owner only — and never appears in anything uploaded
-- to GitHub.
--
-- The house help cannot reach it. She reads nothing from base tables; the two
-- SECURITY DEFINER functions she calls return a fixed column list that includes
-- the property NAME and nothing else, so adding a column here cannot widen what
-- she sees.
--
-- Run once in the Supabase SQL editor.
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.properties add column if not exists signature text;
alter table public.properties add column if not exists signature_ratio numeric;

comment on column public.properties.signature is
  'Transparent PNG as a data URI, trimmed to the ink by the app. Owner only.';
comment on column public.properties.signature_ratio is
  'Height divided by width of that image, so the receipt can place it without loading it first.';

-- Confirm it is set, without printing the whole image back at you:
--   select name,
--          signature is not null and signature <> '' as has_signature,
--          length(signature) as bytes
--     from public.properties where deleted_at is null;
