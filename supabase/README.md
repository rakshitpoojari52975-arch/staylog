# Supabase — what lives here (since v82)

StayLog runs on the **`stay` schema** since the switch-over (15 Nov 2026):
Supabase is the source of truth, each phone keeps a copy and syncs row by
row (`sync.js`). The old `public` tables are **read-only** and kept only for a
rollback until phase 10 (no earlier than mid-February 2027, and only with
Rakshit's written OK). How it got here: `docs/history.md`.

Every script is run by hand in the **SQL editor** and is safe to run twice.

## The `stay` scripts — run order

`stay` must be in Project Settings → **Data API** → **Exposed schemas**.

| # | script | what it holds |
|---|---|---|
| 01 | `stay/01-schema.sql` | every table |
| 02 | `stay/02-functions.sql` | money rules, receipts, `apply_change`, her marks → wage lines, her page, `staff_standing`, `is_owner`, `no_public_execute` |
| 03 | `stay/03-access.sql` | row-level security, grants, the invites policies |
| 04 | `stay/04-phase2.sql` | loans without staff, "changed since" indexes |
| 05 | `stay/05-migrate.sql` | moving in, `stay.cutover`, `app_status.model` |
| 06 | `stay/06-property-texts.sql` | Raaya Vasyam's texts into its properties (only empty fields) |
| 07 | `stay/07-staff.sql` | "Works at", her profile, marking at a property |
| 08 | `stay/08-team.sql` | managers: `my_access`, `team`, invite labels |
| 09 | `stay/09-calendar.sql` | `ical_runs` (the import on the server) |
| 10 | `stay/10-onboarding.sql` | platform invites, `open_account`, account checks |
| 11 | `stay/11-legal.sql` | legal versions, acceptances, her notice |
| 12 | `stay/12-plans.sql` | plans, the trial, the write guard, `public.staff_mark_today_at`, admin |
| 13 | `stay/13-billing.sql` | Razorpay events, invoices, plans and prices |
| 14 | `stay/14-paid-on.sql` | (a note since v80: her paydays live in 02) |
| 15 | `stay/15-privacy.sql` | Aadhaar last 4, the audit log, support access |
| 16 | `stay/16-encryption.sql` | encrypted columns (needs Vault); starting is separate |
| 17 | `stay/17-upi.sql` | encrypts stored UPI details if encryption is on |
| 18 | `stay/18-retention.sql` | guest / staff details anonymised after the account's years; a guest's request; min_version 83 |
| 19 | `stay/19-deletion.sql` | deleting accounts: the 180-day / 30-day clock, the admin's hold list, the deletion itself |
|   | `stay/check.sql` | **run last: every row should say `ok`** |

Re-running any one of them, or all of them in order, changes nothing
(`tests/test_sql_rerun.js` proves it). After changing a script, run it, then
`check.sql`. **A new script must end with**
`do $np$ begin perform stay.no_public_execute(); end $np$;` (no function in
`stay` may be callable by everyone).

**Not in the run order** (run only when told to):
- `stay/rollback-cutover.sql` — back to the old model (see Rollback below).
- `stay/rollback-phase1.sql` — drops `stay` (refuses once an account exists).
- `select stay.start_encryption('start');` / `stop_encryption('decrypt everything');`
  and `select stay.mask_aadhaar('I have a fresh backup');` — one-off runs,
  already done; see `CLAUDE.md`.

**Reports** (read-only, any time):
- `stay/report-attendance.sql` — her marks, what became of each (done / held
  for a missing rate / undone), days per month, did she mark today.
- `stay/report-ical.sql` — every booking a calendar feed accounts for, to
  compare with Airbnb and the Booking.com extranet.

## Never run again

**`archive/`** — superseded; each starts "DO NOT RUN — superseded on … by …"
and refuses once `app_status.model = 'stay'`. Kept for the record and for the
tests that rebuild an old database:
`update-functions.sql`, `update-wages.sql`, `receipts.sql`, `signature.sql`,
`round-off.sql`, `payment-details.sql`, and the old model's reports
`check-attendance.sql`, `why-no-expense.sql`, `ical-report.sql`.

**The old model's scripts, kept for a rollback** (in this folder until phase
10; they refuse to run while the model is `stay`, because they would replace
her page's wrappers): `setup.sql`, `attendance.sql`, `checkout-wage.sql`,
`utensils.sql`. Also done once and never again: `push.sql`, `inbox.sql`,
`backups.sql`, `ical.sql`, `ical-connected.sql`, `minimal-cloud.sql`,
`purge-private.sql`, `security-v60.sql` (+ its rollback),
`change-staff-login.sql` (the old staff address; staff logins are made in
the app now).

## Edge Functions

Each is one file, `functions/<name>/index.ts`, pasted into Edge Functions →
the function → Code → **Deploy**. **Verify JWT is off for all five**: each
checks its callers itself (a cron secret, a signature, or the caller's own
token).

| function | what | called by |
|---|---|---|
| `notify` | push reminders and the inbox | the hourly cron, two webhooks, `ical-sync`, the app's Send test |
| `ical-sync` | reads the calendar links, makes the bookings | the 30-minute cron, the app's Import now |
| `billing` | Razorpay webhook, subscribe / cancel, the daily sweep | Razorpay, the daily cron, the owner's app |
| `staff-login` | makes / resets / switches off staff logins | the app (owner or manager with manage_staff) |
| `team-invite` | peek and accept manager and owner invites | the invite link |

**Secrets** (Edge Functions → Secrets; never in the repository, a chat or a
screenshot — `tests/test_secrets.js` and `tests/test_push_keys.js` check):
`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_CRON_SECRET`,
`ICAL_CRON_SECRET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`,
`RAZORPAY_WEBHOOK_SECRET`, `FINGERPRINT_PEPPER` (set once, never changed).
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` come with the project.

**Cron** (Integrations → Cron), each a POST with header `x-cron-secret`:

| job | schedule | function | body | secret |
|---|---|---|---|---|
| reminders | `0 * * * *` (hourly; each account from 9 AM on its own clock) | `notify` | `{"job":"daily"}` | `PUSH_CRON_SECRET` |
| calendars | `*/30 * * * *` | `ical-sync` | `{}` | `ICAL_CRON_SECRET` |
| billing sweep | once a day, any hour | `billing` | `{"job":"sweep"}` | `PUSH_CRON_SECRET` (plans, the audit log, retention, confirmed account deletions, then the logins they queued) |

**Webhooks** (Database → Webhooks), both to `notify`, POST, events Insert and
Update, header `x-cron-secret: PUSH_CRON_SECRET`:
- table **`stay.attendance`**
- table **`stay.utensil_marks`**

Each function's own README (`functions/notify`, `ical-sync`, `billing`) has
the details and what to check when something goes wrong.

## Rollback (the switch-over)

1. SQL editor: `stay/rollback-cutover.sql` (her functions back, the old
   tables writable, her marks since the switch copied back).
2. Point the two webhooks back at `public.attendance` and
   `public.utensil_marks`.
3. Reopen StayLog: phones follow `app_status.model` back to the old system.
   The Edge Functions read the model on every request; nothing to redeploy.

## Supabase's own backups

Supabase may keep automatic backups of the database (Database → Backups
shows what exists and for how long). They hold whatever the database held
then, until they age out under the plan's retention; nothing in this
repository can reach them.
