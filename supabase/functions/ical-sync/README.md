# ical-sync — the calendar import (since v82: the new model)

Reads each property's Booking.com and Airbnb calendar export links and makes
the bookings on the server, in `stay`, with the phone's own rules (`planIcal`,
copied word for word from `cloud.js`; `tests/test_ical_server.js` fails if the
two ever differ). A stay reaches every phone — the owner's and managers' —
whether or not any is open. New reservations are handed to `notify` for a
"New booking" push.

The function reads `public.app_status.model` on every request. In the old
model (after a rollback) it records events only and the phone imports, as
before the switch. **If the model cannot be read it does nothing** and
answers 503 (v80: it never guesses).

## Setup (done; for a new project)

1. SQL: the `stay` scripts in order (`supabase/README.md`), including
   `stay/09-calendar.sql` (`stay.ical_runs`) — the function needs it.
2. Edge Functions → Deploy a new function → name it exactly `ical-sync` →
   paste `index.ts` → Deploy → **Verify JWT off** (it checks its callers
   itself: the cron secret, or a signed-in owner for Import now).
3. Secrets: `ICAL_CRON_SECRET` (a long random value); `PUSH_CRON_SECRET` (set
   for notify) lets it hand new stays to notify; `FINGERPRINT_PEPPER` (billing)
   lets it note an Airbnb listing seen on another account.
4. Cron: `*/30 * * * *`, POST to `ical-sync`, header `x-cron-secret` =
   `ICAL_CRON_SECRET`.
5. In the app: ⋯ → Cloud sync → Calendar import: one link per platform per
   property (the owner only; links are secrets and are stored encrypted).
   - Booking.com: extranet → Rates & Availability → Sync calendars → export
   - Airbnb: Calendar → Availability → Connect to another calendar → export

## What a run does

- Accounts whose plan has ended are skipped (`accounts_can_write`), logged.
- Feeds are read 5 at a time, oldest first; none is started after 45 seconds
  (the rest go first next time); at most 20 per account per run.
- Each account is planned and written on its own: one failing never stops
  the others; its error goes on its run record (`stay.ical_runs`) and in the
  log. A call made for every account failing (`accounts_can_write`, the run
  records) stops the whole run, logged, and nothing is written.
- New stays are inserted only if their id is free; moves and flags are
  written only on the version they were planned from, so an edit made on a
  phone meanwhile wins and the next run plans again.
- **Import now** (the app) works once in 5 minutes per account.

## What it can and cannot know

- Booking.com's feed has dates only ("CLOSED - Not available"): no name, no
  amount, and no difference between a guest and dates closed by hand. Each
  becomes a "Booking.com guest" booking to fill in; a closure is cancelled
  (bookings are never deleted) and stays cancelled.
- Airbnb's feed says "Reserved" for guests and "Not available" for blocks.
  **Blocks never become bookings** (Rakshit's decision: most are Booking.com
  stays seen from Airbnb's side).
- The two calendars are connected, so each feed echoes the other's stays:
  matched by property and exact dates, linked to the one booking, never
  doubled. A stay typed in by hand is linked the same way.
- An event that leaves its feed flags its booking "No longer on …,
  cancelled?" — never cancelled automatically. A feed that suddenly comes
  back empty flags nothing.
- Platforms refresh their feeds on their own schedule, sometimes hours late.

## Checking it works

- In the app: Cloud sync → Calendar sync shows each link's last read, what it
  held, Added / Updated / Removed, or why the last read failed.
- `supabase/stay/report-ical.sql` lists every booking a feed accounts for.
- Edge Functions → ical-sync → Logs: each run. A 401 = the cron header and
  `ICAL_CRON_SECRET` differ; a 503 = `public.app_status` could not be read.
