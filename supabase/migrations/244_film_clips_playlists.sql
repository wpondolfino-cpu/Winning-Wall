-- 244_film_clips_playlists.sql
-- Clips and playlists from YouTube film. Run AFTER 243.
--
-- A clip is "this YouTube video, from 4:12 to 4:31", with a name and an
-- optional note. Nothing is cut or downloaded: the app's YouTube player
-- starts and stops at those seconds. A playlist is clips in order (from
-- any number of games), shared with the teams the coach picks, the same
-- way a single film is (243). Players on those teams can watch them; their
-- watch time (only while a clip is playing) goes in film_watch_time.
--
-- Coaches in the program make and change them; players only read the
-- playlists shared with their team and those playlists' clips.
--
-- Safe to run more than once.

-- ── 1. Playlists and clips ──────────────────────────────────

create table if not exists public.film_playlists (
  id                uuid primary key default gen_random_uuid(),
  program_id        uuid references public.programs(id) on delete cascade,
  title             text not null check (length(trim(title)) > 0 and length(title) <= 80),
  -- The team this is about (optional), so it shows on that team's scout sheet.
  opponent          text check (opponent is null or length(opponent) <= 80),
  player_note       text check (player_note is null or length(player_note) <= 200),
  shared_roster_ids uuid[] not null default '{}',
  shared_at         timestamptz,
  created_by        uuid references public.profiles(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table if not exists public.film_clips (
  id               uuid primary key default gen_random_uuid(),
  program_id       uuid references public.programs(id) on delete cascade,
  playlist_id      uuid not null references public.film_playlists(id) on delete cascade,
  youtube_id       text not null check (youtube_id ~ '^[A-Za-z0-9_-]{6,20}$'),
  start_seconds    numeric(8,1) not null check (start_seconds >= 0),
  end_seconds      numeric(8,1) not null,
  title            text not null check (length(trim(title)) > 0 and length(title) <= 80),
  note             text check (note is null or length(note) <= 200),
  -- The Scouting calendar film it came from, if it did.
  source_video_id  uuid references public.scouting_videos(id) on delete set null,
  sort_order       integer not null default 0,
  created_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  check (end_seconds > start_seconds and end_seconds - start_seconds <= 900)
);
create index if not exists film_clips_playlist_idx on public.film_clips (playlist_id, sort_order);
create index if not exists film_playlists_shared_idx on public.film_playlists using gin (shared_roster_ids);

do $$
declare t text;
begin
  foreach t in array array['film_playlists', 'film_clips'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('drop trigger if exists set_program_id on public.%I', t);
    execute format('create trigger set_program_id before insert on public.%I for each row execute function public.set_program_id()', t);
    execute format('drop policy if exists "staff_all" on public.%I', t);
    execute format($p$
      create policy "staff_all" on public.%I
        for all to authenticated
        using (public.is_program_staff(program_id, auth.uid()))
        with check (public.is_program_staff(program_id, auth.uid()))
    $p$, t);
    perform public.add_program_scope(t);
  end loop;
end $$;

drop policy if exists "players_read_shared" on public.film_playlists;
create policy "players_read_shared" on public.film_playlists
  for select to authenticated
  using (shared_roster_ids && public.my_roster_ids());

drop policy if exists "players_read_shared" on public.film_clips;
create policy "players_read_shared" on public.film_clips
  for select to authenticated
  using (exists (
    select 1 from public.film_playlists p
    where p.id = film_clips.playlist_id and p.shared_roster_ids && public.my_roster_ids()
  ));

-- ── 2. Watch time for playlists ─────────────────────────────

alter table public.film_watch_time add column if not exists playlist_id uuid references public.film_playlists(id) on delete cascade;
create unique index if not exists film_watch_time_playlist_day_idx
  on public.film_watch_time (player_id, playlist_id, day) where playlist_id is not null;
create index if not exists film_watch_time_playlist_idx on public.film_watch_time (playlist_id);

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
  -- Only a playlist shared with one of their teams (a coach previewing isn't counted).
  select p.program_id into pid from public.film_playlists p
   where p.id = p_playlist and p.shared_roster_ids && public.my_roster_ids();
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

-- Check (expect 6 rows): staff, player and program-scope rules on both tables.
select tablename, policyname from pg_policies where tablename in ('film_playlists', 'film_clips') order by 1, 2;
