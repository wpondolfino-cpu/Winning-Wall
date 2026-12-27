-- 242_report_per_game.sql
-- Saved reports remember "Per game" (counts divided by the number of
-- games) vs "Totals". Off by default, so existing saved reports are
-- unchanged. Safe to run more than once.

alter table public.saved_reports add column if not exists per_game boolean not null default false;
