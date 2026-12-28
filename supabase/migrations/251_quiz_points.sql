-- 251_quiz_points.sql
--
-- Quiz points, and in-season leaderboard points for the top 3.
--
-- 1. Every answer earns points, worked out by the database (never the phone):
--                              short answers   check all / long answers
--      1,000 if right in            5s or less      10s or less
--        500 if right in            5-10s           10-20s
--        250 if right, slower
--          0 if wrong / time ran out
--    "Long" = check all that apply, or any answer over 40 characters (a
--    sentence). Each part of a two-part question is timed on its own.
--    (This file now includes what was 253.)
--    Check all that apply (SQL 250): those points times the share they
--    got (credit), so 2 of 5 in 7 seconds = 200.
--    The clock starts when the answers appear. Questions that play
--    something first (Name that play, a lead-up) stamp ready_at when the
--    answers show -- never later than the server's allowance for playing.
--    Film clip questions show their answers right away, while the clip
--    plays; their clock starts when the clip would end, so watching it
--    costs nothing and answering during it earns the full 1,000.
--
-- 2. A finished attempt's points are the total of its answers.
--
-- 3. Coach-assigned quizzes give IN-SEASON leaderboard points to the top
--    3: 3, 2, 1, added to their practice wins (Current tab: quizzes that
--    closed during the running competition; Season tab: all of them).
--    Each team is still ranked on its own. The offseason leaderboard and
--    its points are not touched at all.
--    Ranked by each player's FIRST finished attempt, as a share of the
--    points they could have earned (players can get different numbers of
--    questions -- matchups). Ties share a place; the next place is skipped.
--    Places are set once the quiz closes: its due date, or a scout quiz's
--    tip-off. A quiz with neither gets an "Award places" button.
--    No leaderboard of quiz scores anywhere.
--
-- Quizzes already past their due date when this runs are marked done
-- without awards, so nothing old is handed out retroactively.
-- New tables, columns and functions only -- nothing existing is re-made.
-- Safe to run more than once: running it again only updates the functions.
-- Old quizzes are only marked done the FIRST time it runs.

-- Is this the first run? (Remembered for the "old quizzes" step below.)
drop table if exists _ww251_first;
create temp table _ww251_first as
  select not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'quizzes' and column_name = 'places_awarded_at') as first_run;

-- ══ 1. Columns ═══════════════════════════════════════════════════
alter table public.quiz_answers  add column if not exists ready_at timestamptz;
alter table public.quiz_answers  add column if not exists points int;
alter table public.quiz_attempts add column if not exists points int;
alter table public.quizzes       add column if not exists places_awarded_at timestamptz;
alter table public.quizzes       add column if not exists places_skipped boolean not null default false;

-- Who placed: the in-season leaderboard adds these up, the player gets a
-- "You finished 2nd" notice, the coach sees them in results. Cleared with
-- practice wins when a season is archived and reset.
create table if not exists public.quiz_places (
  program_id  uuid references public.programs(id) on delete cascade,
  quiz_id     uuid not null references public.quizzes(id) on delete cascade,
  player_id   uuid not null references public.profiles(id) on delete cascade,
  place       int  not null,
  ww_points   int  not null,
  quiz_points int  not null,
  share       real not null,
  awarded_at  timestamptz not null default now(),
  primary key (quiz_id, player_id)
);
alter table public.quiz_places enable row level security;
drop policy if exists "quiz_places_read" on public.quiz_places;
create policy "quiz_places_read" on public.quiz_places for select
  using (player_id = auth.uid() or public.is_program_staff(program_id, auth.uid()));
drop policy if exists "quiz_places_staff_delete" on public.quiz_places;
create policy "quiz_places_staff_delete" on public.quiz_places for delete
  using (public.is_program_staff(program_id, auth.uid()));
select public.add_program_scope('quiz_places');
-- No write policies: only the award function writes.

-- ══ 2. Points for one answer ═════════════════════════════════════
-- How long a question plays before its answers show (same as the time-limit allowance).
create or replace function public.quiz_play_allowance(p_question uuid)
returns int language sql stable set search_path = public
as $$
  select coalesce((
    select case
      when (q.visual->>'hide_after')::boolean then 10 + 3 * greatest(1, coalesce(jsonb_array_length(q.visual->'frames'), 1))
      when jsonb_typeof(q.visual->'lead_frames') = 'array' and jsonb_array_length(q.visual->'lead_frames') > 0 then 30
      else 0 end
    from public.quiz_questions q where q.id = p_question), 0)
$$;

-- Whether a question takes longer to read and answer.
create or replace function public.quiz_is_long(p_question uuid)
returns boolean language sql stable set search_path = public
as $$
  select coalesce((select qtype = 'multi' from public.quiz_questions where id = p_question), false)
      or exists (select 1 from public.quiz_question_options where question_id = p_question and char_length(label) > 40)
$$;

create or replace function public.quiz_speed_points(p_seconds double precision, p_long boolean)
returns int language sql immutable
as $$
  select case
    when p_seconds <= case when p_long then 10 else 5 end then 1000
    when p_seconds <= case when p_long then 20 else 10 end then 500
    else 250 end
$$;

-- Stamps the points when an answer is locked in, whichever function locks it.
create or replace function public.quiz_answer_points_trg()
returns trigger language plpgsql set search_path = public
as $$
declare v_secs double precision; v_share real; v_clip double precision;
begin
  if new.answered_at is null or old.answered_at is not null then return new; end if;
  -- A film clip: the clock starts when it would end.
  select greatest(0, (q.visual->'clip'->>'end')::double precision - (q.visual->'clip'->>'start')::double precision)
    into v_clip from public.quiz_questions q where q.id = new.question_id and q.visual ? 'clip' and q.visual->'clip' is not null and jsonb_typeof(q.visual->'clip') = 'object';
  v_secs := extract(epoch from new.answered_at - coalesce(new.ready_at, new.served_at)) - coalesce(v_clip, 0);
  v_share := case when coalesce(new.timed_out, false) then 0
                  when new.is_correct then 1
                  when new.option_ids is not null then coalesce(new.credit, 0)
                  else 0 end;
  new.points := round(public.quiz_speed_points(greatest(0, v_secs), public.quiz_is_long(new.question_id)) * v_share);
  return new;
end $$;
drop trigger if exists quiz_answer_points on public.quiz_answers;
create trigger quiz_answer_points before update on public.quiz_answers
  for each row execute function public.quiz_answer_points_trg();

-- An attempt's total, when it finishes.
create or replace function public.quiz_attempt_points_trg()
returns trigger language plpgsql set search_path = public
as $$
begin
  if new.submitted_at is not null and old.submitted_at is null then
    new.points := coalesce((select sum(points) from public.quiz_answers where attempt_id = new.id), 0);
  end if;
  return new;
end $$;
drop trigger if exists quiz_attempt_points on public.quiz_attempts;
create trigger quiz_attempt_points before update on public.quiz_attempts
  for each row execute function public.quiz_attempt_points_trg();

-- The answers are on screen (after a play or lead-up). Only the first
-- stamp counts, and never later than the play's allowance.
create or replace function public.quiz_mark_ready(p_attempt uuid, p_question uuid)
returns void language plpgsql security definer set search_path = public
as $$
begin
  update public.quiz_answers x
     set ready_at = least(now(), x.served_at + make_interval(secs => public.quiz_play_allowance(p_question)))
    from public.quiz_attempts a
   where a.id = p_attempt and a.player_id = auth.uid()
     and x.attempt_id = a.id and x.question_id = p_question
     and x.ready_at is null and x.answered_at is null;
end $$;

-- After locking in: what that answer earned, and the running total.
create or replace function public.quiz_answer_points(p_attempt uuid, p_question uuid)
returns jsonb language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'points', coalesce((select x.points from public.quiz_answers x where x.attempt_id = a.id and x.question_id = p_question), 0),
    'total',  coalesce((select sum(x.points) from public.quiz_answers x where x.attempt_id = a.id), 0))
  from public.quiz_attempts a where a.id = p_attempt and a.player_id = auth.uid()
$$;

-- Answers from before this ran get their points too.
update public.quiz_answers x
   set points = round(public.quiz_speed_points(greatest(0, extract(epoch from x.answered_at - coalesce(x.ready_at, x.served_at))), public.quiz_is_long(x.question_id))
              * case when x.timed_out then 0 when x.is_correct then 1 when x.option_ids is not null then coalesce(x.credit, 0) else 0 end)
 where x.answered_at is not null and x.points is null;
update public.quiz_attempts a
   set points = coalesce((select sum(points) from public.quiz_answers where attempt_id = a.id), 0)
 where a.submitted_at is not null and a.points is null;

-- ══ 3. Places ════════════════════════════════════════════════════
-- When a quiz closes: its due date, else a scout quiz's tip-off (end of
-- game day with no tip time). Null = no close; the coach awards.
create or replace function public.quiz_closes_at(p_quiz uuid)
returns timestamptz language sql stable security definer set search_path = public
as $$
  select coalesce(z.due_at,
    case when g.game_date is not null
         then (g.game_date + coalesce(g.tip_time, time '23:59')) at time zone public.app_timezone() end)
  from public.quizzes z left join public.games g on g.id = z.game_id
  where z.id = p_quiz
$$;

-- Ranks one quiz and pays out. Runs once per quiz.
create or replace function public._quiz_award(p_quiz uuid)
returns int language plpgsql security definer set search_path = public
as $$
declare z public.quizzes%rowtype; n int := 0; r record; v_at timestamptz;
begin
  select * into z from public.quizzes where id = p_quiz for update;
  if not found or z.places_awarded_at is not null then return 0; end if;
  update public.quizzes set places_awarded_at = now() where id = p_quiz;
  -- Dated when the quiz closed (not when someone happened to open the app
  -- after), so the points land in the in-season competition running then.
  v_at := least(coalesce(public.quiz_closes_at(p_quiz), now()), now());
  for r in
    with firsts as (
      select distinct on (a.player_id) a.player_id, coalesce(a.points, 0) as pts, a.total_count
      from public.quiz_attempts a
      join public.profiles p on p.id = a.player_id and p.role = 'player'
      where a.quiz_id = p_quiz and a.submitted_at is not null and a.total_count > 0
      order by a.player_id, a.attempt_no
    ), ranked as (
      select player_id, pts, pts::real / (1000 * total_count) as share,
             rank() over (order by round((pts::numeric / (1000 * total_count)), 6) desc) as place
      from firsts where pts > 0
    )
    select * from ranked where place <= 3
  loop
    insert into public.quiz_places (program_id, quiz_id, player_id, place, ww_points, quiz_points, share, awarded_at)
    values (z.program_id, p_quiz, r.player_id, r.place, 4 - r.place, r.pts, r.share, v_at)
    on conflict do nothing;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Pays out every quiz that has closed. Anyone signed in can call it
-- (the quiz list and results call it); it only ever does what the dates say.
create or replace function public.quiz_award_due()
returns int language plpgsql security definer set search_path = public
as $$
declare q uuid; n int := 0;
begin
  if auth.uid() is null then return 0; end if;
  for q in
    select z.id from public.quizzes z
    -- Only the live version: an older version of a regenerated quiz never
    -- pays out too (players would get places twice).
    where z.places_awarded_at is null and z.status = 'published'
      and public.quiz_closes_at(z.id) < now()
  loop
    n := n + public._quiz_award(q);
  end loop;
  return n;
end $$;

-- The coach's button, for a quiz with no due date or game.
create or replace function public.quiz_award_places(p_quiz uuid)
returns int language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_staff(auth.uid()) then raise exception 'Coaches only'; end if;
  if public.quiz_closes_at(p_quiz) is not null and public.quiz_closes_at(p_quiz) > now() then
    raise exception 'Places are set when the quiz closes (%).', to_char(public.quiz_closes_at(p_quiz) at time zone public.app_timezone(), 'Mon DD, HH12:MI AM');
  end if;
  if exists (select 1 from public.quizzes where id = p_quiz and places_awarded_at is not null) then
    raise exception 'Places for this quiz were already given out.';
  end if;
  return public._quiz_award(p_quiz);
end $$;

-- A player's points and places, for their quiz list.
create or replace function public.my_quiz_points()
returns jsonb language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'attempts', coalesce((select jsonb_object_agg(a.id::text, coalesce(a.points, 0))
                          from public.quiz_attempts a where a.player_id = auth.uid() and a.submitted_at is not null), '{}'::jsonb),
    'places', coalesce((select jsonb_agg(jsonb_build_object('quiz_id', p.quiz_id, 'place', p.place, 'ww_points', p.ww_points,
                                                            'title', z.title, 'awarded_at', p.awarded_at) order by p.awarded_at desc)
                        from public.quiz_places p join public.quizzes z on z.id = p.quiz_id
                        where p.player_id = auth.uid()), '[]'::jsonb))
$$;

-- Old quizzes that already closed: done, no awards. First run only -- on
-- a re-run, a quiz that closed since is still waiting for its places.
update public.quizzes z set places_awarded_at = now(), places_skipped = true
 where (select first_run from _ww251_first)
   and z.places_awarded_at is null and public.quiz_closes_at(z.id) < now();

-- ══ 4. In-season leaderboard totals ═════════════════════════════
-- Each player's quiz place points between two moments (null = all), for
-- the in-season leaderboard. Totals only -- never anyone's quiz score.
create or replace function public.quiz_place_points(p_start timestamptz default null, p_end timestamptz default null)
returns table(player_id uuid, points bigint) language sql stable security definer set search_path = public
as $$
  select p.player_id, sum(p.ww_points)::bigint
  from public.quiz_places p
  where p.program_id = public.current_program_id()
    and (p_start is null or p.awarded_at >= p_start)
    and (p_end is null or p.awarded_at < p_end)
  group by p.player_id
$$;

-- ══ Grants ═══════════════════════════════════════════════════════
revoke all on function public._quiz_award(uuid)                 from public, anon, authenticated;
revoke all on function public.quiz_mark_ready(uuid, uuid)       from public, anon;
revoke all on function public.quiz_answer_points(uuid, uuid)    from public, anon;
revoke all on function public.quiz_award_due()                  from public, anon;
revoke all on function public.quiz_award_places(uuid)           from public, anon;
revoke all on function public.my_quiz_points()                  from public, anon;
revoke all on function public.quiz_closes_at(uuid)              from public, anon;
revoke all on function public.quiz_place_points(timestamptz, timestamptz) from public, anon;
grant execute on function public.quiz_place_points(timestamptz, timestamptz) to authenticated;
grant execute on function public.quiz_mark_ready(uuid, uuid)    to authenticated;
grant execute on function public.quiz_answer_points(uuid, uuid) to authenticated;
grant execute on function public.quiz_award_due()               to authenticated;
grant execute on function public.quiz_award_places(uuid)        to authenticated;
grant execute on function public.my_quiz_points()               to authenticated;
grant execute on function public.quiz_closes_at(uuid)           to authenticated;

drop table if exists _ww251_first;
