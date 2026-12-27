-- 243_share_scouting_film.sql
-- Sharing scouting film with players, and how much of it they watch.
--
-- Sharing: a coach shares a film link from the Scouting calendar with the
-- teams they pick (Varsity only, say), with an optional note ("watch their
-- press breaks"). Players on those teams can then see that one link and
-- which game it's from -- nothing else about scouting (other links, who's
-- scouting, rankings, notes) opens up to them.
--
-- Watching: one row per player, film and day.
--   seconds -- YouTube films play inside the app, and only the time a film
--              is actually PLAYING counts (paused or left sitting doesn't).
--   opens   -- every time they open it; for Hudl / Drive / NFHS links,
--              which play somewhere else, that's all the app can know.
-- Coaches in the program see everyone's; a player sees their own. Nobody
-- writes to it directly: record_film_watch() always records the signed-in
-- player, only for a film shared with their team, and caps each send.
--
-- Safe to run more than once.

-- ── 1. Sharing ──────────────────────────────────────────────

alter table public.scouting_videos add column if not exists shared_roster_ids uuid[] not null default '{}';
alter table public.scouting_videos add column if not exists player_note text
  check (player_note is null or length(player_note) <= 200);
alter table public.scouting_videos add column if not exists shared_at timestamptz;

create index if not exists scouting_videos_shared_idx on public.scouting_videos using gin (shared_roster_ids);

-- The signed-in person's teams: home team plus any extra (swing) teams.
create or replace function public.my_roster_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_remove(array_prepend(p.home_roster_id, coalesce(p.extra_roster_ids, '{}')), null), '{}')
  from public.profiles p where p.id = auth.uid()
$$;
revoke all on function public.my_roster_ids() from public, anon;
grant execute on function public.my_roster_ids() to authenticated;

-- Players read a film shared with one of their teams...
drop policy if exists "players_read_shared" on public.scouting_videos;
create policy "players_read_shared" on public.scouting_videos
  for select to authenticated
  using (shared_roster_ids && public.my_roster_ids());

-- ...and the game it's from (date and teams), nothing more.
drop policy if exists "players_read_shared_game" on public.scouting_games;
create policy "players_read_shared_game" on public.scouting_games
  for select to authenticated
  using (exists (
    select 1 from public.scouting_videos v
    where v.scouting_game_id = scouting_games.id and v.shared_roster_ids && public.my_roster_ids()
  ));

-- ── 2. Watching ─────────────────────────────────────────────

create table if not exists public.film_watch_time (
  id           bigserial primary key,
  program_id   uuid references public.programs(id) on delete cascade,
  player_id    uuid not null references public.profiles(id) on delete cascade,
  video_id     uuid references public.scouting_videos(id) on delete cascade,
  day          date not null,
  seconds      integer not null default 0 check (seconds >= 0),
  opens        integer not null default 0 check (opens >= 0),
  last_at      timestamptz not null default now(),
  unique (player_id, video_id, day)
);
create index if not exists film_watch_time_video_idx on public.film_watch_time (video_id);
create index if not exists film_watch_time_program_day_idx on public.film_watch_time (program_id, day);

alter table public.film_watch_time enable row level security;
revoke all on public.film_watch_time from anon;
grant select on public.film_watch_time to authenticated;

drop policy if exists film_watch_time_staff_read on public.film_watch_time;
create policy film_watch_time_staff_read on public.film_watch_time for select
  using (public.is_platform_admin(auth.uid()) or public.is_program_staff(program_id, auth.uid()));

drop policy if exists film_watch_time_own_read on public.film_watch_time;
create policy film_watch_time_own_read on public.film_watch_time for select
  using (player_id = auth.uid());
-- No insert/update/delete policies: only record_film_watch() writes.

create or replace function public.record_film_watch(
  p_video uuid, p_seconds integer, p_opens integer, p_day date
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
  if uid is null or p_video is null then return; end if;
  if coalesce(p_seconds, 0) <= 0 and coalesce(p_opens, 0) <= 0 then return; end if;
  -- Only a film shared with one of their teams (a coach previewing it isn't counted).
  select v.program_id into pid from public.scouting_videos v
   where v.id = p_video and v.shared_roster_ids && public.my_roster_ids();
  if not found then return; end if;
  if d < current_date - 1 or d > current_date + 1 then d := current_date; end if;
  insert into public.film_watch_time (program_id, player_id, video_id, day, seconds, opens, last_at)
  values (pid, uid, p_video, d,
    least(greatest(coalesce(p_seconds, 0), 0), 900),   -- one send covers at most 15 minutes
    least(greatest(coalesce(p_opens, 0), 0), 5),
    now())
  on conflict (player_id, video_id, day) do update
    set seconds = film_watch_time.seconds + excluded.seconds,
        opens = film_watch_time.opens + excluded.opens,
        last_at = now();
end;
$$;

revoke all on function public.record_film_watch(uuid, integer, integer, date) from public, anon;
grant execute on function public.record_film_watch(uuid, integer, integer, date) to authenticated;

notify pgrst, 'reload schema';

-- Check (expect 4 rows): the two player read policies and the two on film_watch_time.
select tablename, policyname from pg_policies
 where (tablename in ('scouting_videos', 'scouting_games') and policyname like 'players_read%')
    or tablename = 'film_watch_time'
 order by 1, 2;
