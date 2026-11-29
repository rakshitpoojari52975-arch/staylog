-- ─────────────────────────────────────────────────────────────────────────────
-- StayLog — v76: the day a wage was paid, on her page.
-- After 13-billing.sql. Safe to run twice. Changes nothing since v80.
--
-- v76 redefined stay.staff_standing() here (her paydays, last_payout by
-- paid_on, paid_undated). Since v80 that definition lives in
-- 02-functions.sql, the only one, so re-running 02 can no longer put an older
-- one back. This file is kept so the run order 01 → 17 stays the same, and
-- does nothing.
-- ─────────────────────────────────────────────────────────────────────────────
select 'her paydays (now in 02-functions.sql)' as "check",
       case when position('paydays' in pg_get_functiondef('stay.staff_standing()'::regprocedure)) > 0
            then 'ok' else 'PROBLEM — run 02-functions.sql again' end as result;

-- No function in `stay` may be executed by PUBLIC or anon (v80; see 02).
do $np$ begin perform stay.no_public_execute(); end $np$;
