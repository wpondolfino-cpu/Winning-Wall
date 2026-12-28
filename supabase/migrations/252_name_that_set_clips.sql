-- 252_name_that_set_clips.sql
--
-- Name that set 🎬: a film clip linked to a set on the scout sheet plays,
-- then the player picks which of their sets it was. A new question type,
-- 'name_clip'. The clip lives in the question's picture (visual.clip:
-- YouTube id, start, end -- never its title), so players need no access
-- to the film clips themselves.
--
-- Only the list of allowed question types changes (keeping every type
-- already allowed). Grading, timing and points work as they do for
-- "Name that play": the answers show after the clip, and the server
-- allows for the clip's length. Safe to run more than once.

do $$
declare v_def text; v_list text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint where conname = 'quiz_questions_qtype_check';
  if v_def is not null and v_def ilike '%''name_clip''%' then return; end if;
  select string_agg(distinct quote_literal(t), ', ') into v_list from (
    select (regexp_matches(coalesce(v_def, ''), '''([a-z_]+)''', 'g'))[1] t
    union select unnest(array['what_next', 'who_ball', 'name_play', 'tap_place', 'fill_read', 'multi', 'name_clip'])
    union select distinct qtype from public.quiz_questions where qtype is not null
  ) x;
  alter table public.quiz_questions drop constraint if exists quiz_questions_qtype_check;
  execute format('alter table public.quiz_questions add constraint quiz_questions_qtype_check check (qtype is null or qtype in (%s))', v_list);
end $$;
