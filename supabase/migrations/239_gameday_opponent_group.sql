-- 239_gameday_opponent_group.sql
-- Game day sheets get an Opponent group: their sets, BLOBs and SLOBs, one
-- line of shorthand each ("Horns flare zoom"), typed or imported from a
-- scout sheet.
--
-- The only database change: a section's group may now be 'opponent'.
-- The calls themselves are ordinary calls (name + optional linked play),
-- so nothing else changes. Safe to run more than once.

do $$
declare c record;
begin
  -- The group rule was written inline in 138, so its name was made up by
  -- Postgres; find it rather than guess.
  for c in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace ns on ns.oid = rel.relnamespace
    where ns.nspname = 'public' and rel.relname = 'gameday_sections'
      and con.contype = 'c' and pg_get_constraintdef(con.oid) ilike '%group%'
  loop
    execute format('alter table public.gameday_sections drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.gameday_sections
  add constraint gameday_sections_group_check
  check ("group" in ('offense', 'blobsSlobs', 'defense', 'specials', 'opponent'));

notify pgrst, 'reload schema';
