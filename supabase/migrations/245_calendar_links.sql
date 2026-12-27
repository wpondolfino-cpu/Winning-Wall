-- 245_calendar_links.sql
-- Calendar links: a team's schedule (games, practices, events) in someone's
-- own phone calendar (iPhone, Google), with no account. A coach makes a
-- link for the teams they pick (or all teams), labelled with who it's for,
-- and can turn any link off. The calendar app checks the link now and then
-- (iPhone about hourly, Google up to a day) and picks up changes.
--
-- The link is a long random code. The only thing it opens is the schedule
-- of the teams it was made for -- dates, times, places, bus times, notes.
-- No names, rosters or anything else.
--
-- Safe to run more than once.

create table if not exists public.schedule_feeds (
  id              uuid primary key default gen_random_uuid(),
  program_id      uuid references public.programs(id) on delete cascade,
  label           text not null check (length(trim(label)) > 0 and length(label) <= 60),
  -- The teams it shows. Empty = all of the program's teams (now and later).
  roster_ids      uuid[] not null default '{}',
  token           text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  revoked_at      timestamptz,
  -- When a calendar app last checked it (so a coach can see it's working).
  last_fetched_at timestamptz
);

alter table public.schedule_feeds enable row level security;
revoke all on public.schedule_feeds from anon;
grant select, insert, update, delete on public.schedule_feeds to authenticated;
drop trigger if exists set_program_id on public.schedule_feeds;
create trigger set_program_id before insert on public.schedule_feeds for each row execute function public.set_program_id();
drop policy if exists "staff_all" on public.schedule_feeds;
create policy "staff_all" on public.schedule_feeds
  for all to authenticated
  using (public.is_program_staff(program_id, auth.uid()))
  with check (public.is_program_staff(program_id, auth.uid()));
select public.add_program_scope('schedule_feeds');

-- What a calendar app gets for a link: the schedule of its teams, from 30
-- days ago to 6 months ahead. One row per team for a practice or event
-- that several of the link's teams share (each team keeps its own times).
-- Nothing at all for a wrong or turned-off link.
create or replace function public.schedule_feed(p_token text)
returns table (kind text, id uuid, team_id uuid, team_name text, item_date date, start_time time, end_time time,
               title text, location text, bus_time time, home_away text, note text, program_name text, tz text)
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  f public.schedule_feeds%rowtype;
  v_teams uuid[];
  v_from date := current_date - 30;
  v_to   date := current_date + 183;
begin
  if p_token is null or length(p_token) < 32 then return; end if;
  select * into f from public.schedule_feeds s where s.token = p_token and s.revoked_at is null;
  if not found then return; end if;
  update public.schedule_feeds set last_fetched_at = now() where schedule_feeds.id = f.id;

  select coalesce(array_agg(r.id), '{}') into v_teams
  from public.rosters r
  where r.program_id = f.program_id
    and (r.status is null or r.status = 'active')
    and (cardinality(f.roster_ids) = 0 or r.id = any(f.roster_ids));

  return query
  with teams as (
    select r.id as tid, r.name as tname from public.rosters r where r.id = any(v_teams)
  ),
  items as (
    -- Practices: one per team on the link that's in it, at that team's times.
    select 'practice'::text as k, pr.id as iid, t.tid, t.tname, pr.practice_date as d,
           public.team_practice_time(pr.team_times, pr.roster_ids, array[t.tid], 'start', pr.start_time) as st,
           public.team_practice_time(pr.team_times, pr.roster_ids, array[t.tid], 'end', pr.expected_end_time) as et,
           (t.tname || ' practice')::text as ttl, null::text as loc, null::time as bus, null::text as ha, pr.schedule_note as nt
    from public.practices pr
    join teams t on t.tid = any(pr.roster_ids)
    where pr.program_id = f.program_id and not pr.is_template and not coalesce(pr.is_tryout, false)
      and pr.practice_date between v_from and v_to
    union all
    select 'game', g.id, t.tid, t.tname, g.game_date, g.tip_time, null::time,
           t.tname || case g.home_away when 'away' then ' @ ' when 'home' then ' vs ' else ' vs ' end || coalesce(g.opponent, 'TBA'),
           g.location, g.bus_time, g.home_away, g.schedule_note
    from public.games g
    join teams t on t.tid = g.roster_id
    where g.program_id = f.program_id and g.game_date between v_from and v_to
    union all
    -- Events for everyone show once; events for some teams, once per team on the link.
    select 'event', e.id, null::uuid, null::text, e.event_date, e.start_time, null::time, e.title, e.location, null::time, null::text, e.schedule_note
    from public.schedule_events e
    where e.program_id = f.program_id and e.event_date between v_from and v_to
      and coalesce(cardinality(e.roster_ids), 0) = 0
    union all
    select 'event', e.id, t.tid, t.tname, e.event_date, e.start_time, null::time,
           case when cardinality(v_teams) > 1 and position(lower(t.tname) in lower(e.title)) = 0 then t.tname || ': ' || e.title else e.title end,
           e.location, null::time, null::text, e.schedule_note
    from public.schedule_events e
    join teams t on t.tid = any(e.roster_ids)
    where e.program_id = f.program_id and e.event_date between v_from and v_to
      and coalesce(cardinality(e.roster_ids), 0) > 0
  )
  select i.k, i.iid, i.tid, i.tname, i.d, i.st, i.et, i.ttl, i.loc, i.bus, i.ha, i.nt,
         p.name, coalesce(o.timezone, 'America/New_York')
  from items i
  join public.programs p on p.id = f.program_id
  left join public.organizations o on o.id = p.organization_id
  order by i.d, i.st nulls last;
end $$;

revoke all on function public.schedule_feed(text) from public;
grant execute on function public.schedule_feed(text) to anon, authenticated;

notify pgrst, 'reload schema';

-- Check: should say "calendar links ready | true"
select 'calendar links ready' as check,
       exists (select 1 from pg_proc where proname = 'schedule_feed') as ready;
