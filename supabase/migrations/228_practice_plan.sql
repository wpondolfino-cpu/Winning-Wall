-- 228_practice_plan.sql
-- Week / month practice plan.
--
--   practice_plan_rows   the rows down the side (Offense, Defense,
--                        Specials...). One set per program.
--   practice_plan_items  what's planned: a day, a row, a few words. Per team,
--                        or for every team when roster_id is null.
--                        covered_at is set when it's checked off in a
--                        practice (or by hand on the plan).
--   practice_plan_days   a short label on a day ("Cuts", "Zone day").
--
-- Staff only. Players and parents never see any of it.

-- ── Rows ────────────────────────────────────────────────────────
create table if not exists public.practice_plan_rows (
  id          uuid primary key default gen_random_uuid(),
  program_id  uuid not null default public.current_program_id() references public.programs(id) on delete cascade,
  label       text not null check (length(btrim(label)) between 1 and 40),
  order_index int  not null default 0,
  created_at  timestamptz not null default now()
);
create index if not exists practice_plan_rows_program_idx on public.practice_plan_rows(program_id, order_index);

-- ── Items ───────────────────────────────────────────────────────
create table if not exists public.practice_plan_items (
  id                  uuid primary key default gen_random_uuid(),
  program_id          uuid not null default public.current_program_id() references public.programs(id) on delete cascade,
  roster_id           uuid references public.rosters(id) on delete cascade,   -- null: every team
  plan_date           date not null,
  row_id              uuid not null references public.practice_plan_rows(id) on delete cascade,
  body                text not null check (length(btrim(body)) between 1 and 200),
  order_index         int  not null default 0,
  covered_at          timestamptz,
  covered_practice_id uuid references public.practices(id) on delete set null,
  created_by          uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists practice_plan_items_date_idx on public.practice_plan_items(program_id, plan_date);
create index if not exists practice_plan_items_row_idx  on public.practice_plan_items(row_id);

-- ── Day labels ──────────────────────────────────────────────────
create table if not exists public.practice_plan_days (
  id          uuid primary key default gen_random_uuid(),
  program_id  uuid not null default public.current_program_id() references public.programs(id) on delete cascade,
  roster_id   uuid references public.rosters(id) on delete cascade,           -- null: every team
  plan_date   date not null,
  label       text not null check (length(btrim(label)) between 1 and 30)
);
create unique index if not exists practice_plan_days_one
  on public.practice_plan_days(program_id, coalesce(roster_id, '00000000-0000-0000-0000-000000000000'::uuid), plan_date);

-- ── Who can see and change it: the program's coaches ────────────
alter table public.practice_plan_rows  enable row level security;
alter table public.practice_plan_items enable row level security;
alter table public.practice_plan_days  enable row level security;

drop policy if exists practice_plan_rows_staff  on public.practice_plan_rows;
drop policy if exists practice_plan_items_staff on public.practice_plan_items;
drop policy if exists practice_plan_days_staff  on public.practice_plan_days;

create policy practice_plan_rows_staff on public.practice_plan_rows for all
  using (public.is_platform_admin(auth.uid()) or public.is_program_staff(program_id, auth.uid()))
  with check (public.is_platform_admin(auth.uid()) or public.is_program_staff(program_id, auth.uid()));

create policy practice_plan_items_staff on public.practice_plan_items for all
  using (public.is_platform_admin(auth.uid()) or public.is_program_staff(program_id, auth.uid()))
  with check (
    (public.is_platform_admin(auth.uid()) or public.is_program_staff(program_id, auth.uid()))
    and exists (select 1 from public.practice_plan_rows r where r.id = row_id and r.program_id = practice_plan_items.program_id)
    and (roster_id is null or exists (select 1 from public.rosters r where r.id = roster_id and r.program_id = practice_plan_items.program_id))
    and (covered_practice_id is null or exists (select 1 from public.practices p where p.id = covered_practice_id and p.program_id = practice_plan_items.program_id))
  );

create policy practice_plan_days_staff on public.practice_plan_days for all
  using (public.is_platform_admin(auth.uid()) or public.is_program_staff(program_id, auth.uid()))
  with check (
    (public.is_platform_admin(auth.uid()) or public.is_program_staff(program_id, auth.uid()))
    and (roster_id is null or exists (select 1 from public.rosters r where r.id = roster_id and r.program_id = practice_plan_days.program_id))
  );

revoke all on public.practice_plan_rows, public.practice_plan_items, public.practice_plan_days from anon;
grant select, insert, update, delete on public.practice_plan_rows, public.practice_plan_items, public.practice_plan_days to authenticated;

-- Check: should say "practice plan tables | 3 | 3"
select 'practice plan tables' as check,
       (select count(*) from information_schema.tables where table_schema = 'public'
         and table_name in ('practice_plan_rows', 'practice_plan_items', 'practice_plan_days')) as tables,
       (select count(*) from pg_policies where schemaname = 'public'
         and policyname in ('practice_plan_rows_staff', 'practice_plan_items_staff', 'practice_plan_days_staff')) as rules;
