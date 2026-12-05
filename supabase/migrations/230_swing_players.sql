-- 230_swing_players.sql
-- Swing players: a player keeps one home team (profiles.home_roster_id)
-- and can also play for other teams (profiles.extra_roster_ids).
--
-- On the other teams too: practices (expected there, on their schedule),
-- games, team announcements and quizzes, and their parents' schedule and
-- announcements. Home team only: leaderboards, competitions, stats and
-- records, season reset, family sign-ups / checklists / settings.
--
-- Only coaches can change it. Safe to run more than once.

alter table public.profiles
  add column if not exists extra_roster_ids uuid[] not null default '{}';
create index if not exists profiles_extra_rosters_idx on public.profiles using gin (extra_roster_ids);

-- ── Only coaches change who plays for what ──────────────────────
create or replace function public.protect_extra_rosters()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is null or current_user not in ('authenticated', 'anon') then return new; end if;
  if new.extra_roster_ids is distinct from old.extra_roster_ids and not public.is_staff(auth.uid()) then
    raise exception 'Only coaches can change extra_roster_ids' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists protect_extra_rosters on public.profiles;
create trigger protect_extra_rosters
  before update of extra_roster_ids on public.profiles
  for each row execute function public.protect_extra_rosters();

-- A home team is never also an extra team; a deleted team drops out.
create or replace function public.tidy_extra_rosters()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.extra_roster_ids := coalesce((
    select array_agg(distinct x) from unnest(new.extra_roster_ids) x
     where x is distinct from new.home_roster_id
       and exists (select 1 from public.rosters r where r.id = x)), '{}');
  return new;
end;
$$;
drop trigger if exists tidy_extra_rosters on public.profiles;
create trigger tidy_extra_rosters
  before insert or update of extra_roster_ids, home_roster_id on public.profiles
  for each row execute function public.tidy_extra_rosters();

create or replace function public.drop_deleted_roster_from_extras()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.profiles set extra_roster_ids = array_remove(extra_roster_ids, old.id)
   where old.id = any(extra_roster_ids);
  return old;
end;
$$;
revoke all on function public.drop_deleted_roster_from_extras() from public, anon, authenticated;
drop trigger if exists drop_deleted_roster_from_extras on public.rosters;
create trigger drop_deleted_roster_from_extras
  after delete on public.rosters
  for each row execute function public.drop_deleted_roster_from_extras();

-- ── Practices on a swing player's schedule ──────────────────────
create or replace function public.is_effective_attendee(p_practice_id uuid, p_player_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select
    exists (
      select 1
      from public.practices pr
      join public.profiles pl on pl.id = p_player_id
      where pr.id = p_practice_id
        and (pl.home_roster_id = any(pr.roster_ids) or pl.extra_roster_ids && pr.roster_ids)
    )
    or exists (
      select 1 from public.practice_attendance_overrides o
      where o.practice_id = p_practice_id
        and o.player_id = p_player_id
        and o.override_type = 'call_up'
    );
$$;

create or replace function public.practice_on_my_schedule(p_practice_id uuid, p_player_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.practices pr
    join public.profiles pl on pl.id = p_player_id
    where pr.id = p_practice_id
      and not pr.is_template
      and (pl.home_roster_id = any(pr.roster_ids) or pl.extra_roster_ids && pr.roster_ids)
  )
  or exists (
    select 1 from public.practice_attendance_overrides o
    where o.practice_id = p_practice_id
      and o.player_id = p_player_id
      and o.override_type = 'call_up'
  );
$$;

create or replace function public.is_attending_practice(p_practice_id uuid, p_player_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    exists (
      select 1
      from public.practices pr
      join public.profiles pl on pl.id = p_player_id
      where pr.id = p_practice_id
        and (pl.home_roster_id = any(pr.roster_ids) or pl.extra_roster_ids && pr.roster_ids)
        and not exists (
          select 1 from public.practice_attendance_overrides o
          where o.practice_id = p_practice_id
            and o.player_id = p_player_id
            and o.override_type = 'absent'
        )
    )
    or exists (
      select 1 from public.practice_attendance_overrides o
      where o.practice_id = p_practice_id
        and o.player_id = p_player_id
        and o.override_type = 'call_up'
    );
$$;

-- ── Games ───────────────────────────────────────────────────────
drop policy if exists "games_player_read_schedule" on public.games;
create policy "games_player_read_schedule" on public.games
  for select using (
    roster_id is null
    or exists (
      select 1 from public.profiles pl
      where pl.id = auth.uid() and (pl.home_roster_id = games.roster_id or games.roster_id = any(pl.extra_roster_ids))
    )
  );

-- ── Team announcements ─────────────────────────────────────────
drop policy if exists "announcements_parents_only_hidden" on public.announcements;
create policy "announcements_parents_only_hidden" on public.announcements
  as restrictive for select
  using (public.is_staff(auth.uid())
         or (audience <> 'parents'
             and (coalesce(cardinality(roster_ids), 0) = 0
                  or exists (select 1 from public.profiles p where p.id = auth.uid()
                              and (p.home_roster_id = any(roster_ids) or p.extra_roster_ids && roster_ids)))));

-- ── Quizzes ────────────────────────────────────────────────────
create or replace function public.quiz_on_game_roster(p_quiz uuid, p_player uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.quizzes z
    join public.profiles p on p.id = p_player and p.role in ('player', 'test_player')
    left join public.games g on g.id = z.game_id
    where z.id = p_quiz
      and (
        (cardinality(z.roster_ids) > 0 and (p.home_roster_id = any(z.roster_ids) or p.extra_roster_ids && z.roster_ids))
        or (g.id is not null and exists (
              select 1 from public.game_call_ups c where c.game_id = g.id and c.player_id = p_player))
        or (cardinality(z.roster_ids) = 0 and (g.roster_id is null or p.home_roster_id = g.roster_id or g.roster_id = any(p.extra_roster_ids)))
      )
  )
$$;

-- ── Parents: every team their child plays for ───────────────────
create or replace function public._child_rosters(p_player uuid)
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_remove(array[p.home_roster_id] || p.extra_roster_ids, null), '{}')
    from public.profiles p where p.id = p_player;
$$;
revoke all on function public._child_rosters(uuid) from public, anon;

create or replace function public.parent_schedule(p_player uuid, p_days int default 42)
returns table (kind text, id uuid, item_date date, start_time time, end_time time, title text, location text,
               bus_time time, home_away text, note text, absence_reason text,
               changed text, old_date date, old_time time)
language plpgsql stable security definer set search_path = public as $$
declare
  t record;
  v_to date := current_date + least(greatest(coalesce(p_days, 42), 1), 180);
begin
  if not public._is_parent_of(p_player) then return; end if;
  select * into t from public._child_team(p_player);
  return query
  with items as (
    select 'practice'::text as kind, pr.id, pr.practice_date as d, pr.start_time as st, pr.expected_end_time as et,
           'Practice'::text as title, null::text as loc, null::time as bus, null::text as ha, pr.schedule_note as note
    from public.practices pr
    where pr.program_id = t.program_id and not pr.is_template and not coalesce(pr.is_tryout, false)
      and pr.practice_date between current_date and v_to
      and (pr.roster_ids && public._child_rosters(p_player)
           or exists (select 1 from public.practice_attendance_overrides o
                      where o.practice_id = pr.id and o.player_id = p_player and o.override_type = 'call_up'))
    union all
    select 'game', g.id, g.game_date, g.tip_time, null::time,
           case g.home_away when 'away' then '@ ' when 'home' then 'vs ' else '' end || g.opponent,
           g.location, g.bus_time, g.home_away, g.schedule_note
    from public.games g
    where g.program_id = t.program_id and g.game_date between current_date and v_to
      and (g.roster_id = any(public._child_rosters(p_player))
           or exists (select 1 from public.game_call_ups c where c.game_id = g.id and c.player_id = p_player))
    union all
    select 'event', e.id, e.event_date, e.start_time, null::time, e.title, e.location, null::time, null::text, e.schedule_note
    from public.schedule_events e
    where e.program_id = t.program_id and e.event_date between current_date and v_to
      and (coalesce(cardinality(e.roster_ids), 0) = 0 or e.roster_ids && public._child_rosters(p_player))
  )
  select i.kind, i.id, i.d, i.st, i.et, i.title, i.loc, i.bus, i.ha, i.note,
         (select a.reason from public.parent_absences a where a.player_id = p_player and a.item_id = i.id limit 1),
         c.change, c.old_date, c.old_time
  from items i
  left join lateral (
    select sc.change, sc.old_date, sc.old_time from public.schedule_changes sc
    where sc.item_id = i.id and sc.changed_at > now() - interval '7 days'
    order by sc.changed_at desc limit 1
  ) c on true
  order by i.d, i.st nulls last;
end $$;

create or replace function public.parent_cancellations(p_player uuid)
returns table (kind text, item_id uuid, label text, old_date date, old_time time, changed_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare t record;
begin
  if not public._is_parent_of(p_player) then return; end if;
  select * into t from public._child_team(p_player);
  return query
  select sc.item_kind, sc.item_id, sc.label, sc.old_date, sc.old_time, sc.changed_at
  from public.schedule_changes sc
  where sc.program_id = t.program_id and sc.change = 'cancelled'
    and sc.old_date >= current_date and sc.changed_at > now() - interval '14 days'
    and (coalesce(cardinality(sc.roster_ids), 0) = 0 or sc.roster_ids && public._child_rosters(p_player))
    and sc.label <> 'Tryout'
  order by sc.old_date;
end $$;

create or replace function public.parent_announcements(p_player uuid)
returns table (id uuid, message text, coach_name text, is_pinned boolean, created_at timestamptz, read boolean)
language plpgsql stable security definer set search_path = public as $$
declare t record;
begin
  if not public._is_parent_of(p_player) then return; end if;
  select * into t from public._child_team(p_player);
  return query
  select a.id, a.message, a.coach_name, a.is_pinned, a.created_at,
         exists (select 1 from public.announcement_parent_reads r where r.announcement_id = a.id and r.parent_id = auth.uid())
  from public.announcements a
  where a.program_id = t.program_id and a.audience in ('parents', 'both')
    and (coalesce(cardinality(a.roster_ids), 0) = 0 or a.roster_ids && public._child_rosters(p_player))
  order by a.is_pinned desc, a.created_at desc
  limit 30;
end $$;

create or replace function public.parent_mark_read(p_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
begin
  if (select role from public.profiles where id = auth.uid()) <> 'parent' then return; end if;
  insert into public.announcement_parent_reads (announcement_id, parent_id)
  select a.id, auth.uid() from public.announcements a
  where a.id = any(p_ids) and a.audience in ('parents', 'both')
    and exists (select 1 from public.family_links f join public.profiles p on p.id = f.player_id
                where f.parent_id = auth.uid() and f.status = 'active' and f.program_id = a.program_id
                  and (coalesce(cardinality(a.roster_ids), 0) = 0 or p.home_roster_id = any(a.roster_ids) or p.extra_roster_ids && a.roster_ids))
  on conflict do nothing;
end $$;

create or replace function public.announcement_parent_stats(p_ids uuid[])
returns table (announcement_id uuid, seen int, total int)
language sql stable security definer set search_path = public as $$
  select a.id,
         (select count(*) from public.announcement_parent_reads r where r.announcement_id = a.id)::int,
         (select count(distinct f.parent_id) from public.family_links f
          join public.profiles p on p.id = f.player_id
          where f.program_id = a.program_id and f.status = 'active'
            and (coalesce(cardinality(a.roster_ids), 0) = 0 or p.home_roster_id = any(a.roster_ids) or p.extra_roster_ids && a.roster_ids))::int
  from public.announcements a
  where a.id = any(p_ids) and public.is_program_staff(a.program_id, auth.uid());
$$;

-- Check: should say "swing players ready | true | 3"
select 'swing players ready' as check,
       exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'extra_roster_ids') as has_column,
       (select count(*) from pg_trigger where tgname in ('protect_extra_rosters', 'tidy_extra_rosters', 'drop_deleted_roster_from_extras')) as triggers;
