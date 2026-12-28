-- 250_check_all_that_apply.sql
--
-- "Check all that apply" questions: more than one right answer, and the
-- player ticks every one they think is right.
--
--   quiz_questions.qtype = 'multi'
--   quiz_answer_keys.correct_option_ids  -- every right answer. The old
--       correct_option_id holds the first of them, so the publish check
--       ("a correct one marked") and everything else keep working as is.
--   quiz_answers.option_ids / live_answers.option_ids  -- what they ticked
--   quiz_answers.credit / live_answers.credit  -- 0..1, for points (push 3)
--
-- Grading (on the server, never the phone):
--   right ticks minus wrong ticks, divided by how many are right, never
--   below 0, is the credit. 2 of 5 right and nothing wrong = 0.4. Ticking
--   everything doesn't pay: each wrong tick cancels a right one.
--   It only counts as RIGHT (score, review deck cleared) when they ticked
--   exactly the right ones. Anything less goes into their review deck.
--
-- New functions only, plus live_host_state (168) re-made with counts and
-- the key for multi questions. The single-answer functions are untouched.
-- Safe to run more than once.

-- ══ 1. Columns ═══════════════════════════════════════════════════
-- Keeps every type already in use (in case one was added along the way) and adds 'multi'.
do $$
declare v_types text;
begin
  select string_agg(quote_literal(t), ', ') into v_types from (
    select unnest(array['what_next', 'who_ball', 'name_play', 'tap_place', 'fill_read', 'multi']) t
    union select distinct qtype from public.quiz_questions where qtype is not null
  ) x;
  alter table public.quiz_questions drop constraint if exists quiz_questions_qtype_check;
  execute format('alter table public.quiz_questions add constraint quiz_questions_qtype_check check (qtype is null or qtype in (%s))', v_types);
end $$;

alter table public.quiz_answer_keys add column if not exists correct_option_ids uuid[];
alter table public.quiz_answers     add column if not exists option_ids uuid[];
alter table public.quiz_answers     add column if not exists credit real;
alter table public.live_answers     add column if not exists option_ids uuid[];
alter table public.live_answers     add column if not exists credit real;

-- Every right answer must be one of the question's own answers.
create or replace function public.quiz_guard_multi_keys()
returns trigger language plpgsql set search_path = public
as $$
begin
  if new.correct_option_ids is not null and cardinality(new.correct_option_ids) > 0 then
    if exists (
      select 1 from unnest(new.correct_option_ids) c
      where not exists (select 1 from public.quiz_question_options o where o.id = c and o.question_id = new.question_id)
    ) then
      raise exception 'A right answer has to be one of this question''s answers.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists quiz_guard_multi_keys on public.quiz_answer_keys;
create trigger quiz_guard_multi_keys before insert or update on public.quiz_answer_keys
  for each row execute function public.quiz_guard_multi_keys();

-- ══ 2. The grade ═════════════════════════════════════════════════
-- Credit for a set of ticks: (right - wrong) / how many are right, 0..1.
create or replace function public.quiz_multi_credit(p_picked uuid[], p_correct uuid[])
returns real language sql immutable
as $$
  select case when coalesce(cardinality(p_correct), 0) = 0 then 0::real else
    greatest(0,
      (select count(*) from unnest(coalesce(p_picked, '{}')) x where x = any(p_correct))
      - (select count(*) from unnest(coalesce(p_picked, '{}')) x where not (x = any(p_correct)))
    )::real / cardinality(p_correct) end
$$;

-- Exactly the right ones, no more, no fewer.
create or replace function public.quiz_multi_exact(p_picked uuid[], p_correct uuid[])
returns boolean language sql immutable
as $$
  select coalesce(cardinality(p_correct), 0) > 0
     and (select coalesce(array_agg(distinct x order by x), '{}') from unnest(coalesce(p_picked, '{}')) x)
       = (select coalesce(array_agg(distinct x order by x), '{}') from unnest(p_correct) x)
$$;

-- ══ 3. Taking a quiz ═════════════════════════════════════════════
-- Same checks and time allowance as quiz_submit_answer (165).
create or replace function public.quiz_submit_multi(p_attempt uuid, p_question uuid, p_options uuid[])
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  a          public.quiz_attempts%rowtype;
  z          public.quizzes%rowtype;
  v_row      public.quiz_answers%rowtype;
  v_correct  uuid[];
  v_expl     text;
  v_ok       boolean;
  v_credit   real;
  v_picked   uuid[];
  v_timed    boolean := false;
  v_finished boolean := false;
  v_result   jsonb;
begin
  select * into a from public.quiz_attempts where id = p_attempt and player_id = v_uid for update;
  if not found then raise exception 'Attempt not found'; end if;
  if a.submitted_at is not null then raise exception 'This attempt is already finished.'; end if;
  if not (p_question = any(a.question_order)) then raise exception 'That question isn''t in this attempt.'; end if;

  select * into v_row from public.quiz_answers where attempt_id = a.id and question_id = p_question;
  if not found then raise exception 'That question hasn''t been served yet.'; end if;
  if v_row.answered_at is not null then raise exception 'That question is already answered.'; end if;

  v_picked := (select coalesce(array_agg(distinct x), '{}') from unnest(coalesce(p_options, '{}')) x);
  if exists (select 1 from unnest(v_picked) x
             where not exists (select 1 from public.quiz_question_options o where o.id = x and o.question_id = p_question)) then
    raise exception 'That isn''t one of the answers.';
  end if;

  select * into z from public.quizzes where id = a.quiz_id;
  if z.time_limit_seconds is not null
     and now() > v_row.served_at + make_interval(secs => z.time_limit_seconds + 2
           + coalesce((
               select case
                 when (qq.visual->>'hide_after')::boolean then
                   10 + 3 * greatest(1, coalesce(jsonb_array_length(qq.visual->'frames'), 1))
                 when jsonb_typeof(qq.visual->'lead_frames') = 'array'
                      and jsonb_array_length(qq.visual->'lead_frames') > 0 then 30
                 else 0 end
               from public.quiz_questions qq where qq.id = p_question), 0)) then
    v_timed := true;
  end if;

  select coalesce(correct_option_ids, array[correct_option_id]), explanation into v_correct, v_expl
  from public.quiz_answer_keys where question_id = p_question;
  v_ok     := (not v_timed) and public.quiz_multi_exact(v_picked, v_correct);
  v_credit := case when v_timed then 0 else public.quiz_multi_credit(v_picked, v_correct) end;

  update public.quiz_answers
     set option_id = null, option_ids = v_picked, credit = v_credit,
         answered_at = now(), is_correct = v_ok, timed_out = v_timed
   where attempt_id = a.id and question_id = p_question;

  if v_ok then
    update public.quiz_review_items set cleared_at = now()
     where player_id = v_uid and question_id = p_question and cleared_at is null;
  else
    insert into public.quiz_review_items (player_id, question_id)
    values (v_uid, p_question)
    on conflict (player_id, question_id) do update set cleared_at = null, added_at = now();
  end if;

  if not exists (
    select 1 from unnest(a.question_order) q
    where not exists (
      select 1 from public.quiz_answers x
      where x.attempt_id = a.id and x.question_id = q and x.answered_at is not null
    )
  ) then
    update public.quiz_attempts
       set submitted_at = now(),
           correct_count = (select count(*) from public.quiz_answers where attempt_id = a.id and is_correct)
     where id = a.id;
    v_finished := true;
  end if;

  v_result := jsonb_build_object('recorded', true, 'finished', v_finished, 'timed_out', v_timed);
  if z.feedback_mode = 'immediate' then
    v_result := v_result || jsonb_build_object('correct', v_ok, 'correct_option_ids', to_jsonb(v_correct),
      'credit', v_credit, 'explanation', v_expl,
      'reveal', (select reveal from public.quiz_questions where id = p_question));
  end if;
  return v_result;
end $$;

-- What they ticked and what was right, for each check-all question in a
-- finished attempt. The answers screen adds this to quiz_attempt_review.
create or replace function public.quiz_attempt_multi(p_attempt uuid)
returns jsonb language plpgsql stable security definer set search_path = public
as $$
declare v_uid uuid := auth.uid(); a public.quiz_attempts%rowtype;
begin
  select * into a from public.quiz_attempts where id = p_attempt;
  if not found then raise exception 'Attempt not found'; end if;
  if a.player_id <> v_uid and not public.is_staff(v_uid) then raise exception 'Attempt not found'; end if;
  if a.submitted_at is null then raise exception 'Finish the quiz to see the answers.'; end if;
  return coalesce((
    select jsonb_object_agg(k.question_id::text, jsonb_build_object(
      'chosen_option_ids', to_jsonb(coalesce(x.option_ids, '{}')),
      'correct_option_ids', to_jsonb(k.correct_option_ids),
      'credit', coalesce(x.credit, 0)))
    from public.quiz_answer_keys k
    join public.quiz_questions q on q.id = k.question_id and q.qtype = 'multi'
    left join public.quiz_answers x on x.attempt_id = a.id and x.question_id = k.question_id
    where k.question_id = any(a.question_order)
  ), '{}'::jsonb);
end $$;

-- ══ 4. The review deck ═══════════════════════════════════════════
create or replace function public.review_deck_multi(p_question uuid, p_options uuid[])
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_correct uuid[];
  v_expl    text;
  v_ok      boolean;
begin
  if not exists (
    select 1 from public.quiz_review_items
    where player_id = v_uid and question_id = p_question and cleared_at is null
  ) then
    raise exception 'That question isn''t in your review deck.';
  end if;
  select coalesce(correct_option_ids, array[correct_option_id]), explanation into v_correct, v_expl
  from public.quiz_answer_keys where question_id = p_question;
  v_ok := public.quiz_multi_exact(p_options, v_correct);
  if v_ok then
    update public.quiz_review_items set cleared_at = now()
     where player_id = v_uid and question_id = p_question;
  end if;
  return jsonb_build_object('correct', v_ok, 'correct_option_ids', to_jsonb(v_correct),
                            'credit', public.quiz_multi_credit(p_options, v_correct), 'explanation', v_expl,
                            'reveal', (select reveal from public.quiz_questions where id = p_question),
                            'remaining', public.review_deck_count());
end $$;

-- ══ 5. Live quizzes ══════════════════════════════════════════════
create or replace function public.live_answer_multi(p_session uuid, p_question uuid, p_options uuid[])
returns jsonb language plpgsql security definer set search_path = public
as $$
declare s public.live_sessions%rowtype; v_correct uuid[]; v_ms int; v_picked uuid[];
begin
  if not exists (select 1 from public.live_participants where session_id = p_session and player_id = auth.uid()) then
    raise exception 'Join the live quiz first.';
  end if;
  select * into s from public.live_sessions where id = p_session;
  if s.status <> 'question' or s.question_ids[s.current_index + 1] <> p_question then
    raise exception 'Too late — the coach has moved on.';
  end if;
  v_ms := floor(extract(epoch from now() - s.question_started_at) * 1000);
  if v_ms > (s.seconds_per_question + 2) * 1000 then raise exception 'Time''s up.'; end if;
  v_picked := (select coalesce(array_agg(distinct x), '{}') from unnest(coalesce(p_options, '{}')) x);
  if cardinality(v_picked) = 0 then raise exception 'Tick at least one answer.'; end if;
  if exists (select 1 from unnest(v_picked) x
             where not exists (select 1 from public.quiz_question_options o where o.id = x and o.question_id = p_question)) then
    raise exception 'That isn''t one of the answers.';
  end if;
  select coalesce(correct_option_ids, array[correct_option_id]) into v_correct
  from public.quiz_answer_keys where question_id = p_question;
  insert into public.live_answers (session_id, question_id, player_id, option_id, option_ids, credit, is_correct, answered_ms)
  values (p_session, p_question, auth.uid(), null, v_picked, public.quiz_multi_credit(v_picked, v_correct),
          public.quiz_multi_exact(v_picked, v_correct), v_ms)
  on conflict do nothing;
  if not found then raise exception 'You already answered this one.'; end if;
  return jsonb_build_object('recorded', true);
end $$;

-- The 168 projector view, with two changes for check-all questions: each
-- tick counts toward its answer's bar, and the key lists every right one.
create or replace function public.live_host_state(p_session uuid)
returns jsonb language plpgsql stable security definer set search_path = public
as $$
declare s public.live_sessions%rowtype; v_q uuid; v_reveal boolean;
begin
  if not public.is_staff(auth.uid()) then raise exception 'Coaches only'; end if;
  select * into s from public.live_sessions where id = p_session;
  if not found then raise exception 'Session not found'; end if;
  v_q := case when s.current_index >= 0 then s.question_ids[s.current_index + 1] else null end;
  v_reveal := s.status in ('reveal', 'scoreboard', 'ended');
  return jsonb_build_object(
    'id', s.id, 'quiz_id', s.quiz_id, 'status', s.status,
    'quiz_title', (select title from public.quizzes where id = s.quiz_id),
    'index', s.current_index, 'total', coalesce(array_length(s.question_ids, 1), 0),
    'seconds', s.seconds_per_question,
    'remaining', case when s.status = 'question' and s.question_started_at is not null
                      then greatest(0, s.seconds_per_question - floor(extract(epoch from now() - s.question_started_at)))::int end,
    'participants', (select coalesce(jsonb_agg(pr.name order by p.joined_at), '[]'::jsonb)
                     from public.live_participants p join public.profiles pr on pr.id = p.player_id where p.session_id = s.id),
    'question', public.live_question_payload(s),
    'answered', (select count(*) from public.live_answers where session_id = s.id and question_id = v_q),
    'counts', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb)
               from (select k, count(*) n
                     from public.live_answers la,
                          unnest(case when la.option_ids is not null then la.option_ids::text[]
                                      else array[coalesce(la.option_id::text, 'none')] end) k
                     where la.session_id = s.id and la.question_id = v_q
                     group by k) c),
    'taps', case when v_reveal then (select coalesce(jsonb_agg(jsonb_build_object('x', (tap_point->>'x')::float, 'y', (tap_point->>'y')::float, 'ok', is_correct)), '[]'::jsonb)
                    from public.live_answers where session_id = s.id and question_id = v_q and tap_point is not null) end,
    'correct_count', case when v_reveal then (select count(*) from public.live_answers where session_id = s.id and question_id = v_q and is_correct) end,
    'key', case when v_reveal and v_q is not null then (
             select jsonb_build_object('correct_option_id', k.correct_option_id, 'correct_option_ids', to_jsonb(k.correct_option_ids),
                                       'correct_point', k.correct_point,
                                       'explanation', k.explanation, 'radius', public.quiz_tap_radius(z.tap_tolerance),
                                       'reveal', (select reveal from public.quiz_questions where id = v_q))
             from public.quiz_answer_keys k, public.quizzes z where k.question_id = v_q and z.id = s.quiz_id) end,
    'board', case when s.status in ('scoreboard', 'ended') then public.live_board(s.id, 5) end
  );
end $$;

-- ══ Grants ═══════════════════════════════════════════════════════
revoke all on function public.quiz_submit_multi(uuid, uuid, uuid[]) from public, anon;
revoke all on function public.quiz_attempt_multi(uuid)              from public, anon;
revoke all on function public.review_deck_multi(uuid, uuid[])       from public, anon;
revoke all on function public.live_answer_multi(uuid, uuid, uuid[]) from public, anon;
revoke all on function public.live_host_state(uuid)                 from public, anon;
grant execute on function public.quiz_submit_multi(uuid, uuid, uuid[]) to authenticated;
grant execute on function public.quiz_attempt_multi(uuid)              to authenticated;
grant execute on function public.review_deck_multi(uuid, uuid[])       to authenticated;
grant execute on function public.live_answer_multi(uuid, uuid, uuid[]) to authenticated;
grant execute on function public.live_host_state(uuid)                 to authenticated;
