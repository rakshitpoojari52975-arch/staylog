# StayLog — notes for Claude

## 1. What StayLog is

The management app for **Raaya Vasyam**, a homestay in Kaup, Udupi (owner:
Rakshit), and since Nov 2026 for other homestays too: accounts with owners,
managers (per property, with permissions) and staff. A vanilla-JS PWA, no
build step, served by GitHub Pages from `main`, backed by Supabase (project in
Mumbai, `ap-south-1`). The house help (Lakshmi Walikar) uses `staff.html`, a
separate page.

Every rule here was learned from a real failure. The stories behind them, and
every release from v60 to v81 in full, are in **`docs/history.md`**. Test
commands are in **`tests/README.md`**; SQL and Edge Function setup in
**`supabase/README.md`**.

**Where things stand (Dec 2026):** the new model (`stay` schema, per-row sync)
has been live since the switch-over on 15 Nov 2026; trial and paid plans,
billing, the audit log, support access and encrypted columns are built (v73–
v79); v80–v82 were a clean-up; v83 is Stage 5a (retention and guests'
rights); v84 is Stage 5b (deleting accounts); v85 removed the ID photo upload;
v86 is the amount-filled UPI QR (the uploaded QR image retired); v87 keeps
Wi-Fi, bank, UPI and arrival instructions out of Export everything.
**Next: the clean-up items he approved (12 Dec 2026), one PR each: personal
data out of the repo (her full name, the old username, his address into
`platform_settings`; the business email waits for him), the plain-PIN fallback
(once no phone is older than v61), splitting `app.js`. The legal pages wait for
the lawyer; removing fallbacks waits for the check query.

**Phase 10 (the clean-up of the old model) is on hold.** It waits until at
least mid-February 2027 (90 days after the switch) **and Rakshit's written
OK**. Until then do not remove or change: the old `public` tables and
functions; the migration and rollback scripts (`stay/05-migrate.sql`,
`stay/rollback-cutover.sql`); `minimal-cloud.sql`, `purge-private.sql`,
`security-v60.sql`, `stay/06-property-texts.sql`; `change-staff-login.sql`
and the old staff address domain; the old sync in `cloud.js` (move
`planIcal`, `coverageGaps` and `icalBookingId` out of it first); the
Inventory and Move screens; `followModel`'s rollback branch; the old
`renderCloudModal` body (extract its sign-in / invite panel first); the old
local storage keys (`staylog_v2`, `staylog_main`); the retired UPI QR image
(`upiQr` on phones, `properties.upi_qr` / `upi_qr_enc` on the server: deleting
them, the field or the column needs his written OK); old-model-only hooks
(`repriceWages`, local receipt numbering); the `public.backups` fallback; the
old branches of the Edge Functions. `public.app_status`, the `public.staff_*`
wrappers her page calls and `public.owners` stay, or move into `stay`
(decided at phase 10).

**Waiting on Rakshit:** a business email for the legal pages; the lawyer's
review (then one version bump, everyone accepts again); the check query
before removing fallbacks for scripts already run.

## 2. Non-negotiables

- **The repository is public.** Never commit a key or secret (Supabase
  service / `sb_secret_` key, VAPID private key, Razorpay key secret or
  webhook secret, cron secrets, `FINGERPRINT_PEPPER`), a calendar link, a UPI
  ID, IFSC, bank details, a signature or QR image, the key location, a Wi-Fi
  password, or real guest data. `tests/test_secrets.js`, `test_push_keys.js`,
  `test_payment.js` and `test_one_phone.js` scan every file and commit.
  `cloud-config.js` holds only the public URL, publishable key and VAPID
  public key.
- **Guest ID photographs (`idProofImage`) never leave the phone** — not in
  any table, mapper, backup or export. Since v85 none can be attached; a
  photo taken before stays viewable and removable on its phone until phase 10.
- **The service worker never caches live data** (§7).
- **Her page reads only through SECURITY DEFINER functions** with fixed
  column lists; never grant her a base table.
- **Enforcement is in Postgres.** Row-level security decides what each login
  reads and writes; the plan's write guard decides whether an account may
  write. The app only hides what would not work anyway.
- **Raaya Vasyam is plan `owner`**: never expires, never billed, never
  blocked, never anonymised automatically (a guest can still be erased by
  hand). Tests prove it.
- **The platform admin never reads an owner's guest data** except through
  `stay.support_read` under the owner's live Support access grant; every read
  is logged.
- **Public sign-up stays off.** New owners by platform invite, managers by
  team invite.
- **An expired account never loses data**: read-only (sign in, see, export).
- **Bookings are cancelled, never deleted.** Nothing in the app removes one.
- **No amount is ever invented**: no wage without a rate, no stay price from a
  calendar feed, no paid date for a line paid before it was recorded.
- No model identifiers in commits or PRs. Plain, warm Indian English in
  everything the app says.

## 3. The data model today

- **Supabase `stay` is the source of truth.** Business rows have primary key
  `(account_id, id)`, composite foreign keys, `version` (bumped by
  `stay.touch()` on every change), `updated_by`, `deleted_at` (soft delete;
  bookings never), and `legacy jsonb` for any field the app has that no column
  holds (never dropped).
- **Each phone keeps a copy** (IndexedDB `staylog_db`, key
  `staylog_stay_data:<user>:<account>`) and syncs it row by row with
  `sync.js`: pull rows changed since the last cursor (2-minute overlap),
  merge field by field against the last-seen server copy (`base`), push only
  the fields this device changed through `stay.apply_change_open(table, row,
  base_version)`, which lands only on that version. A field both sides changed
  is a conflict: the server's value stands, the phone keeps its own for **Use
  mine** / **Keep the saved one**; money fields are flagged. Nothing is ever
  deleted by absence; more than 5 deletions at once wait for Sync now to ask.
  The outbox is worked out from `base`, never kept by hand.
- **Who sees what** (`03-access.sql`): owners everything in their account;
  managers only the properties they hold and what `stay.can(acct, perm)`
  allows (edit_bookings, send_messages, mark_paid, add_expenses on by
  default; see_money, manage_staff, edit_properties off; manage_calendar
  never); staff logins no base table at all. Expenses with no property are
  **Shared**. Revenue is per property.
- **Money on the server**: totals, payments, round off, receipt numbers are
  columns, readable under RLS. **Encrypted columns** (`16-encryption.sql`,
  on): `properties.wifi_password / bank_details / arrival_instructions /
  upi_id / upi_payee / upi_qr`, `bookings.id_proof_number`,
  `ical_feeds.url`, each in `<column>_enc` with the key in Vault, opened only
  by `stay.open_rows` for a member of the row's account (calendar links: the
  owner) or the server's key. `""` clears a sealed field (null means "not
  sent").
- **Aadhaar**: only the last 4 digits are ever stored ("XXXX XXXX 1234"),
  enforced by a trigger for every role.
- **Retention** (`18-retention.sql`, v83): `accounts.guest_retention_years`
  (1–8, default 3, the owner's). The billing function's daily sweep runs
  `stay.retention_run()`: a booking whose check-out is more than that long ago
  is **anonymised** — name "Guest (removed)"; phone, notes, ID type and number
  (and its `_enc`), `msg_sent`, `legacy` except money/date `$orig`, and its
  Airbnb event description cleared; dates, guests, property, source, status,
  amounts, round off, receipt number kept; `anonymised_at` set. A staff member
  removed that long ago: "Staff (removed)", phone and `legacy` cleared, the
  login deleted (queued in `stay.auth_deletions`; the sweep deletes it from
  Auth). **Never plan owner.** `a_keep_anonymised` (before the guard's
  neighbours, `b_mask_ids` and `c_seal`) keeps those fields empty for ever,
  whoever writes. `stay.erase_guest(acct, ids)` / `erase_staff(acct, id)`:
  the owner only, any plan, read-only included. Counts only in the activity
  log. `min_version` 83: a phone drops an anonymised booking's ID photo
  (`sync.js` `keepLocal`) — only phones hold photos.
- **Deleting accounts** (`19-deletion.sql`, v84): due 180 days after an
  account became read-only (`inactive_since`, while it cannot write) or 30
  days after its owner asked (`request_deletion(acct, code)`, typed code;
  `cancel_deletion` any time before). `stay.deletion_due` / `deletion_state`.
  **For now nothing is deleted automatically**: due within 7 days → the
  platform admin's `deletion_queue`; `hold_deletion` (30 days; undoes a
  confirmation) or `confirm_deletion(acct, code)`, both in the admin audit;
  the billing sweep's `delete_confirmed()` (service role) then runs
  `delete_account_data`: every business row, members, logins queued for Auth
  (staff, and members in no other account and not platform admins); invoices,
  billing events, trial fingerprints, the audit logs kept; the account row a
  tombstone ("Deleted account", `deleted_at`, code reserved). **Never plan
  owner** — every function refuses it, the deletion checks again. notify's
  `deletion` alert (owners): at 150 and 173 days of read-only (read-only
  accounts get this and nothing else), and in the last 7 days of an asked
  deletion.
- **Her marks become wage lines on the server, at once** (`on_mark` →
  `process_mark`): `wag_<staff>_<yyyymmdd>` for attendance, the mark's id for
  utensils; the mark is stamped with the line's id. No rate → held, released
  by `process_pending` when a rate is set. The checkout-day rate counts
  check-outs at her properties. `reprice_wages` re-prices only unpaid lines
  still at the app's amount. Her 15-minute undo also undoes the untouched
  line. **The phone never prices wages in the new model** (v80).
- **The old `public` tables are read-only** since the switch-over (her
  functions there are wrappers over `stay.staff_*`). `public.app_status`
  carries `model` ('stay') and `min_version` (78): an app below it neither
  pulls nor pushes and says "StayLog has been updated — close and reopen".
  The app follows `model` at every start (`followModel`); `inNewModel()`
  (`util.js`) is the one test for "the new model is on".
- **Plans** (`12-plans.sql`, `13-billing.sql`): trial (7 days, 5 properties),
  starter, pro, owner. `stay.account_can_write(acct)` is the one rule; the
  trigger `a_guard_write` and RESTRICTIVE policies refuse writes when it says
  no, for every role including the service key. Rule B: on a smaller plan the
  owner picks which properties stay active; the rest are read-only.
- **Device and offline**: the PIN is hashed on the phone (PBKDF2); Face ID is
  a second key to the same lock. One phone may be open on several accounts of
  one login; never another login's data.

## 4. SQL: run order and never-run list

Run by hand in the Supabase SQL editor; **every script is safe to run twice,
and re-running any of them changes nothing** (`tests/test_sql_rerun.js`).

**Run order:** `stay/01-schema.sql` → `02-functions.sql` → `03-access.sql`
→ `04-phase2` → `05-migrate` → `06-property-texts` → `07-staff` →
`08-team` → `09-calendar` → `10-onboarding` → `11-legal` → `12-plans` →
`13-billing` → `14-paid-on` (a note) → `15-privacy` → `16-encryption` →
`17-upi` → `18-retention` → `19-deletion` → **`check.sql`** (every row `ok`). The table of what each holds is
in `supabase/README.md`.

Rules for SQL:
- **One definition of each function**, the latest, in the earliest script
  that needs it. Never redefine a function in a later script.
- **Every script from 02 on ends with**
  `do $np$ begin perform stay.no_public_execute(); end $np$;` — Postgres gives
  PUBLIC execute on every new function, and a per-schema default cannot take
  it away. Grant what each role may call by name.
- 02's grants touch only its own functions (`stay.core_functions()`; the test
  checks the list against the file). 03 grants service_role 01's tables and
  02's functions by name, and revokes the signed-in role's grants only where
  Supabase's default ALL is still there.
- Our own functions step past the write guard with
  `set_config('stay.guard','off', true)`; `stay.importing` turns the mark
  triggers off for a migration.
- Dates in SQL are the account's: `(now() at time zone a.time_zone)::date`.
- To publish a new legal version: change it in the page and in
  `11-legal.sql` in the same release.

**Reports** (read-only): `stay/report-attendance.sql`,
`stay/report-ical.sql`.

**Never run again:** everything in `supabase/archive/` (each says "DO NOT RUN
— superseded on … by …" and refuses on the new system). The old model's
`setup.sql`, `attendance.sql`, `checkout-wage.sql`, `utensils.sql` refuse while
the model is `stay` (they would replace her wrappers). `stay/rollback-*.sql`
only for a rollback.

## 5. Edge Functions

`notify`, `ical-sync`, `billing`, `staff-login`, `team-invite` — each **one
file with no imports** (it pastes into the dashboard, and the tests import it
into Node), **Verify JWT off** (each checks its own callers). Setup, secrets,
cron and webhooks: `supabase/README.md` and each function's README.

- **Fail closed** (v80): `notify` and `ical-sync` read
  `public.app_status.model` on every request; if it cannot be read they do
  nothing (503) — never "the old model". A call made once for every account
  failing stops the run (500, logged); one account's own failure fails only
  that account (logged, in the answer). No "script not run yet" fallbacks.
- **Secrets** are compared only with `sameText` (constant time) after checking
  the secret is set.
- **Copied helpers must stay word for word the same** (`sameText`, `CORS`,
  `json`, the REST client, `fnv`, `icalBookingId`, `inPool`; `planIcal` and its
  helpers between `cloud.js` and `ical-sync`): `tests/test_function_helpers.js`
  and `test_ical_server.js` fail if a copy drifts. Change them together.
- **Cron**: notify hourly (`0 * * * *`, `{"job":"daily"}`; each account from
  9 AM on its own clock, every reminder once a day); ical-sync every 30
  minutes; billing's sweep daily (plans, the audit log's housekeeping, then
  `retention_run`, `delete_confirmed` and the queued Auth deletions). **Webhooks** on `stay.attendance` and
  `stay.utensil_marks` → notify.
- Accounts that cannot write (trial or plan ended) are skipped by notify and
  ical-sync, logged.
- **billing**: Razorpay's webhook is checked by HMAC-SHA256 of the raw body
  (`X-Razorpay-Signature`), recorded once per event id, applied by
  `stay.billing_apply`; never touches plan owner. Razorpay's event names and
  headers are from its SDK, not its docs: confirm in the dashboard, test mode
  first.
- **staff-login** makes a staff login as `<username>.<code>@staff.staylog.invalid`
  (an owner or a manager with manage_staff); a half-made login is deleted
  again. **team-invite** peeks and accepts manager and owner invites, claimed
  atomically; joining needs the Terms tick.

## 6. Deploying

- GitHub Pages serves `main`. Work on a branch, one PR per change; Rakshit
  merges. Each PR says what he must do, how to check on the iPhone, how to
  roll back, and which tests ran.
- **Every release bumps together:** `APP_VERSION` and `APP_BUILT` (app.js),
  `CACHE_NAME` = `staylog-v<N>` (sw.js), and `PAGE_VERSION` (staff.js) when
  staff.js changes. `app.js` expects the worker `'staylog-'+APP_VERSION`; a
  mismatch shows a quiet "part-updated, reopen" strip. `APP_BUILT` once sat
  unchanged for a dozen releases and was read as proof uploads were failing.
- **Editing `cloud-config.js` is a release too** (bump the versions).
- The ⋯ menu footer shows the app version and the running worker's cache
  name: if they disagree with what shipped, an upload did not land.
- SQL and Edge Functions are not deployed by merging: say in the PR which
  scripts to run (then `check.sql`) and which functions to paste.

## 7. The service worker — never cache live data

`sw.js` caches by **allowlist only**: the app's own files (network-first,
fetched with `cache: 'no-cache'`) and fonts / the icon font (cache-first).
Everything else — Supabase above all — passes through untouched, and nothing
with an `Authorization` header is ever touched. A version that cached every
cross-origin GET served her attendance from a stored answer for a week, each
deploy making it look fixed for one sync. `tests/test_sw_routes.js` fails if
live data is cached again; both pages also fetch Supabase with
`cache: 'no-store'`. The push handlers show a notification for every push
(iOS revokes subscriptions after silent ones) and touch no cache. A new file
the app loads goes in `ASSETS` (as `util.js` did in v81).

## 8. Feature rules (current)

**The app's files.** `index.html` loads `util.js` (shared helpers:
`localToday`, `newId`, `deviceId`, base64, `inNewModel`) → `cloud-config.js`
→ `cloud.js` (session, calendar links, push devices, inbox; the old sync) →
`sync.js` (the new sync) → `backup.js` → `app.js`. `index.html` owns the
theme functions. Shared helpers live in `util.js` only.

**Rendering.** `render()` rebuilds the screen. **A sync never redraws an open
add/edit form** (`STAYLOG_REPLACE_DATA`): the data is taken in, the form left
as typed; if its record changed the form says "This booking was changed on
another device — reload it?". Role checks use `StayLogSync.access()` (cheap);
`status()` works out the outbox, so at most once per render. Coming back to
the app is handled in one place, `onReturn()`.

**Money.** `balanceDue(b)` = total − paid − `roundOffOf(b)` is the one
balance (under ₹1 counts as paid); never subtract on your own. Revenue =
`bookingRevenue(b)` = total − round off. Round off (≤ `ROUND_OFF_LIMIT` = ₹5,
either way) only for guests who pay the house. Stored amounts are never
rounded; paise show when there are any. `tests/test_balance.js` and
`test_round_off.js`.

**Who pays the house.** `paysUsDirectly(b)` — the account's
`pays_directly_sources` (Direct and Booking.com for Raaya Vasyam; blank source
= Direct) — is the one rule for anything about money to a guest: receipts,
payment requests, the balance reminder, the receipt offer. Other platforms
collect payment themselves: their guests are never told a balance; **Mark
payout received** settles them in one tap (with Undo). Booking.com guests pay
at the property.

**Receipts** are receipts, never tax invoices. Numbered by
`stay.issue_receipt` (prefix per property, Indian financial year, once per
booking, never reused; needs the internet the first time). The stamp states
what is true: PAID, PART PAID (with balance) or UNPAID.

**Payment details** (UPI ID, payee, bank details) are property data,
encrypted; sent only through `canAskForPayment(b)` (pays the house, not
cancelled, balance > 0, details set). The UPI ID goes alone on its own line.
PDFs and the QR go through `navigator.share` (`wa.me` cannot carry a file).

**UPI QR: amount-filled, generated locally, no tr parameter; uploaded QR
image retired (data kept until phase 10)** (v86). `bookingUpiLink(b)` is the
one link: `upi://pay?pa&pn&am&cu=INR&tn`, each value `encodeURIComponent`,
`am` = `balanceDue(b)` with 2 decimals, `tn` = "<receipt series> <receipt
no>" or "<series> stay 14 Dec" (≤ 40); null for ₹0, no valid UPI ID
(`UPI_ID_RE`), a non-INR account, a login without send_messages, or anything
`canAskForPayment` refuses. Drawn by `vendor/qrcode.min.js` (medium error
correction, 4-module quiet zone, ≥ 240 px on screen, `PDF_QR` ≥ 32 mm); the
Send sheet's **UPI QR code** shares a PNG with the payment message as its
text, **Show UPI QR** shows it full screen; the confirmation PDF and a PART
PAID / UNPAID receipt carry it, a PAID receipt never. The property form's
**Pay by UPI** checks the ID and has **Test QR** (₹1). The old image
(`upiQr`) is phone-only (`LOCAL_ONLY`), never pulled (a pull drops
`upi_qr` / `upi_qr_enc` before `open_rows`), pushed, backed up or exported;
read once only by `readOldUpiQr` (`vendor/jsqr.min.js`) to offer "We found
UPI ID … Use it?" in the form, filled only on **Use it**, saved only with
Save. The repo scan refuses real bank handles, even as examples.

**Bookings.** Cancelled, never deleted: Cancel (confirmed, Undo for 5 s) for
confirmed and checked-in stays; checked-out ones show it disabled. Double
bookings (`bookingClashes`) show on both cards and Home. List | Calendar,
remembered; the calendar fits 360–430 px, one bar per stay per week, a row
per property.

**Calendar import.** On the server (`ical-sync`). Airbnb "Reserved", then
Booking.com, then Airbnb blocks; **Airbnb blocks never become bookings** (his
decision — do not "fix" it). A stay matching a live booking's property and
exact dates is linked, never doubled; a cancelled import stays cancelled. An
event leaving its feed flags the booking "No longer on …, cancelled?", never
cancels it. **"Still open on <platform>"** (`coverageGaps`): a future stay
with a night the other platform's feed does not cover; judged only once that
feed has shown a stay that began elsewhere, never for a feed whose last read
failed. "<Platform> is connected to <other>'s calendar" switches the check off
for the other platform's stays (Airbnb's export omits the dates it copies
from Booking.com — confirmed on the real feed); "Closed on …" dismisses one
warning until the dates change. Calendar links are secrets: never in the
app's data, backups, browser storage or the repo.

**Staff.** "Works at" (empty = every property). Logins made in the app
(Create login / Reset password / Switch off). Her page (`staff.js`): sign in
with the account code, username and password; every name comes from
`staff_profile` (no business, owner or staff name in `staff.js` or
`staff.html` — `test_staff_page.js` checks); a one-time notice she
acknowledges; "Where are you working today?" with more than one property;
the Paid card by payday; a paused banner when the account is read-only. Her
public functions: `staff_calendar`, `staff_standing`, `staff_mark_today`,
`staff_unmark_today`, `staff_mark_utensils_today`,
`staff_unmark_utensils_today`, `staff_profile`, `staff_mark_today_at`,
`staff_paused`, `staff_notice`, `staff_ack_notice`.

**Wages and loans.** The Pay sheet settles chosen days on a payday
(`paidOn`, never invented for old lines) and can take the month's loan
instalment out of them, split across the days, oldest first; each day carries
its share (`loanId`, `loanDeduction`, `grossAmount`) and `syncExpenseLoan`
makes one repayment per day (keeping its id). The utensil line is separate
from the wage line. The house notes' utensil sentence is guest-facing and
stays word for word (`tests/test_utensils.js`).

**The team.** Owners invite managers (a link `#join=<code>`, 18 random
bytes); managers see only their properties and permitted areas (tabs, money,
buttons hidden by role). The invite link does not survive "Add to Home
Screen" on iPhone (separate storage): the sign-in panel offers to paste it.
Platform invites (`#start=<code>`) open a new account.

**Plans in the app.** A header chip (trial days left / Read-only), a banner
when read-only (reason, Export everything, Account settings); read-only
blocks every edit form and `mutateData`, but everything stays visible.
Account settings: the plan (names and limits from data), Choose active
properties, billing (Subscribe opens Razorpay from the tap; Cancel plan;
GSTIN; invoices as PDFs), Support access and the Activity log. A store build
(`storeBuild: true`) shows no prices or buying (Apple 3.1.1).

**Retention and guests' rights** (v83). Account settings → **Keeping guest
details** (`retentionSection`, owner; plan owner is told its details are
kept). ⋯ → **A guest's request** (`renderGuestRequestModal`, owners only):
search by name or 4+ phone digits (anonymised stays not listed), the guest's
stays ticked, **Export their details** (JSON + CSV, never the ID photo),
**Correct** (opens the booking), **Erase their details** (confirmed; sync,
`erase_guest`, sync; fewer erased than asked is said). An anonymised stay says
"details removed". Removing a staff member says when their details go, then
offers **Erase details now** (`erase_staff`).

**Deleting an account** (v84). Account settings → **Delete this account**
(`deletionSection`; owner, never plan owner): the account code typed and the
PIN → `request_deletion`; then the date and **Cancel the deletion**.
`deletionBanner` in the last 30 days ("will be deleted on …": Cancel when
asked for, Export everything when expired; a store build never mentions a
plan). ⋯ → All accounts → **Deletions waiting** (`adminDeletionsBlock`): why
and when, **Hold 30 days**, **Delete** (its code typed; carried out at the
next daily run).

**Privacy.** The audit log is append-only (team changes, invites by a hash of
the code — **never the code**, settings field names, app events as counts,
support grants and reads, sign-ins). Support access: the owner allows 7 days;
the admin reads allowed tables through `support_read`, never secrets or
encrypted columns; each read logged. **Export everything** (owner, behind
the PIN): JSON + CSVs, never ID photos, signatures or QR images, nor a
property's Wi-Fi, bank or UPI details or arrival instructions
(`EXPORT_LEFT_OUT`, v87); it is not a backup.

**Encrypted backup** (`backup.js`) is the only backup: a passphrase (≥ 12,
never stored) → PBKDF2-SHA256 600,000 → AES-256-GCM, a fresh IV each time;
the key kept as a non-extractable CryptoKey; the server (`stay.backups`)
holds ciphertext only, never ID photos. After each good sync (debounced),
skipped when nothing changed that day; keeps the latest plus one per IST day
for 30 days. Test restore, Restore (keeps the phone's data aside first,
carries ID photos across), Save backup file, Change passphrase.

**Notifications.** Reminders only — nothing depends on one arriving. Routed
per person by property and permission; each person's own switches, devices,
inbox rows and badge. iOS: push only in the Home Screen app (16.4+); the
permission prompt only from the Turn on tap; quietly re-subscribe on every
open; every push shows a notification. The inbox (bell) works out "done"
from current data, never stores it. Send test goes only to the device that
asked.

**Face ID.** A second key to the local lock, never a replacement; the PIN
always works. WebAuthn platform authenticator with user verification; only
the credential id is kept (localStorage `staylog_faceid`). RP ID is the full
host `rakshitpoojari52975-arch.github.io`; elsewhere the option is hidden.
Reset PIN clears it. Never holds up the PIN screen.

**Legal.** `terms.html`, `privacy.html`, `refund.html`, `contact.html` are
drafts for legal review (`data-draft` banner; versions in `11-legal.sql`).
Joining needs the Terms tick; members are asked again when a version changes.

## 9. Gotchas

- `today()` is the phone's local date (`U.localToday`). **Never
  `toISOString().slice(0,10)`** — that is UTC, a day behind in India between
  midnight and 5:30 AM.
- `h()` / `div()` turn numeric styles into px except names in `UNITLESS_CSS`
  (`lineHeight: 1.5` once became `1.5px`).
- jsPDF's fonts have no ₹ (PDFs print "Rs.") and no U+2212 (use a hyphen);
  `getTextWidth` ignores `charSpace`.
- A button kept as `e.currentTarget` is null after an `await`: keep the
  element first.
- A redraw empties a form: say a refusal in place, never by re-rendering a
  half-filled sheet.
- **The status bar covers the top ~47px** (`viewport-fit=cover`): anything at
  the top adds `var(--safe-top, 0px)` (`test_safe_area.js`). **The floating
  tab bar** sits above `--safe-bottom`; `--nav-top` pads the page and the
  toast so nothing hides behind it; its glass and label contrast are measured
  from pixels (`test_glass.js`, `test_tabbar.js`).
- Checkboxes keep `appearance: auto` (stripping it once hid every tick).
- The app icon is drawn in `icons/icon.svg`; the PNGs are rendered from it,
  opaque (iOS fills transparency with black).
- In plpgsql, a condition naming a table that may not exist fails to parse:
  read it dynamically (the v82 guards use `query_to_xml`).
- iOS keeps a Home Screen app's storage apart from Safari's.

## 10. Open items

- **The key location was in the public repository** until v60 (history
  before commit a7115d7 still has it; history is not rewritten). Changing the
  key's hiding place is the only real fix.
- Razorpay's event names, its event-id header and UPI Autopay limits are
  unconfirmed (its docs could not be read from here): check in the dashboard,
  test mode first. The DPDP Rules text, Play's policy and GST on invoices are
  for the lawyer or CA to confirm.
- Booking.com cannot tell a guest from dates closed by hand: a closure arrives
  as a "Booking.com guest" booking to cancel. If that becomes a chore: a "not
  a stay" button.
- Whether Booking.com's export carries the Airbnb dates it imports is not
  known: if Airbnb stays show "Still open on Booking.com" while Booking.com
  shows them closed, switch its "connected" setting on too.
- "New booking" trusts the feed's uid: a reservation re-issued under a new
  uid would read as a new stay.
- If a Booking.com stay is ever prepaid through Booking.com, record it as
  paid: the app treats every Booking.com stay as paid at the property.
- Editing a wage re-prices every unpaid, app-priced day to the new rate; if a
  rise should apply only from a date, rates need an effective-from date.
- Utensil cleaning has no owner-side "mark it for her"; the utensil rate and
  the Rs. 100 in the house notes are not linked.
- Her page shows "Received so far ₹0" when wages are paid in cash without
  being marked paid in the app.
- Old plain `staylog-backup-*.json` files made before v52 are readable:
  delete any still around, and keep them out of the repo.
- Supabase's own automatic backups hold whatever the database held until they
  age out.
