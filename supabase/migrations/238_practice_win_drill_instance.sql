-- 238_practice_win_drill_instance.sql
-- Practice wins remember WHICH appearance of a drill they were logged on.
--
-- A drill can be in one practice more than once (Possessions at 3:30 and
-- again at 4:40). Wins were matched to a drill by its name only, so every
-- copy showed the same "36 logged". Each win now also stores the drill row
-- in the practice (segment_drills.id), so each copy counts its own.
--
-- Additive and safe to re-run. Wins logged before this keep a null here and
-- are still shown, matched by name as before. Standings are unchanged: a
-- win always counted once, and still does. If that copy of the drill is
-- later deleted from the practice, its wins stay (the link just clears).

alter table public.practice_wins
  add column if not exists segment_drill_id uuid
  references public.segment_drills(id) on delete set null;

create index if not exists practice_wins_segment_drill_idx
  on public.practice_wins(segment_drill_id);

notify pgrst, 'reload schema';
