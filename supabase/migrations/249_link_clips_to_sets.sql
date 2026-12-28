-- 249_link_clips_to_sets.sql
-- Link clips to a scout sheet's offense sets, BLOBs and SLOBs. Each set
-- keeps the list of clips linked to it (from the team's playlists); players
-- see "▶ Watch N clips" on the set once the sheet is published. The old
-- YouTube link box is replaced by "🎬 Link clips" (old links keep working).
-- Clips themselves don't change. Safe to run more than once.

alter table public.scout_offense_sets add column if not exists linked_clip_ids uuid[] not null default '{}';
alter table public.scout_specials     add column if not exists linked_clip_ids uuid[] not null default '{}';

notify pgrst, 'reload schema';

-- Check: should say "clip links ready | true"
select 'clip links ready' as check,
       (select count(*) from information_schema.columns
         where column_name = 'linked_clip_ids' and table_name in ('scout_offense_sets', 'scout_specials')) = 2 as ready;
