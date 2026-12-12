# notify — reminders and the inbox (since v82: the new model)

Sends push notifications and writes each one to the in-app inbox:

| alert | when | to whom |
|---|---|---|
| attendance, utensils | she marks it (a fresh mark only; webhook) | members who manage staff and hold her property |
| newBookings | the calendar import finds a reservation (from `ical-sync`) | members who hold the property |
| arrivals | a guest arrives tomorrow | members who hold the property |
| balances | money due at check-out tomorrow, from guests who pay you directly | members who hold the property and may see money |
| backup | no encrypted backup in 3 days | owners |
| stale | a device's changes have waited over 2 days to go up | that device's person |
| syncConflict | a device has a change to look at | that device's person |
| trial | the free trial ends tomorrow | owners |
| deletion | the account will be deleted: at 150 and 173 days of read-only, and in the last 7 days of a deletion its owner asked for | owners (read-only accounts get this, nothing else) |
| test | **Send test** in the app's ⋯ menu | only the device that asked |

They are reminders only: everything they point at is already on Home and on
the booking. Each person's own switches (⋯ menu) decide what they get.
"Tomorrow" and 9 AM are each account's own clock.

The function reads `public.app_status.model` on every request; **if it cannot
be read it sends nothing** and answers 503 (v80). Accounts whose plan has
ended get nothing. A call made for every account failing stops the run (500,
logged); one account failing is logged and listed in the answer (`failed`),
and the others still go.

## Setup (done; for a new project)

1. SQL: the `stay` scripts in order (`supabase/README.md`).
2. Keys: `tools/vapid-keys.html` makes a pair in the browser (or
   `npx web-push generate-vapid-keys`). **Once**: a new pair means every device
   turns notifications on again. The private key goes only into Supabase.
3. Secrets: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`
   (`mailto:` + an address), `PUSH_CRON_SECRET` (a long random value).
4. Deploy: Edge Functions → `notify` → paste `index.ts` → Deploy → **Verify
   JWT off** (it checks its callers: the `x-cron-secret` header, or a signed-in
   member for Send test).
5. Cron: **hourly**, `0 * * * *`, POST to `notify`, body `{"job":"daily"}`,
   header `x-cron-secret` = `PUSH_CRON_SECRET`. Each reminder still goes once
   a day (its key carries the date); a missed hour is caught by the next.
   `{"job":"daily","force":true}` runs every account now.
6. Webhooks (Database → Webhooks), both to `notify`, POST, Insert and Update,
   header `x-cron-secret` = `PUSH_CRON_SECRET`: on table **`stay.attendance`**
   and on **`stay.utensil_marks`**. (After a rollback: `public.attendance` and
   `public.utensil_marks`.) New bookings need no webhook: `ical-sync` calls
   notify itself.
7. The public key in the app: `cloud-config.js` → `vapidPublicKey` (a
   release).
8. On an iPhone (iOS 16.4+): open StayLog **from the Home Screen icon**, not a
   Safari tab → ⋯ → Turn on notifications → Allow → Send test.

## When something is wrong

- **Send test: "the notify function is not deployed"** — step 4.
- **"Not set up yet — the public key is missing"** — step 7.
- **A reminder shows "Not delivered"** — no device took it; turn notifications
  on again from the ⋯ menu. It is retried the next time it comes up.
- **The test sends but nothing appears** — Settings → Notifications → StayLog,
  and Focus modes; the public key in `cloud-config.js` and in the secret must
  be the pair of the private key.
- **Nothing at 9 AM** — Integrations → Cron → the job's history. The reply
  lists what was done per alert (`turned off`, `already sent`, `no devices`),
  `skipped` read-only accounts and `failed` ones; a 503 means
  `public.app_status` could not be read.
- Each reminder is claimed once in `stay.push_log`, so a cron that fires twice
  is harmless. A device the push service reports gone is removed; the app adds
  it back when next opened, if notifications are still allowed.
