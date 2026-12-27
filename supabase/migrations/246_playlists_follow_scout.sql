-- 246_playlists_follow_scout.sql
-- Clip playlists now belong to a team's page (Scout -> Cambridge), and
-- players get a team's playlists when they can see that team's scout sheet:
-- once a sheet for that team is published, the playlists show for players,
-- with no separate sharing step. Run AFTER 244.
--
--   * film_playlists.opponent_id: the team page it lives on. Filled in for
--     playlists you've already made, from the team name they were given.
--   * Players can read a playlist (and its clips) when that team has a
--     published scout sheet. Playlists already shared with teams stay
--     visible to those teams too.
--   * Players' watch time on those playlists still counts (coaches' doesn't).
--
-- Safe to run more than once.

alter table public.film_playlists add column if not exists opponent_id uuid references public.opponents(id) on delete set null;
create index if not exists film_playlists_opponent_idx on public.film_playlists (opponent_id);

-- Playlists made before this: match the team name they were given to a team
-- page ("Cambridge Rindge-Latin" = "Cambridge Rindge & Latin High School").
create or replace function public._team_key(p text) returns text
language sql immutable as $$
  select regexp_replace(
           regexp_replace(lower(coalesce(p, '')), '[\s,-]+(high\s+school|h\.?\s?s\.?|high|school)$', ''),
           '[^a-z0-9]', '', 'g')
$$;

update public.film_playlists fp
   set opponent_id = o.id
  from public.opponents o
 where fp.opponent_id is null and fp.opponent is not null
   and o.program_id = fp.program_id
   and public._team_key(o.name) = public._team_key(fp.opponent);

-- Players: a team's playlists once that team has a published scout sheet.
drop policy if exists "players_read_published_scout" on public.film_playlists;
create policy "players_read_published_scout" on public.film_playlists
  for select to authenticated
  using (opponent_id is not null and exists (
    select 1 from public.scout_sheets s
    where s.opponent_id = film_playlists.opponent_id and s.status = 'published'
  ));

-- Clips: whenever you can see their playlist.
drop policy if exists "players_read_shared" on public.film_clips;
drop policy if exists "players_read_visible" on public.film_clips;
create policy "players_read_visible" on public.film_clips
  for select to authenticated
  using (exists (select 1 from public.film_playlists p where p.id = film_clips.playlist_id));

-- Watch time: a player of this program, on a playlist they can see.
create or replace function public.record_playlist_watch(
  p_playlist uuid, p_seconds integer, p_opens integer, p_day date
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  pid uuid;
  d   date := coalesce(p_day, current_date);
begin
  if uid is null or p_playlist is null then return; end if;
  if coalesce(p_seconds, 0) <= 0 and coalesce(p_opens, 0) <= 0 then return; end if;
  select p.program_id into pid from public.film_playlists p
   where p.id = p_playlist
     -- One of the program's players (a coach previewing isn't counted)...
     and exists (select 1 from public.rosters r where r.id = any(public.my_roster_ids()) and r.program_id = p.program_id)
     -- ...who can see it: shared with their team, or the team's scout sheet is published.
     and (p.shared_roster_ids && public.my_roster_ids()
          or (p.opponent_id is not null and exists (
                select 1 from public.scout_sheets s where s.opponent_id = p.opponent_id and s.status = 'published')));
  if not found then return; end if;
  if d < current_date - 1 or d > current_date + 1 then d := current_date; end if;
  insert into public.film_watch_time (program_id, player_id, playlist_id, day, seconds, opens, last_at)
  values (pid, uid, p_playlist, d,
    least(greatest(coalesce(p_seconds, 0), 0), 900),
    least(greatest(coalesce(p_opens, 0), 0), 5),
    now())
  on conflict (player_id, playlist_id, day) where playlist_id is not null do update
    set seconds = film_watch_time.seconds + excluded.seconds,
        opens = film_watch_time.opens + excluded.opens,
        last_at = now();
end;
$$;

revoke all on function public.record_playlist_watch(uuid, integer, integer, date) from public, anon;
grant execute on function public.record_playlist_watch(uuid, integer, integer, date) to authenticated;

notify pgrst, 'reload schema';

-- Check: playlists and the team page they're on (opponent blank = no team page matched).
select fp.title, o.name as team_page from public.film_playlists fp left join public.opponents o on o.id = fp.opponent_id order by fp.created_at;
