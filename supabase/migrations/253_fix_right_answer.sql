-- 253_fix_right_answer.sql
--
-- Fix the right answer on a PUBLISHED quiz, and regrade everyone who
-- already answered that question. Coaches only, done by the database.
--
--   quiz_fix_answer(question, right answers[])
--     - a one-answer question takes exactly one; check all that apply takes 1+
--     - updates the key (the only way past the published-quiz lock)
--     - regrades every answer already given to that question: right/wrong,
--       check-all credit, and speed points, the same way they were first
--       worked out (SQL 250/251 rules)
--     - recounts each finished attempt's score and points
--     - review decks follow: now right -> cleared; now wrong -> added back
--     - logs who changed what, when
--     - places (3-2-1) already given out are NOT redone; the result says so
--
-- Changes: quiz_guard_keys (166) is re-made with one addition -- it lets this
-- function's own update through. Everything else about the lock is the same.
-- quiz_answer_points_trg (251) now uses a shared helper so first grading and
-- regrading can never differ. Safe to run more than once.

-- ══ 1. The lock lets the fix through ═════════════════════════════
create or replace function public.quiz_guard_keys()
returns trigger language plpgsql set search_path = public
as $$
declare v_status text;
begin
  -- NEW doesn't exist on DELETE and OLD doesn't exist on INSERT, so read
  -- whichever this operation has.
  if tg_op = 'INSERT' then
    v_status := public.quiz_status_of_question(new.question_id);
  else
    v_status := public.quiz_status_of_question(old.question_id);
  end if;
  if tg_op = 'UPDATE' then
    if v_status = 'archived' then raise exception 'This version is archived and can''t be edited.'; end if;
    -- quiz_fix_answer (253) sets this flag for its own update only.
    if v_status = 'published' and (to_jsonb(new) - 'explanation') <> (to_jsonb(old) - 'explanation')
       and coalesce(current_setting('ww.fixing_answer', true), '') <> 'on' then
      raise exception 'The correct answer can''t change on a published quiz. Use "Fix the right answer".';
    end if;
  elsif v_status in ('published', 'archived') then
    raise exception 'This quiz is published. Regenerate to change its answers.';
  end if;
  -- The correct option, when there is one, must belong to the same
  -- question. Tap-to-place questions have a correct spot instead.
  if tg_op <> 'DELETE' then
    if new.correct_option_id is not null and not exists (
      select 1 from public.quiz_question_options o
      where o.id = new.correct_option_id and o.question_id = new.question_id
    ) then
      raise exception 'The correct answer has to be one of this question''s options.';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

-- ══ 2. One way to work out an answer's points ════════════════════
create or replace function public.quiz_points_for(
  p_question uuid, p_served timestamptz, p_ready timestamptz, p_answered timestamptz,
  p_correct boolean, p_timed_out boolean, p_option_ids uuid[], p_credit real)
returns int language plpgsql stable set search_path = public
as $$
declare v_secs double precision; v_share real; v_clip double precision;
begin
  if p_answered is null then return null; end if;
  -- A film clip: the clock starts when it would end.
  select greatest(0, (q.visual->'clip'->>'end')::double precision - (q.visual->'clip'->>'start')::double precision)
    into v_clip from public.quiz_questions q
   where q.id = p_question and jsonb_typeof(q.visual->'clip') = 'object';
  v_secs := extract(epoch from p_answered - coalesce(p_ready, p_served)) - coalesce(v_clip, 0);
  v_share := case when coalesce(p_timed_out, false) then 0
                  when p_correct then 1
                  when p_option_ids is not null then coalesce(p_credit, 0)
                  else 0 end;
  return round(public.quiz_speed_points(greatest(0, v_secs), public.quiz_is_long(p_question)) * v_share);
end $$;

create or replace function public.quiz_answer_points_trg()
returns trigger language plpgsql set search_path = public
as $$
begin
  if new.answered_at is null or old.answered_at is not null then return new; end if;
  new.points := public.quiz_points_for(new.question_id, new.served_at, new.ready_at, new.answered_at,
                                       new.is_correct, new.timed_out, new.option_ids, new.credit);
  return new;
end $$;

-- ══ 3. The log ═══════════════════════════════════════════════════
create table if not exists public.quiz_answer_fixes (
  id          uuid primary key default gen_random_uuid(),
  program_id  uuid references public.programs(id) on delete cascade,
  question_id uuid not null references public.quiz_questions(id) on delete cascade,
  old_option_ids uuid[],
  new_option_ids uuid[] not null,
  regraded    int not null default 0,
  fixed_by    uuid references public.profiles(id) on delete set null,
  fixed_at    timestamptz not null default now()
);
alter table public.quiz_answer_fixes enable row level security;
drop policy if exists "quiz_answer_fixes_staff_read" on public.quiz_answer_fixes;
create policy "quiz_answer_fixes_staff_read" on public.quiz_answer_fixes for select
  using (public.is_program_staff(program_id, auth.uid()));
select public.add_program_scope('quiz_answer_fixes');

-- ══ 4. The fix ═══════════════════════════════════════════════════
create or replace function public.quiz_fix_answer(p_question uuid, p_options uuid[])
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  q        public.quiz_questions%rowtype;
  z        public.quizzes%rowtype;
  v_multi  boolean;
  v_new    uuid[];
  v_old    uuid[];
  v_n      int := 0;
  v_flips  int := 0;
  r        record;
  v_ok     boolean;
  v_credit real;
begin
  if not public.is_staff(auth.uid()) then raise exception 'Coaches only'; end if;
  select * into q from public.quiz_questions where id = p_question;
  if not found then raise exception 'Question not found'; end if;
  select * into z from public.quizzes where id = q.quiz_id;
  if z.status <> 'published' then raise exception 'Only a published quiz needs this — edit the draft instead.'; end if;
  if q.qtype = 'tap_place' then raise exception 'Tap-the-court answers can''t be changed this way.'; end if;

  v_multi := coalesce(q.qtype = 'multi', false);
  v_new := (select coalesce(array_agg(distinct x), '{}') from unnest(coalesce(p_options, '{}')) x);
  if cardinality(v_new) = 0 then raise exception 'Pick the right answer.'; end if;
  if not v_multi and cardinality(v_new) <> 1 then raise exception 'This question has one right answer.'; end if;
  if exists (select 1 from unnest(v_new) x
             where not exists (select 1 from public.quiz_question_options o where o.id = x and o.question_id = p_question)) then
    raise exception 'That isn''t one of this question''s answers.';
  end if;

  select coalesce(correct_option_ids, array[correct_option_id]) into v_old
  from public.quiz_answer_keys where question_id = p_question;
  if public.quiz_multi_exact(v_new, v_old) then
    return jsonb_build_object('regraded', 0, 'changed', 0, 'places_already_given', z.places_awarded_at is not null and not z.places_skipped);
  end if;

  -- The key: only this update gets past the published lock.
  perform set_config('ww.fixing_answer', 'on', true);
  update public.quiz_answer_keys
     set correct_option_id = v_new[1],
         correct_option_ids = case when v_multi then v_new else correct_option_ids end
   where question_id = p_question;
  perform set_config('ww.fixing_answer', 'off', true);

  -- Every answer already given to it.
  for r in select x.* from public.quiz_answers x where x.question_id = p_question and x.answered_at is not null loop
    if r.timed_out then
      v_ok := false; v_credit := case when v_multi then 0 else null end;
    elsif v_multi then
      v_ok := public.quiz_multi_exact(r.option_ids, v_new);
      v_credit := public.quiz_multi_credit(r.option_ids, v_new);
    else
      v_ok := r.option_id is not null and r.option_id = v_new[1];
      v_credit := null;
    end if;
    if v_ok is distinct from r.is_correct then v_flips := v_flips + 1; end if;
    update public.quiz_answers
       set is_correct = v_ok, credit = coalesce(v_credit, credit),
           points = public.quiz_points_for(p_question, r.served_at, r.ready_at, r.answered_at,
                                           v_ok, r.timed_out, r.option_ids, coalesce(v_credit, r.credit))
     where attempt_id = r.attempt_id and question_id = p_question;
    v_n := v_n + 1;
  end loop;

  -- Each finished attempt's score and points.
  update public.quiz_attempts a
     set correct_count = (select count(*) from public.quiz_answers x where x.attempt_id = a.id and x.is_correct),
         points = (select coalesce(sum(x.points), 0) from public.quiz_answers x where x.attempt_id = a.id)
   where a.submitted_at is not null
     and exists (select 1 from public.quiz_answers x where x.attempt_id = a.id and x.question_id = p_question);

  -- Review decks follow each player's latest answer.
  for r in
    select distinct on (a.player_id) a.player_id, x.is_correct
    from public.quiz_answers x join public.quiz_attempts a on a.id = x.attempt_id
    where x.question_id = p_question and x.answered_at is not null
    order by a.player_id, x.answered_at desc
  loop
    if r.is_correct then
      update public.quiz_review_items set cleared_at = now()
       where player_id = r.player_id and question_id = p_question and cleared_at is null;
    else
      insert into public.quiz_review_items (player_id, question_id) values (r.player_id, p_question)
      on conflict (player_id, question_id) do update set cleared_at = null, added_at = now();
    end if;
  end loop;

  insert into public.quiz_answer_fixes (program_id, question_id, old_option_ids, new_option_ids, regraded, fixed_by)
  values (z.program_id, p_question, v_old, v_new, v_n, auth.uid());

  return jsonb_build_object('regraded', v_n, 'changed', v_flips,
                            'places_already_given', z.places_awarded_at is not null and not z.places_skipped);
end $$;

revoke all on function public.quiz_fix_answer(uuid, uuid[]) from public, anon;
grant execute on function public.quiz_fix_answer(uuid, uuid[]) to authenticated;
