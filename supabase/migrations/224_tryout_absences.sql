-- 224_tryout_absences.sql
-- Tryout pool attendance now works like regular practices: everyone in the
-- pool is assumed to be there, and the coach marks who isn't.
--
-- tryout_attendance keeps its shape. What changes is what a row means:
--   before: a row (present = true) meant "showed up", so once anyone was
--           marked, everyone unmarked counted as missing
--   now:    a row with present = false means "not here"; no row = here
--
-- Anything already saved under the old meaning is converted so nobody's
-- attendance changes: at a practice where some kids were marked present,
-- every other active pool kid is recorded as absent. Then the old
-- "present" rows are removed, since "here" is now the default.
-- Safe to run twice.

do $$
begin
  if exists (select 1 from public.tryout_attendance where present) then
    insert into public.tryout_attendance (practice_id, tryout_player_id, present, program_id)
    select pr.id, tp.id, false, pr.program_id
    from (select distinct practice_id from public.tryout_attendance where present) marked
    join public.practices pr on pr.id = marked.practice_id
    left join public.practice_weeks w on w.id = pr.week_id
    join public.tryout_players tp
      on tp.program_id = pr.program_id
     and tp.status <> 'cut'
     and (tp.season_id is null or w.season_id is null or tp.season_id = w.season_id)
    where not exists (
      select 1 from public.tryout_attendance x
      where x.practice_id = pr.id and x.tryout_player_id = tp.id
    )
    on conflict (practice_id, tryout_player_id) do nothing;

    delete from public.tryout_attendance where present;
  end if;
end $$;

alter table public.tryout_attendance alter column present set default false;

comment on table public.tryout_attendance is
  'Tryout pool absences: a row with present = false means that pool kid missed that tryout practice. No row means they were there (SQL 224).';

-- Check: should be 0 (no leftover "present" rows).
select 'tryout present rows left' as item, count(*)::text as value
from public.tryout_attendance where present;
