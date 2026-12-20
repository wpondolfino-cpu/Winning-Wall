-- 241_defense_calls.sql
-- Our own defensive calls in the game tracker: which man (pack line, deny),
-- which zone (2-3, 1-3-1) and which press (2-2-1, full-court man). They're
-- play calls like sets and motion, in three new lists; a defensive look
-- stores the call in play_call_id, which defense never used.
-- Safe to run more than once.

alter table public.play_calls drop constraint if exists play_calls_category_check;
alter table public.play_calls add constraint play_calls_category_check
  check (category in ('set', 'motion', 'blob', 'slob', 'zone', 'press_type',
                      'def_man', 'def_zone', 'def_press'));
