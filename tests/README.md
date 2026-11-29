# StayLog tests

These live in the repository so they survive. An earlier set of nineteen was
kept outside it and was lost when the machine running them was reset.

    npm i -D playwright            # once (match the installed Chromium if it complains)
    node tests/test_sw_routes.js   # no browser — the caching rule
    node tests/test_sw_live.js     # real worker, real Supabase client, fake database
    node tests/test_sw_upgrade.js  # from the broken worker to the fixed one
    node tests/test_att_gap.js     # attendance → expense reconciliation
    node tests/test_pay_loan.js    # Pay sheet: loan instalment taken out of wages
    node tests/test_sync_brake.js  # sync stops and asks before deleting an unusual number of rows
    node tests/test_sw_mismatch.js # banner when the running worker is another release's
    node tests/test_ical_function.js  # the ical-sync Edge Function, in Node, fake network
    node tests/test_ical_import.js    # calendar events → bookings, mirrors, double bookings
    STAYLOG_PG="-h /tmp -p 5432 -U postgres" node tests/test_ical_sql.js
                                      # setup.sql + ical.sql on a real Postgres: access rules and
                                      # supabase/ical-report.sql; skips without one
    node tests/test_checkout_wage.js  # checkout-day wages: the rule, re-pricing, sync, her page
    STAYLOG_PG="-h /tmp -p 5432 -U postgres" node tests/test_checkout_sql.js
                                      # checkout-wage.sql after setup.sql + attendance.sql; skips without one
    node tests/test_utensils.js       # utensil cleaning: the expense, holding, both lines, her page, house notes untouched
    STAYLOG_PG="-h /tmp -p 5432 -U postgres" node tests/test_utensils_sql.js
                                      # utensils.sql after the other three: once a day, present first, undo; skips without one
    node tests/test_payment.js        # payment details: who gets them, the balance, QR, receipt offer, repo scan
    STAYLOG_PG="-h /tmp -p 5432 -U postgres" node tests/test_payment_sql.js
                                      # payment-details.sql after setup.sql; skips without one
    node tests/test_faceid.js         # Face ID unlock: PIN-gated setup and off, cancel falls back, Reset PIN clears it
    node tests/test_new_bookings.js   # "New booking" pushes: ical-sync and notify run together; once per stay; the tap
    node tests/test_minimal_cloud.js  # what a sync sends is the allowlist only; no pull; empty phone; brake vs. the first minimal sync
    STAYLOG_PG="-h /tmp -p 5432 -U postgres" node tests/test_purge_sql.js
                                      # every script, then minimal-cloud.sql + purge-private.sql; Laxmi's page before = after
    node tests/test_backup.js         # encrypted backup: real WebCrypto; round trip, wrong passphrase, no plaintext sent, restore, change passphrase
    node tests/test_payout.js         # Airbnb and other platforms: one-tap "Mark payout received", Undo; no receipt or message
    node tests/test_round_off.js      # round off up to ₹5 on Direct/Booking.com: form, Mark paid, receipt, revenue, CSV, sync, notify
    node tests/test_balance.js        # under ₹1 is paid: one balanceDue() everywhere, the notify alert too
    node tests/test_notify_function.js   # the notify Edge Function in Node: each alert only when its condition holds,
                                         # pushes decrypted (RFC 8291) and VAPID-verified (RFC 8292)
    node tests/test_push_app.js       # menu, subscribe/unsubscribe, quiet re-subscribe, deep links, sw.js push handlers
    node tests/test_ical_connected.js # per-feed "connected" setting and per-booking "Closed on …" for the still-open check
    node tests/test_inventory.js      # v60 Inventory screen: the figures the migration must match
    node tests/test_one_phone.js      # v60: one login per phone, one phone per account, retired detector, arrival instructions
    STAYLOG_PG="…" node tests/test_stay_sql.js       # phase 1: the new `stay` schema, access rules and server functions
    node tests/test_sync.js           # phase 2: the per-row sync engine, two devices against a stand-in for `stay` (+ real apply_change with STAYLOG_PG)
    node tests/test_sync_app.js       # phase 2 in the app: hashed PIN, dormant until switch-over, own storage, Sync panel + Use mine, server receipts
    node tests/test_property_data.js  # phase 4: properties as data (+ 06-property-texts.sql with STAYLOG_PG)
    node tests/test_staff_page.js     # phase 5: the staff page
    node tests/test_staff_app.js      # phase 5: staff in the app
    node tests/test_staff_login_function.js   # phase 5: the staff-login Edge Function
    STAYLOG_PG="…" node tests/test_staff_sql.js      # phase 5: 07-staff.sql
    node tests/test_team_app.js       # phase 6: the team in the app
    node tests/test_team_invite_function.js   # phase 6: the team-invite Edge Function
    STAYLOG_PG="…" node tests/test_team_sql.js       # phase 6: 08-team.sql
    node tests/test_checkboxes.js     # v66: checkboxes show their tick
    node tests/test_move_app.js       # phase 3: Move to the new system — copy, compare, switch, another phone joins, rollback
    node tests/test_notify_stay.js    # phase 3: notify over `stay`
    node tests/test_cleanup.js        # v81: util.js, dead code gone, texts from data
    node tests/test_forms_sync.js     # v80: open forms survive a sync; status once per render; no phone re-pricing in the new model; one return handler
    node tests/test_function_helpers.js   # v80/v81: the helpers copied between Edge Functions are identical (sameText, CORS, json, REST client, fnv, icalBookingId, inPool)
    STAYLOG_PG="…" node tests/test_sql_rerun.js   # v80: re-running any stay/ script changes nothing; one definition each; nothing open to PUBLIC
    node tests/test_calendar.js       # v79: the Bookings calendar
    node tests/test_encryption_app.js # v78: encrypted columns in the app
    STAYLOG_PG="…" node tests/test_encryption_sql.js # v78: 16-encryption.sql
    node tests/test_privacy_app.js    # v77: Aadhaar, notes, support access, activity, retired sync
    STAYLOG_PG="…" node tests/test_privacy_sql.js    # v77: 15-privacy.sql
    node tests/test_paid_on.js        # v76: the day a wage was paid, in the app
    STAYLOG_PG="…" node tests/test_paid_on_sql.js    # v76: 14-paid-on.sql
    node tests/test_billing_app.js    # v75: paying for a plan in the app
    node tests/test_billing_function.js   # v75: the billing Edge Function
    STAYLOG_PG="…" node tests/test_billing_sql.js    # v75: 13-billing.sql
    node tests/test_secrets.js        # v75: no server secret in any file or commit
    node tests/test_plans_app.js      # v74: plans, trial and read-only in the app
    STAYLOG_PG="…" node tests/test_plans_sql.js      # v74: 12-plans.sql
    node tests/test_legal_pages.js    # v73: legal pages and documents
    STAYLOG_PG="…" node tests/test_legal_sql.js      # v73: 11-legal.sql
    node tests/test_onboarding_app.js # phase 9: onboarding in the app
    STAYLOG_PG="…" node tests/test_onboarding_sql.js   # phase 9: 10-onboarding.sql
    node tests/test_notify_team.js    # phase 8: notifications for the team
    node tests/test_ical_server.js    # phase 7: the calendar import on the server (ical-sync makes the bookings)
    STAYLOG_PG="…" node tests/test_ical_server_sql.js   # phase 7: 09-calendar.sql
    STAYLOG_PG="…" node tests/test_cutover_sql.js    # phase 3: 05-migrate.sql, the switch, rollback-cutover.sql
    STAYLOG_PG="…" node tests/test_security_sql.js   # security-v60.sql: owners only; her page still works
    node tests/test_cancel.js         # bookings cancelled, never deleted: Cancel + Undo, checked-out disabled, cancelled imports stay cancelled
    node tests/test_glass.js          # the tab bar's glass: translucent, seen through, solid fallback, label contrast measured from pixels
    node tests/test_tabbar.js         # the floating tab bar and ⋯: 34px home indicator simulated, light/dark, shrink on scroll
    node tests/test_safe_area.js      # the top safe area (47px simulated): header, PIN screen, sheets, month picker, toast, staff.html
    node tests/test_inbox.js          # the Notifications screen: bell count, groups, tap → link + read, Mark all read + badge,
                                      # Done per alert type, Still to do, Not delivered, offline "As of", sw.js setAppBadge
    node tests/test_push_keys.js      # the VAPID private key is in no file, commit or bundle
    STAYLOG_PG="-h /tmp -p 5432 -U postgres" node tests/test_push_sql.js
                                      # push.sql + inbox.sql after setup.sql: twice, owner-only, read_at the only owner write, no TRUNCATE

`fixtures/sw-before-fix.js` is the service worker that cached the Supabase API.
It is kept so `test_sw_upgrade.js` can prove the fix recovers from it.

None of this needs uploading to GitHub Pages — the app never loads it.
