-- 248_scout_key_bench.sql
-- Scout sheets: mark important bench players ("Key bench"), next to the
-- Start box. Starters show in bold, key bench players in italics -- on the
-- sheet and the printout. A player is one or the other, not both.
-- Safe to run more than once.

alter table public.scout_players add column if not exists is_key_bench boolean not null default false;

notify pgrst, 'reload schema';

-- Check: should say "key bench ready | true"
select 'key bench ready' as check,
       exists (select 1 from information_schema.columns
               where table_name = 'scout_players' and column_name = 'is_key_bench') as ready;
