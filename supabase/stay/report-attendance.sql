-- ─────────────────────────────────────────────────────────────────────────────
-- StayLog · her marks and what became of them (the new system, `stay`)
--
-- Read-only: nothing here changes a row. Run any part in the SQL editor.
-- Dates and times are in each account's own time zone. Since v82; it
-- replaces the old check-attendance.sql and why-no-expense.sql (archive/).
--
-- How it works now: her mark makes its wage line on the server at once
-- (stay.process_mark): `wag_<staff>_<yyyymmdd>` for attendance, the mark's own
-- id for utensils, and the mark is stamped with that line's id (expense_id).
-- A mark with no line is "held": her daily wage (or utensil rate) is not set.
-- Setting it in the app releases it (stay.process_pending). Phones play no
-- part in this any more.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── A. The last 30 days, with a verdict for each mark ───────────────────────
select ac.name                                                        as account,
       s.name                                                         as staff,
       m.date,
       m.kind,
       to_char(m.marked_at at time zone ac.time_zone, 'DD Mon, HH12:MI am') as marked_at,
       e.amount,
       case when e.id is null then null when e.paid then 'paid' else 'unpaid' end as line,
       case
         when m.deleted_at is not null then 'Undone by her. Nothing is owed for this day.'
         when e.id is not null and e.deleted_at is null and e.paid
           then 'Done, and paid' || coalesce(' on ' || to_char(e.paid_on, 'DD Mon'), '') || '.'
         when e.id is not null and e.deleted_at is null then 'Done: an unpaid line of ' || e.amount || '.'
         when e.id is not null then 'The line was removed on purpose. It stays removed.'
         else 'Held: no ' || case when m.kind = 'utensils' then 'utensil rate' else 'daily wage' end
              || ' set for her. Set it in the app (Loans → Staff → her name); the line is made then.'
       end                                                            as verdict
from (select account_id, id, staff_id, date, marked_at, deleted_at, expense_id, 'attendance' as kind from stay.attendance
      union all
      select account_id, id, staff_id, date, marked_at, deleted_at, expense_id, 'utensils' from stay.utensil_marks) m
join stay.accounts ac on ac.id = m.account_id
join stay.staff s     on s.account_id = m.account_id and s.id = m.staff_id
left join stay.expenses e
       on e.account_id = m.account_id
      and e.id = coalesce(m.expense_id, case when m.kind = 'attendance' then 'wag_' || m.staff_id || '_' || to_char(m.date, 'YYYYMMDD') else m.id end)
where m.date >= (now() at time zone ac.time_zone)::date - 30
order by ac.name, m.date desc, s.name, m.kind;


-- ── B. Days worked per month ─────────────────────────────────────────────────
select ac.name as account, s.name as staff, to_char(a.date, 'Mon YYYY') as month, count(*) as days_marked
from stay.attendance a
join stay.accounts ac on ac.id = a.account_id
join stay.staff s     on s.account_id = a.account_id and s.id = a.staff_id
where a.deleted_at is null
group by ac.name, s.name, date_trunc('month', a.date), to_char(a.date, 'Mon YYYY')
order by ac.name, date_trunc('month', a.date) desc, s.name;


-- ── C. Held marks (no rate set), oldest first ───────────────────────────────
select ac.name as account, s.name as staff, m.kind, m.date
from (select account_id, staff_id, date, deleted_at, expense_id, 'attendance' as kind from stay.attendance
      union all
      select account_id, staff_id, date, deleted_at, expense_id, 'utensils' from stay.utensil_marks) m
join stay.accounts ac on ac.id = m.account_id
join stay.staff s     on s.account_id = m.account_id and s.id = m.staff_id
where m.deleted_at is null and m.expense_id is null
order by m.date;


-- ── D. Marks and lines, counted (they should match, held ones apart) ─────────
select ac.name as account,
       (select count(*) from stay.attendance a where a.account_id = ac.id and a.deleted_at is null)                          as marks,
       (select count(*) from stay.attendance a where a.account_id = ac.id and a.deleted_at is null and a.expense_id is null) as held,
       (select count(*) from stay.expenses e where e.account_id = ac.id and e.deleted_at is null and e.id like 'wag!_%' escape '!') as wage_lines,
       (select coalesce(sum(amount), 0) from stay.expenses e
         where e.account_id = ac.id and e.deleted_at is null and e.id like 'wag!_%' escape '!')                             as wage_total
from stay.accounts ac
order by ac.name;


-- ── E. Did she mark today? ───────────────────────────────────────────────────
select ac.name as account, s.name as staff,
       coalesce((select 'yes, at ' || to_char(a.marked_at at time zone ac.time_zone, 'HH12:MI am')
                   from stay.attendance a
                  where a.account_id = ac.id and a.staff_id = s.id and a.deleted_at is null
                    and a.date = (now() at time zone ac.time_zone)::date), 'not yet') as marked_today
from stay.staff s
join stay.accounts ac on ac.id = s.account_id
where s.deleted_at is null
order by ac.name, s.name;

-- She can only mark today. For a day she forgot, add the line in the app:
-- do not insert a row here.
