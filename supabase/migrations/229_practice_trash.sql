-- 229_practice_trash.sql
-- "Recently deleted" for practices.
--
-- Deleting a practice still deletes it (nothing else in the app has to
-- learn to skip deleted practices). Just before it goes, a copy of the
-- practice and everything hanging off it (blocks, segments, drills,
-- groups, rotation groups, attendance, tryout attendance, wins, quiz
-- links...) is kept here for 30 days, with who deleted it and when.
-- restore_practice() puts it all back with the same ids.
--
-- What gets copied is worked out from the database's own foreign keys,
-- so a table added later that hangs off a practice is included without
-- changing this file.

create table if not exists public.deleted_practices (
  id           uuid primary key default gen_random_uuid(),
  program_id   uuid references public.programs(id) on delete cascade,
  practice_id  uuid not null,
  practice_date date,
  start_time   time,
  roster_ids   uuid[] not null default '{}',
  is_template  boolean not null default false,
  title        text,
  snapshot     jsonb not null,          -- [{ "table": ..., "rows": [...] }], parents first
  relinks      jsonb not null default '[]',  -- rows that pointed at it with "on delete set null"
  week         jsonb,                   -- its week, in case the week is deleted too
  deleted_by   uuid,
  deleted_at   timestamptz not null default now()
);
alter table public.deleted_practices add column if not exists week jsonb;
create index if not exists deleted_practices_program_idx on public.deleted_practices(program_id, deleted_at desc);

alter table public.deleted_practices enable row level security;
drop policy if exists deleted_practices_staff_read on public.deleted_practices;
create policy deleted_practices_staff_read on public.deleted_practices for select
  using (public.is_platform_admin(auth.uid()) or public.is_program_staff(program_id, auth.uid()));
-- No insert/update/delete rules: only the trigger and the functions below write here.
revoke all on public.deleted_practices from anon;
grant select on public.deleted_practices to authenticated;

-- ── Copy the rows hanging off some parent rows (recursive) ──────
create or replace function public._trash_collect(p_table text, p_ids uuid[], p_depth int, inout p_snap jsonb, inout p_relinks jsonb)
language plpgsql
security definer
set search_path = public
as $$
declare
  fk record;
  v_rows jsonb;
  v_ids uuid[];
begin
  if p_depth > 6 or p_ids is null or cardinality(p_ids) = 0 then return; end if;
  for fk in
    select c.conrelid::regclass::text as child, a.attname as col, c.confdeltype as on_delete
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f'
       and c.confrelid = ('public.' || p_table)::regclass
       and cardinality(c.conkey) = 1
       and c.connamespace = 'public'::regnamespace
       and c.conrelid <> 'public.deleted_practices'::regclass
  loop
    if fk.on_delete = 'c' then
      execute format('select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from %s t where t.%I = any($1)', fk.child, fk.col)
        into v_rows using p_ids;
      if jsonb_array_length(v_rows) > 0 then
        p_snap := p_snap || jsonb_build_array(jsonb_build_object('table', replace(fk.child, 'public.', ''), 'rows', v_rows));
        if exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = replace(fk.child, 'public.', '') and column_name = 'id' and data_type = 'uuid') then
          select array_agg((r->>'id')::uuid) into v_ids from jsonb_array_elements(v_rows) r;
          select * into p_snap, p_relinks from public._trash_collect(replace(fk.child, 'public.', ''), v_ids, p_depth + 1, p_snap, p_relinks);
        end if;
      end if;
    elsif fk.on_delete = 'n' and exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = replace(fk.child, 'public.', '') and column_name = 'id') then
      execute format('select coalesce(jsonb_agg(jsonb_build_object(''id'', t.id, ''to'', t.%I)), ''[]''::jsonb) from %s t where t.%I = any($1)', fk.col, fk.child, fk.col)
        into v_rows using p_ids;
      if jsonb_array_length(v_rows) > 0 then
        p_relinks := p_relinks || jsonb_build_array(jsonb_build_object('table', replace(fk.child, 'public.', ''), 'column', fk.col, 'rows', v_rows));
      end if;
    end if;
  end loop;
end;
$$;
revoke all on function public._trash_collect(text, uuid[], int, jsonb, jsonb) from public, anon, authenticated;

-- ── Before a practice is deleted: keep a copy ───────────────────
create or replace function public.trash_practice()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_snap jsonb := jsonb_build_array(jsonb_build_object('table', 'practices', 'rows', jsonb_build_array(to_jsonb(old))));
  v_relinks jsonb := '[]'::jsonb;
  v_prog uuid := (to_jsonb(old)->>'program_id')::uuid;
begin
  -- A practice put back and deleted again replaces its old copy.
  delete from public.deleted_practices where practice_id = old.id;
  select * into v_snap, v_relinks from public._trash_collect('practices', array[old.id], 1, v_snap, v_relinks);
  insert into public.deleted_practices(program_id, practice_id, practice_date, start_time, roster_ids, is_template, title, snapshot, relinks, week, deleted_by)
  values (v_prog, old.id, (to_jsonb(old)->>'practice_date')::date, (to_jsonb(old)->>'start_time')::time,
          coalesce(old.roster_ids, '{}'), coalesce((to_jsonb(old)->>'is_template')::boolean, false),
          nullif(coalesce(to_jsonb(old)->>'template_name', to_jsonb(old)->>'title', ''), ''),
          v_snap, v_relinks,
          (select to_jsonb(w) from public.practice_weeks w where w.id = (to_jsonb(old)->>'week_id')::uuid),
          auth.uid());
  -- Keep 30 days.
  delete from public.deleted_practices where deleted_at < now() - interval '30 days';
  return old;
end;
$$;
revoke all on function public.trash_practice() from public, anon, authenticated;

drop trigger if exists trash_practice on public.practices;
create trigger trash_practice
  before delete on public.practices
  for each row execute function public.trash_practice();

-- ── The trash, for the Practices page ───────────────────────────
create or replace function public.practice_trash()
returns table (id uuid, practice_id uuid, practice_date date, start_time time, roster_ids uuid[], is_template boolean,
               title text, deleted_at timestamptz, deleted_by_name text, blocks int, wins int)
language sql
stable
security definer
set search_path = public
as $$
  select d.id, d.practice_id, d.practice_date, d.start_time, d.roster_ids, d.is_template, d.title, d.deleted_at,
         (select p.name from public.profiles p where p.id = d.deleted_by),
         coalesce((select jsonb_array_length(s->'rows') from jsonb_array_elements(d.snapshot) s where s->>'table' = 'practice_blocks' limit 1), 0),
         coalesce((select jsonb_array_length(s->'rows') from jsonb_array_elements(d.snapshot) s where s->>'table' = 'practice_wins' limit 1), 0)
    from public.deleted_practices d
   where d.deleted_at >= now() - interval '30 days'
     and (public.is_platform_admin(auth.uid()) or public.is_program_staff(d.program_id, auth.uid()))
   order by d.deleted_at desc;
$$;
revoke all on function public.practice_trash() from public, anon;
grant execute on function public.practice_trash() to authenticated;

-- ── Put one back ────────────────────────────────────────────────
create or replace function public.restore_practice(p_trash_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  d public.deleted_practices;
  part jsonb;
  link jsonb;
begin
  select * into d from public.deleted_practices where id = p_trash_id;
  if not found then return 'That practice is no longer in Recently deleted.'; end if;
  if not (public.is_platform_admin(auth.uid()) or public.is_program_staff(d.program_id, auth.uid())) then
    return 'Only this program''s coaches can restore it.';
  end if;
  if exists (select 1 from public.practices where id = d.practice_id) then
    delete from public.deleted_practices where id = p_trash_id;
    return 'That practice is already back.';
  end if;
  -- Its week was deleted too ("Delete week"): bring the week back first.
  if d.week is not null and not exists (select 1 from public.practice_weeks where id = (d.week->>'id')::uuid) then
    insert into public.practice_weeks select * from jsonb_populate_record(null::public.practice_weeks, d.week) on conflict do nothing;
  end if;
  -- Parents first, in the order they were copied.
  for part in select * from jsonb_array_elements(d.snapshot) loop
    execute format('insert into public.%I select * from jsonb_populate_recordset(null::public.%I, $1) on conflict do nothing',
                   part->>'table', part->>'table')
      using part->'rows';
  end loop;
  -- Rows that only lost their link to it (e.g. plan items it covered).
  for link in select * from jsonb_array_elements(d.relinks) loop
    execute format('update public.%I t set %I = (r->>''to'')::uuid from jsonb_array_elements($1) r where t.id = (r->>''id'')::uuid and t.%I is null',
                   link->>'table', link->>'column', link->>'column')
      using link->'rows';
  end loop;
  delete from public.deleted_practices where id = p_trash_id;
  return null;   -- worked
exception when others then
  return 'Couldn''t restore it: ' || sqlerrm;
end;
$$;
revoke all on function public.restore_practice(uuid) from public, anon;
grant execute on function public.restore_practice(uuid) to authenticated;

-- ── Delete one from the trash for good ──────────────────────────
create or replace function public.purge_deleted_practice(p_trash_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.deleted_practices d
   where d.id = p_trash_id
     and (public.is_platform_admin(auth.uid()) or public.is_program_staff(d.program_id, auth.uid()));
$$;
revoke all on function public.purge_deleted_practice(uuid) from public, anon;
grant execute on function public.purge_deleted_practice(uuid) to authenticated;

-- Check: should say "practice trash ready | 1 | 3"
select 'practice trash ready' as check,
       (select count(*) from pg_trigger where tgname = 'trash_practice') as trigger,
       (select count(*) from pg_proc where proname in ('practice_trash', 'restore_practice', 'purge_deleted_practice')) as functions;
