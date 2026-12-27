-- 247_scout_chip_lists.sql
-- Editable scout chip lists. Each chip section on a scout sheet ("Plan to
-- attack", "Structure", "Offensive Strengths", ...) offers a list of
-- choices. Until now those lists were fixed in the app. Now coaches can
-- reword or remove any choice, and chips added with "+ Add" stay on the list
-- for every new sheet. One list per section, shared by the whole program.
--
-- A section with no row here uses the app's original list ("Reset to
-- original" deletes its row). Scout sheets already made aren't touched:
-- they keep the chips they picked.
--
-- Safe to run more than once.

create table if not exists public.scout_chip_lists (
  id         uuid primary key default gen_random_uuid(),
  program_id uuid references public.programs(id) on delete cascade,
  -- Which section's list ("PRESS_PLAN_OPTS", "STRUCTURE_OPTS", ...).
  list_key   text not null check (list_key ~ '^[A-Z0-9_]{2,60}$'),
  options    text[] not null default '{}',
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (program_id, list_key)
);

alter table public.scout_chip_lists enable row level security;
revoke all on public.scout_chip_lists from anon;
grant select, insert, update, delete on public.scout_chip_lists to authenticated;
drop trigger if exists set_program_id on public.scout_chip_lists;
create trigger set_program_id before insert on public.scout_chip_lists for each row execute function public.set_program_id();

-- Everyone in the program reads the lists (the sheet shows them); coaches change them.
drop policy if exists "members_read" on public.scout_chip_lists;
create policy "members_read" on public.scout_chip_lists
  for select to authenticated
  using (public.is_program_member(program_id, auth.uid()));
drop policy if exists "staff_write" on public.scout_chip_lists;
create policy "staff_write" on public.scout_chip_lists
  for all to authenticated
  using (public.is_program_staff(program_id, auth.uid()))
  with check (public.is_program_staff(program_id, auth.uid()));
select public.add_program_scope('scout_chip_lists');

notify pgrst, 'reload schema';

-- Check: should say "chip lists ready | true"
select 'chip lists ready' as check,
       exists (select 1 from pg_tables where tablename = 'scout_chip_lists') as ready;
