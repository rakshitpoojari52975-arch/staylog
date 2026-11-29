-- ─────────────────────────────────────────────────────────────────────────────
-- StayLog — v79: the UPI details encrypted too.
-- After 16-encryption.sql. Safe to run twice.
--
--   properties.upi_id, upi_payee, upi_qr are encrypted columns
--   (<column>_enc, the same key, the same trigger, opened by the same
--   stay.open_rows). Since v80 the columns, the list (stay.sealed_columns)
--   and the start / stop functions that work from it are all defined in
--   16-encryption.sql, once: re-running 16 can no longer put an older list
--   back. What is left here is the one thing only this release did: if
--   encryption had already been started, the UPI values already stored are
--   encrypted now (if not, they are when it starts).
-- ─────────────────────────────────────────────────────────────────────────────

do $s$
begin
  if (select sealing from stay.encryption_state where id = 1) then
    perform set_config('stay.guard', 'off', true);
    update stay.properties set upi_id = upi_id, upi_payee = upi_payee, upi_qr = upi_qr
     where upi_id is not null or upi_payee is not null or upi_qr is not null;
    perform set_config('stay.guard', 'on', true);
  end if;
end $s$;

-- No function in `stay` may be executed by PUBLIC or anon (v80; see 02).
do $np$ begin perform stay.no_public_execute(); end $np$;
