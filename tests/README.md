# StayLog tests

Every suite lives here, in the repository, so it survives: an earlier set
kept outside it was lost when the machine running it was reset (fifteen
suites — receipt, WhatsApp, loans, PDFs, staff page, theme — were not
rebuilt; rebuild one before changing that area).

## Running them

    npm i -D playwright            # once; use the Chromium that is installed

Each file runs on its own and ends with "N passed, M failed" (exit code 1 on
any failure). The `.ts` Edge Functions are imported straight into Node:
**Node 22.18 or later** (it strips the types).

**With Postgres:** the `*_sql.js` suites (and a few others, marked) need a
throwaway Postgres 16 and skip without one:

    STAYLOG_PG="-h <socket dir> -p <port> -U postgres" node tests/test_stay_sql.js

Each makes and drops its own database. They stand in for Supabase's roles
(`anon`, `authenticated`, `service_role`), `auth.uid()` and, for 16, Vault.

**All of them**, one after another (about 40 minutes):

    for t in tests/test_*.js; do node "$t" || echo "FAILED: $t"; done

Some read secrets from the environment to also search the repository for
your real values (never commit them): `STAYLOG_REAL_UPI`,
`STAYLOG_REAL_VAPID_PRIVATE`, `STAYLOG_REAL_SECRETS`.

## The suites

    npm i -D playwright
    node tests/test_sw_routes.js
    node tests/test_sw_live.js
    node tests/test_sw_upgrade.js
    node tests/test_att_gap.js
    node tests/test_pay_loan.js
    node tests/test_sync_brake.js
    node tests/test_sw_mismatch.js
    node tests/test_ical_function.js   # Node 22.18+ (strips the .ts types)
    node tests/test_ical_import.js
    node tests/test_checkout_wage.js
    node tests/test_utensils.js
    node tests/test_payment.js        # STAYLOG_REAL_UPI=… also searches the repo for your real UPI ID
    node tests/test_faceid.js            # Face ID: setup behind the PIN, unlock, cancel → PIN, off, Reset PIN, no WebAuthn
    node tests/test_new_bookings.js      # ical-sync + notify together: new stays announced once, echoes/blocks/first reads never; the tap
    node tests/test_minimal_cloud.js     # the mirror is the allowlist only; no pull; empty phone tombstones nothing; first sync explained once
    STAYLOG_PG="…" node tests/test_purge_sql.js      # minimal-cloud.sql + purge-private.sql: refuses unsafely, drops, revokes; Laxmi's page identical
    node tests/test_backup.js            # encrypted backup: round trip, wrong passphrase, nothing readable sent, key non-extractable, restore, change (+ backups.sql); STAYLOG_TEST_NOW=2026-11-15T18:29:00Z starts the page clock there (11:59 PM IST)
    node tests/test_payout.js            # platform bookings: one-tap Mark payout received + Undo; Direct/Booking.com unchanged
    node tests/test_round_off.js         # round off ≤ ₹5: form, Mark paid, receipt, revenue, CSV, sync, notify (+ round-off.sql with STAYLOG_PG)
    node tests/test_balance.js           # under ₹1 is paid: card, Home, stamp, PDF, CSV, requests, notify
    node tests/test_notify_function.js   # Node 22.18+; every alert's condition, decrypts each push, checks VAPID
    node tests/test_push_app.js          # menu, subscribe/unsubscribe, quiet re-subscribe, deep links, sw.js handlers
    node tests/test_ical_connected.js    # "connected" per feed: no gap for the other platform's stays, Direct still checked, survives a sync; "Closed on …" hides a gap until the dates change
    node tests/test_inventory.js         # v60 Inventory: counts, money by month to the paisa, loans, wages, receipts; changes nothing
    node tests/test_one_phone.js         # v60: one login per phone's data, one phone per account (pause + take over), retired detector, sign-out clears, UUIDs, arrival instructions as data
    node tests/test_sync.js              # phase 2 engine: two devices, field merges, conflicts (money flagged), offline, no delete by absence + brake, receipts, calendar; STAYLOG_PG adds a real apply_change round trip
    node tests/test_sync_app.js          # phase 2 in the app: hashed PIN (old plain one converted), dormant, own storage key, cloud.js stands down, Sync panel, server receipts, stable repayment id
    node tests/test_property_data.js     # phase 4: texts out of the code (messages word for word), neutral defaults, form, receipt series, whole-unit occupancy, remembered property, Shared expenses, house notes picker (+ 06 SQL with STAYLOG_PG)
    node tests/test_staff_page.js        # phase 5 staff page: code sign-in + old login, wrong password vs no internet, names from data, property pick, per-login cache
    node tests/test_staff_app.js         # phase 5 app: Works at + filter, staff logins (create/reset/switch off), owner name, held marks on Home, payday-dated loan cut, Shared expense saves
    node tests/test_staff_login_function.js   # the staff-login Edge Function: who may, the address, nothing half-made, reset/disable on old logins
    STAYLOG_PG="…" node tests/test_staff_sql.js      # 07-staff.sql: works_at ↔ staff_properties, her profile, marking at a property
    node tests/test_team_app.js          # phase 6: Team (members, permissions, properties, switch off, invites, withdraw), a manager's hidden areas, joining from a link
    node tests/test_team_invite_function.js   # the team-invite Edge Function: peek, accept (new login / signed in), once only, expired, owner invites refused, nothing half-made; v71 owner-peek / owner-accept: a new owner's login and account through open_account
    STAYLOG_PG="…" node tests/test_team_sql.js       # 08-team.sql: manager-only invites, my_access, team(), what a manager reads
    node tests/test_icon.js              # v72: every icon there, the size it claims, opaque; any + maskable; 180 apple-touch-icon on both pages
    node tests/test_checkboxes.js        # v66: every checkbox keeps its tick — appearance, a tap ticks it, and it looks different ticked (pixels), light and dark
    node tests/test_move_app.js          # phase 3 in the app: Move to the new system — copy, compare (match / mismatch), switch, another phone joins, rollback
    node tests/test_notify_stay.js       # notify in the new model: by account, every owner, own devices/prefs/inbox, amounts + pays_directly_sources, marks, test push
    node tests/test_deletion_app.js      # v84: Delete this account (code + PIN, then the date and Cancel; never plan owner), the banner in the last 30 days, Deletions waiting (Hold, Delete with the code)
    node tests/test_id_photo_app.js      # v85: no ID photo upload in the booking form; a photo taken before is shown, kept on save, and can be removed
    node tests/test_upi_qr.js            # v86: the UPI link (amounts, encoding, no tr/mc, ₹0, no ID), the QR decodes back (screen, PNG, PDF), Send sheet share + full screen, hidden for managers without send_messages / platform guests / paid, PDFs, Pay by UPI + Test QR, the move from the old image, the old image untouched
    STAYLOG_PG="…" node tests/test_deletion_sql.js   # 19-deletion.sql: twice, plan owner never, 180-day and asked clocks, the hold list, confirm/hold in the admin audit, what the deletion removes and keeps, logins queued (not a member of another account), grants
    node tests/test_retention_app.js     # v83: Keeping guest details (years; plan owner kept), A guest's request (find, export without the photo, correct, erase through the server, partial), "details removed", staff removal + Erase details now, sync.js drops an anonymised stay's ID photo
    STAYLOG_PG="…" node tests/test_retention_sql.js  # 18-retention.sql: twice, check row, min_version 83, the run (what is cleared and kept, versions, Airbnb description, counts only), plan owner never, the period (owner 1–8, not a manager), once anonymised always, erase_guest (owner only, read-only too), staff (login queued), encrypted ID cleared, grants
    node tests/test_cleanup.js           # v81: util.js loaded first and the only copy of the shared helpers, inNewModel everywhere, dead code gone, texts from data (device name, plan limits, business name)
    node tests/test_forms_sync.js        # v80: a sync never redraws an open form (typed text kept; "changed on another device — reload it?", Reload / Keep, removed), the outbox worked out at most once per render, no re-pricing on the phone in the new model (start, restore), one return-to-app handler
    node tests/test_function_helpers.js  # v80: sameText word for word in billing, notify and ical-sync; no other compare of a secret; an unset secret refused
    STAYLOG_PG="…" node tests/test_sql_rerun.js      # v80: one definition per function; 01 → 17 twice and each script again alone change nothing (bodies, definer, grants, triggers, policies, columns, constraints); no function open to PUBLIC; check.sql ok
    STAYLOG_PG="…" node tests/test_sql_folder.js     # v82: archive/ (DO NOT RUN headers), the guards refuse on the new system and run before it / after a rollback, the stay reports (done / held / undone), check.sql's old-tables row
    node tests/test_calendar.js          # v79: List | Calendar remembered, fits 360/390/430 (7 columns, 16px gutters, no overflow), bars (half days, week wrap squared, turnover side by side, label, source colours, past faded, cancelled hidden, clash outlined), property rows, ‹ › / swipe / Today, the day card + opening a booking, clear of the tab bar, dark tokens
    node tests/test_encryption_app.js    # v78: pulled rows opened (no ciphertext on the phone, nothing sent back), changes through apply_change_open, "" clears, fallback before 16, one full re-read, calendar links opened
    STAYLOG_PG="…" node tests/test_encryption_sql.js # 16-encryption.sql: key made once, nothing until started, start refusals (word, Aadhaar left, old phones named; anyway), all stored values encrypted, who can open (owner/manager/feeds owner-only/server; not stranger/other account/staff), writes, "" clears, Aadhaar shortened then encrypted, support never sees them, stop and start again
    node tests/test_privacy_app.js       # v77: Aadhaar last 4 in the form (old/pasted/partial/other type/passport), notes guard, Support access + activity in Account settings, export logged, admin support read, a retired app neither pulls nor sends
    STAYLOG_PG="…" node tests/test_privacy_sql.js    # 15-privacy.sql: no data changed by itself, Aadhaar shortened for every role, count then confirmed mask, audit log (team, invites without codes, settings field names, app events numbers only, append-only, yearly purge, sign-ins once), support access (grant, allowed tables, secrets hidden, every read logged, revoke, expiry)
    node tests/test_paid_on.js           # v76: paid-on in the Expenses list, form (re-dates the loan repayment, Unpaid clears, old lines stay undated, no future day), Pay sheet day, Reports "Wages paid this month", CSV Paid On
    STAYLOG_PG="…" node tests/test_paid_on_sql.js    # 14-paid-on.sql: her paydays (last 6, days once per date, received, loan), last payout by paid_on, undated counted not dated
    node tests/test_billing_app.js       # v75 app: sales closed/open, Subscribe opens Razorpay from the tap, pending, Cancel plan, GSTIN, invoice PDFs (tax invoice / receipt), store build shows no buying, plan owner none, admin prices + GST
    node tests/test_billing_function.js  # v75 billing Edge Function: webhook signature (wrong / other secret / changed body), once per event id, retry on DB failure, second subscription cancelled, sweep secret, subscribe/cancel via billing_prepare, no secret in logs
    STAYLOG_PG="…" node tests/test_billing_sql.js    # 13-billing.sql: plans not on sale until priced, who reads what, events once, active/charged/invoice numbering/GST split, grace kept, cancel to period end, older events, second subscription, Raaya Vasyam untouched, sweep, GSTIN, one trial per business, append-only
    node tests/test_secrets.js           # v75: no Razorpay / Supabase secret key or assigned function secret in any file or commit; STAYLOG_REAL_SECRETS=… searches for your real values
    node tests/test_plans_app.js         # v74 app: trial chip and banner, read-only (no forms, nothing changed or sent, all visible), rule B on bookings and the booking form, Export everything (PIN, JSON + CSVs, no ID photo), Choose active, the admin screen, Raaya Vasyam never shown any of it
    STAYLOG_PG="…" node tests/test_plans_sql.js      # 12-plans.sql: owner plan / 7-day trial, writes refused by SQL after the trial (app role and service key), reads kept, active/past-due/grace, plan owner writes at any status and date, property limit and rule B, read-only exceptions, her page paused, admin functions + append-only audit
    node tests/test_legal_pages.js       # v73: the four pages (draft, version = SQL, contact, roles, sub-processors, processing terms, refunds), runbook, region note, links from the app
    STAYLOG_PG="…" node tests/test_legal_sql.js      # 11-legal.sql: pending / accept for one's own login, a new version asked again, the staff notice and its acknowledgement
    node tests/test_onboarding_app.js    # phase 9 app (+ v73: the tick on the Welcome sheet, the accept sheet for members, ⋯ → Terms, privacy and contact): Account settings (saved, code not sent, money and who-pays follow), Invite a new owner (platform admin), #start= sheet + code suggestion + sign-in, pasted start link, first-run guide (new accounts only, ticks, hide), managers see none
    STAYLOG_PG="…" node tests/test_onboarding_sql.js   # 10-onboarding.sql: platform invites by admins only, open_account (service key only, atomic, refusals), account settings checks, code never changes
    node tests/test_notify_team.js       # phase 8: routing by property and permission, own inbox row + badge, her marks by manage_staff, a device's own alerts, hourly per time zone and currency, one account failing, Send test to this device only
    node tests/test_ical_server.js       # phase 7: the import on the server — same plan as the phone (400 cases), bookings written, echoes, cancelled stays, moved/gone, version guard, announced once (cut short, notify down), parallel/deadline/cap, Import now throttle, one account failing, time zone, old model
    STAYLOG_PG="…" node tests/test_ical_server_sql.js   # 09-calendar.sql: twice, announced backfill only once, ical_runs owner-only, min_version 68
    STAYLOG_PG="…" node tests/test_cutover_sql.js    # 05-migrate.sql + rollback-cutover.sql: account, rows, placeholders, prune, copy, switch, her page on stay, read-only old tables, rollback, again
    STAYLOG_PG="…" node tests/test_stay_sql.js       # phase 1 `stay` schema: twice, check.sql ok, accounts/managers/staff access, composite keys, apply_change versions, receipts (concurrent), money, wages/utensils/undo/re-pricing on the server, her functions, rollback
    STAYLOG_PG="…" node tests/test_security_sql.js   # security-v60.sql: owners only, staff/stranger locked out, her page works, owner match, mark ids, refuses to lock out
    node tests/test_cancel.js            # no Delete; Cancel confirms + Undo; checked-out disabled; cancelled import stays cancelled over drains; excluded from revenue/occupancy
    node tests/test_glass.js             # clear glass bar: tint ≤ 0.15, blur ≤ 4px, halo, page seen through, solid with reduced transparency, label contrast from pixels
    node tests/test_tabbar.js            # floating tab bar: 34px home indicator, light/dark, 44px targets, last card clear, ⋯ + dot, shrink on scroll, reduced motion
    node tests/test_safe_area.js         # 47px status bar: header ⋯ and bell below it and tappable, light/dark, PIN, sheets, month picker, toast, staff.html
    node tests/test_inbox.js             # Notifications screen: bell, groups, tap → link + read, Mark all read + badge, Done per type, Still to do, Not delivered, offline, setAppBadge
    node tests/test_push_keys.js         # STAYLOG_REAL_VAPID_PRIVATE=… also searches for your real private key
    STAYLOG_PG="…" node tests/test_push_sql.js       # push.sql + inbox.sql: twice; owner-only; read_at the owner's only write; no TRUNCATE
    STAYLOG_PG="…" node tests/test_payment_sql.js    # payment-details.sql: constraints, owner-only
    STAYLOG_PG="…" node tests/test_utensils_sql.js   # all four scripts in order; the once-a-day, present-first and undo rules
    STAYLOG_PG="…" node tests/test_checkout_sql.js   # setup.sql + attendance.sql + checkout-wage.sql; her staff_standing
    STAYLOG_PG="-h <socket dir> -p <port> -U postgres" node tests/test_ical_sql.js   # skips without a Postgres; setup.sql + ical.sql + ical-connected.sql: access, the report, column grants

## Writing one

- Each test is a plain Node script: Playwright for the app (a local static
  server, `vendor/supabase.umd.js` stubbed, every outside host aborted), a fake
  `fetch` for the Edge Functions, `psql` for SQL.
- A test that loads `cloud.js`, `sync.js` or `backup.js` on its own loads
  `util.js` first, as `index.html` does.
- Dates: build them relative to now (`D(n)`), never a fixed day that will
  pass (a fixed invite expiry failed on its own day, v80). Where "the same
  day" matters, place times by the IST calendar.
- Add the new file to the list above, and to `CLAUDE.md` if it guards a rule.
