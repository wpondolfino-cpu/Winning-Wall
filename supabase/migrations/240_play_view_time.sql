-- 240_play_view_time.sql
-- Film study time: how long players spend on plays, and on quizzes they
-- build themselves (Quiz myself).
--
-- Plays: while a player has a play open and on screen (and is actually
-- using it: counting pauses after two minutes with no touch), the app adds
-- up the seconds. One row per player, play, playbook (or none, for a play
-- shared on its own) and day, so any range can be totalled.
--
-- Quiz myself: the time a player spends taking a quiz they built, one row
-- per player and day, with how many they took. Only the time -- their
-- answers and scores are still never saved anywhere.
--
-- Who can see it: the program's coaches (and the platform admin) see
-- everyone's; a player sees only their own ("This week: 32m of film
-- study"). Nobody can write to either table directly. Time goes in only
-- through record_play_view() and record_self_quiz(), which always record
-- it as the signed-in person and cap each send, so nobody can add time to
-- someone else or pad their own.
--
-- Safe to run more than once.

-- ── Plays ───────────────────────────────────────────────────

create table if not exists public.play_view_time (
  id             bigserial primary key,
  program_id     uuid references public.programs(id) on delete cascade,
  player_id      uuid not null references public.profiles(id) on delete cascade,
  play_id        uuid not null references public.plays(id) on delete cascade,
  playbook_id    uuid references public.playbooks(id) on delete cascade,
  -- The playbook, or all zeros for "on its own": one row per day either way.
  playbook_key   uuid generated always as (coalesce(playbook_id, '00000000-0000-0000-0000-000000000000'::uuid)) stored,
  day            date not null,
  seconds        integer not null default 0 check (seconds >= 0),
  opens          integer not null default 0 check (opens >= 0),
  last_viewed_at timestamptz not null default now(),
  unique (player_id, play_id, playbook_key, day)
);

create index if not exists play_view_time_playbook_idx on public.play_view_time (playbook_id, day);
create index if not exists play_view_time_play_idx on public.play_view_time (play_id, day);
create index if not exists play_view_time_program_day_idx on public.play_view_time (program_id, day);

alter table public.play_view_time enable row level security;

drop policy if exists play_view_time_staff_read on public.play_view_time;
create policy play_view_time_staff_read on public.play_view_time for select
  using (public.is_platform_admin(auth.uid()) or public.is_program_staff(program_id, auth.uid()));

drop policy if exists play_view_time_own_read on public.play_view_time;
create policy play_view_time_own_read on public.play_view_time for select
  using (player_id = auth.uid());
-- No insert/update/delete policies: only record_play_view() writes.

create or replace function public.record_play_view(
  p_play uuid, p_playbook uuid, p_seconds integer, p_opens integer, p_day date
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  pid uuid := public.current_program_id();
  d   date := coalesce(p_day, current_date);
begin
  if uid is null or p_play is null then return; end if;
  if coalesce(p_seconds, 0) <= 0 and coalesce(p_opens, 0) <= 0 then return; end if;
  if not exists (select 1 from public.plays where id = p_play) then return; end if;
  -- The device's own date (its time zone), but never far from today.
  if d < current_date - 1 or d > current_date + 1 then d := current_date; end if;
  insert into public.play_view_time (program_id, player_id, play_id, playbook_id, day, seconds, opens, last_viewed_at)
  values (
    pid, uid, p_play,
    case when p_playbook is not null and exists (select 1 from public.playbooks where id = p_playbook) then p_playbook end,
    d,
    least(greatest(coalesce(p_seconds, 0), 0), 900),   -- one send covers at most 15 minutes
    least(greatest(coalesce(p_opens, 0), 0), 5),
    now()
  )
  on conflict (player_id, play_id, playbook_key, day) do update
    set seconds = play_view_time.seconds + excluded.seconds,
        opens = play_view_time.opens + excluded.opens,
        last_viewed_at = now();
end;
$$;

revoke all on function public.record_play_view(uuid, uuid, integer, integer, date) from public, anon;
grant execute on function public.record_play_view(uuid, uuid, integer, integer, date) to authenticated;

-- ── Quiz myself ─────────────────────────────────────────────

create table if not exists public.self_quiz_time (
  id             bigserial primary key,
  program_id     uuid references public.programs(id) on delete cascade,
  player_id      uuid not null references public.profiles(id) on delete cascade,
  day            date not null,
  seconds        integer not null default 0 check (seconds >= 0),
  quizzes        integer not null default 0 check (quizzes >= 0),
  last_at        timestamptz not null default now(),
  unique (player_id, day)
);

create index if not exists self_quiz_time_program_day_idx on public.self_quiz_time (program_id, day);

alter table public.self_quiz_time enable row level security;

drop policy if exists self_quiz_time_staff_read on public.self_quiz_time;
create policy self_quiz_time_staff_read on public.self_quiz_time for select
  using (public.is_platform_admin(auth.uid()) or public.is_program_staff(program_id, auth.uid()));

drop policy if exists self_quiz_time_own_read on public.self_quiz_time;
create policy self_quiz_time_own_read on public.self_quiz_time for select
  using (player_id = auth.uid());

create or replace function public.record_self_quiz(
  p_seconds integer, p_quizzes integer, p_day date
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  pid uuid := public.current_program_id();
  d   date := coalesce(p_day, current_date);
begin
  if uid is null then return; end if;
  if coalesce(p_seconds, 0) <= 0 and coalesce(p_quizzes, 0) <= 0 then return; end if;
  if d < current_date - 1 or d > current_date + 1 then d := current_date; end if;
  insert into public.self_quiz_time (program_id, player_id, day, seconds, quizzes, last_at)
  values (pid, uid, d,
    least(greatest(coalesce(p_seconds, 0), 0), 900),
    least(greatest(coalesce(p_quizzes, 0), 0), 5),
    now())
  on conflict (player_id, day) do update
    set seconds = self_quiz_time.seconds + excluded.seconds,
        quizzes = self_quiz_time.quizzes + excluded.quizzes,
        last_at = now();
end;
$$;

revoke all on function public.record_self_quiz(integer, integer, date) from public, anon;
grant execute on function public.record_self_quiz(integer, integer, date) to authenticated;

notify pgrst, 'reload schema';

-- Check: both tables with their two read policies each (expect 4 rows).
select tablename, policyname from pg_policies where tablename in ('play_view_time', 'self_quiz_time') order by 1, 2;
