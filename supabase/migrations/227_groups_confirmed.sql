-- 227_groups_confirmed.sql
-- "Groups are set" on a practice: the coach has looked at the groups with
-- these people out and is happy with them, so the "needs attention"
-- warnings go away for them.
--
-- Holds the ids (account or tryout pool) who were out when the coach
-- confirmed. Anyone marked out after that brings the warning back, for
-- them only.

alter table public.practices
  add column if not exists groups_ok_ids text[] not null default '{}';

-- Check: should say "groups confirmed column | true"
select 'groups confirmed column' as check,
       exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'practices' and column_name = 'groups_ok_ids') as ready;
