-- ============================================================
-- 237_template_sharing.sql
--
-- Coaches can send a practice template to another team -- the same way
-- drills are shared (218):
--
--   * Teams at the same school: pick them from a list. Their coaches see
--     "New from Boys Basketball: Tuesday install" at the top of their
--     Templates, with Add to templates / No thanks.
--   * A coach at another school: a share code (TPL-7K4Q) good for 14 days,
--     which they type into their Templates. No list of other schools'
--     coaches is ever shown.
--
-- Adding makes the receiving team their own copy, made the same way as a
-- Shared Library template (194): the blocks, minutes, drills (copied into
-- their drill library) and stations -- not the sending team's roster
-- splits, groups, named coaches or Coach notes. Their copy is theirs;
-- yours never changes.
--
-- Everything goes through the functions below; the two tables are closed
-- to direct reads and writes.
--
-- Needs 194 (Shared Library) and 218 (drill sharing) first.
-- Safe to run more than once.
-- ============================================================


-- ── 1. Tables ────────────────────────────────────────────────
create table if not exists public.template_sends (
  id           uuid primary key default gen_random_uuid(),
  template_id  uuid not null references public.practices(id) on delete cascade,
  from_program uuid not null references public.programs(id) on delete cascade,
  from_user    uuid,
  -- A team at the same school, or null for a share code.
  to_program   uuid references public.programs(id) on delete cascade,
  code         text unique,
  expires_at   timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now(),
  check ((to_program is null) <> (code is null))
);
create index if not exists template_sends_to_program on public.template_sends (to_program) where to_program is not null;
create index if not exists template_sends_template on public.template_sends (template_id);

-- A team's answer to a send: added (with the copy it made) or no thanks.
create table if not exists public.template_send_picks (
  send_id    uuid not null references public.template_sends(id) on delete cascade,
  program_id uuid not null references public.programs(id) on delete cascade,
  status     text not null check (status in ('added', 'dismissed')),
  copy_id    uuid,
  by_user    uuid,
  at         timestamptz not null default now(),
  primary key (send_id, program_id)
);

alter table public.template_sends enable row level security;
alter table public.template_send_picks enable row level security;
revoke all on public.template_sends, public.template_send_picks from anon, authenticated;


-- ── 2. Helpers ───────────────────────────────────────────────
-- The template's team, if it is a saved template (not a dated practice).
create or replace function public._template_owner(p_template uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select program_id from public.practices where id = p_template and coalesce(is_template, false);
$$;
revoke all on function public._template_owner(uuid) from public, anon, authenticated;

-- "6 blocks · 1h 45m · 14 drills", for the inbox and the code check.
create or replace function public._template_summary(p_template uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'title',   coalesce((select template_name from public.practices where id = p_template), 'Untitled template'),
    'blocks',  (select count(*) from public.practice_blocks where practice_id = p_template),
    'minutes', (select coalesce(sum(duration_minutes), 0) from public.practice_blocks where practice_id = p_template),
    'drills',  (select count(*) from public.segment_drills sd
                  join public.block_segments bs on bs.id = sd.segment_id
                  join public.practice_blocks pb on pb.id = bs.block_id
                 where pb.practice_id = p_template));
$$;
revoke all on function public._template_summary(uuid) from public, anon, authenticated;


-- ── 3. Send to teams at your school ──────────────────────────
-- (Who you can send to is the same list as drills: drill_send_targets.)
create or replace function public.template_send(p_template uuid, p_programs uuid[])
returns int language plpgsql security definer set search_path = public as $$
declare
  v_from uuid := public._template_owner(p_template);
  v_org  uuid;
  t      uuid;
  n      int := 0;
begin
  if v_from is null then raise exception 'Couldn''t find that template.'; end if;
  if not public.is_program_staff(v_from, auth.uid()) then
    raise exception 'Only a coach on this team can send its templates.' using errcode = '42501';
  end if;
  select organization_id into v_org from public.programs where id = v_from;
  foreach t in array coalesce(p_programs, '{}') loop
    if t = v_from or not exists (select 1 from public.programs where id = t and organization_id = v_org and is_active) then
      raise exception 'You can only send to teams at your school.' using errcode = '42501';
    end if;
    -- Sent again before they answered: it just moves back to the top.
    update public.template_sends set created_at = now(), from_user = auth.uid()
     where template_id = p_template and to_program = t
       and not exists (select 1 from public.template_send_picks k where k.send_id = template_sends.id);
    if not found then
      insert into public.template_sends (template_id, from_program, from_user, to_program)
      values (p_template, v_from, auth.uid(), t);
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;


-- ── 4. Share codes, for a coach at another school ────────────
create or replace function public.template_share_code(p_template uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_from uuid := public._template_owner(p_template);
  v_code text;
  v_exp  timestamptz;
  abc    text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   -- no 0/O or 1/I
begin
  if v_from is null then raise exception 'Couldn''t find that template.'; end if;
  if not public.is_program_staff(v_from, auth.uid()) then
    raise exception 'Only a coach on this team can share its templates.' using errcode = '42501';
  end if;
  -- One live code per template: asking again hands back the same one.
  select code, expires_at into v_code, v_exp from public.template_sends
   where template_id = p_template and code is not null and revoked_at is null and expires_at > now()
   order by created_at desc limit 1;
  if v_code is null then
    loop
      v_code := 'TPL-' || (select string_agg(substr(abc, 1 + floor(random() * length(abc))::int, 1), '') from generate_series(1, 4));
      exit when not exists (select 1 from public.template_sends where code = v_code);
    end loop;
    v_exp := now() + interval '14 days';
    insert into public.template_sends (template_id, from_program, from_user, code, expires_at)
    values (p_template, v_from, auth.uid(), v_code, v_exp);
  end if;
  return jsonb_build_object('code', v_code, 'expires_at', v_exp);
end $$;

-- Turn a template's code off before it runs out.
create or replace function public.template_share_revoke(p_template uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_from uuid := public._template_owner(p_template);
begin
  if v_from is null or not public.is_program_staff(v_from, auth.uid()) then
    raise exception 'Only a coach on this team can do that.' using errcode = '42501';
  end if;
  update public.template_sends set revoked_at = now()
   where template_id = p_template and code is not null and revoked_at is null;
end $$;

-- The live code for a template, if there is one, and which teams at your
-- school it's been sent to (shown in the Share panel).
create or replace function public.template_share_status(p_template uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_from uuid := public._template_owner(p_template); r record;
begin
  if v_from is null or not public.is_program_staff(v_from, auth.uid()) then return null; end if;
  select code, expires_at into r from public.template_sends
   where template_id = p_template and code is not null and revoked_at is null and expires_at > now()
   order by created_at desc limit 1;
  return jsonb_build_object(
    'code', r.code, 'expires_at', r.expires_at,
    'sent_to', coalesce((select jsonb_agg(distinct to_program) from public.template_sends
                          where template_id = p_template and to_program is not null), '[]'::jsonb));
end $$;


-- ── 5. Receiving ─────────────────────────────────────────────
-- What's been sent to your team and not yet answered.
create or replace function public.template_inbox()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_pid uuid := public.current_program_id();
begin
  if v_pid is null or not public.is_program_staff(v_pid, auth.uid()) then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(public._template_summary(s.template_id)
             || jsonb_build_object('id', s.id, 'from', fp.name, 'sent_at', s.created_at)
             order by s.created_at desc)
      from public.template_sends s
      join public.programs fp on fp.id = s.from_program
     where s.to_program = v_pid
       and not exists (select 1 from public.template_send_picks k where k.send_id = s.id and k.program_id = v_pid)),
    '[]'::jsonb);
end $$;

-- Make the copy (shared by "Add to templates" and "Add from a code").
create or replace function public._template_send_take(p_send uuid, p_pid uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s public.template_sends%rowtype; v_copy uuid; v_title text;
begin
  select * into s from public.template_sends where id = p_send;
  v_copy := public._lib_copy_template(s.template_id, p_pid, auth.uid());
  if v_copy is null then raise exception 'That template is no longer there to copy.'; end if;
  insert into public.template_send_picks (send_id, program_id, status, copy_id, by_user)
  values (p_send, p_pid, 'added', v_copy, auth.uid())
  on conflict (send_id, program_id) do update
    set status = 'added', copy_id = excluded.copy_id, by_user = excluded.by_user, at = now();
  select coalesce(template_name, 'Untitled template') into v_title from public.practices where id = v_copy;
  return jsonb_build_object('copy_id', v_copy, 'title', v_title);
end $$;
revoke all on function public._template_send_take(uuid, uuid) from public, anon, authenticated;

-- Answer a send from a team at your school.
create or replace function public.template_pick(p_send uuid, p_add boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_pid uuid := public.current_program_id();
begin
  if v_pid is null or not public.is_program_staff(v_pid, auth.uid()) then
    raise exception 'Only a coach on this team can add templates.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.template_sends where id = p_send and to_program = v_pid) then
    raise exception 'That template wasn''t sent to this team.' using errcode = '42501';
  end if;
  if p_add then return public._template_send_take(p_send, v_pid); end if;
  insert into public.template_send_picks (send_id, program_id, status, by_user)
  values (p_send, v_pid, 'dismissed', auth.uid())
  on conflict (send_id, program_id) do update set status = 'dismissed', by_user = excluded.by_user, at = now();
  return jsonb_build_object('dismissed', true);
end $$;

-- What a code is for, before adding it.
create or replace function public.template_code_lookup(p_code text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_pid uuid := public.current_program_id(); r record;
begin
  if v_pid is null or not public.is_program_staff(v_pid, auth.uid()) then
    raise exception 'Only coaches can add templates from a code.' using errcode = '42501';
  end if;
  select s.id, s.template_id, s.expires_at, s.revoked_at, s.from_program, fp.name as from_name
    into r
    from public.template_sends s
    join public.programs fp on fp.id = s.from_program
   where s.code = upper(trim(p_code));
  if r.id is null then return jsonb_build_object('ok', false, 'why', 'No template has that code. Check it and try again.'); end if;
  if r.revoked_at is not null or r.expires_at <= now() then
    return jsonb_build_object('ok', false, 'why', 'That code has expired. Ask the coach for a new one.');
  end if;
  if r.from_program = v_pid then return jsonb_build_object('ok', false, 'why', 'That template is already your team''s.'); end if;
  return jsonb_build_object('ok', true, 'from', r.from_name) || public._template_summary(r.template_id);
end $$;

-- Add a template from a code.
create or replace function public.template_code_add(p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_pid uuid := public.current_program_id(); s public.template_sends%rowtype;
begin
  if v_pid is null or not public.is_program_staff(v_pid, auth.uid()) then
    raise exception 'Only coaches can add templates from a code.' using errcode = '42501';
  end if;
  select * into s from public.template_sends where code = upper(trim(p_code));
  if s.id is null then raise exception 'No template has that code. Check it and try again.'; end if;
  if s.revoked_at is not null or s.expires_at <= now() then raise exception 'That code has expired. Ask the coach for a new one.'; end if;
  if s.from_program = v_pid then raise exception 'That template is already your team''s.'; end if;
  return public._template_send_take(s.id, v_pid);
end $$;


-- ── 6. Who can call what ─────────────────────────────────────
revoke all on function public.template_send(uuid, uuid[]), public.template_share_code(uuid),
  public.template_share_revoke(uuid), public.template_share_status(uuid), public.template_inbox(),
  public.template_pick(uuid, boolean), public.template_code_lookup(text), public.template_code_add(text) from public, anon;
grant execute on function public.template_send(uuid, uuid[]), public.template_share_code(uuid),
  public.template_share_revoke(uuid), public.template_share_status(uuid), public.template_inbox(),
  public.template_pick(uuid, boolean), public.template_code_lookup(text), public.template_code_add(text) to authenticated;

-- Check: expect 8 functions.
select count(*) as template_share_functions from pg_proc
 where proname in ('template_send', 'template_share_code', 'template_share_revoke', 'template_share_status',
                   'template_inbox', 'template_pick', 'template_code_lookup', 'template_code_add');
