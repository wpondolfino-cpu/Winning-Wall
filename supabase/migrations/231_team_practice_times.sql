-- 231_team_practice_times.sql
-- Different start and end times per team on a combined practice
-- ("Varsity 3:00, JV 3:30"). practices.team_times holds, per team,
-- {"<roster id>": {"start": "15:30", "end": "17:00"}}; a team with no entry
-- (or no start/end) uses the practice's own start / expected end. The
-- practice's start_time stays the first team's start, and the plan's block
-- times keep running from it.
--
-- Parents see their child's team's times on their schedule (home team
-- first, then a team they swing to). Safe to run more than once.

alter table public.practices
  add column if not exists team_times jsonb not null default '{}'::jsonb;

-- The time for whichever of these teams is in the practice (first match
-- wins, so pass the home team first), else the practice's own time.
create or replace function public.team_practice_time(p_times jsonb, p_practice_rosters uuid[], p_teams uuid[], p_which text, p_default time)
returns time
language plpgsql
immutable
as $$
declare
  r uuid;
  v text;
begin
  if p_times is null or p_times = '{}'::jsonb or p_teams is null then return p_default; end if;
  foreach r in array p_teams loop
    if r = any(p_practice_rosters) then
      v := p_times -> r::text ->> p_which;
      if v is not null and v <> '' then return v::time; end if;
      return p_default;
    end if;
  end loop;
  return p_default;
end;
$$;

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
    select 'practice'::text as kind, pr.id, pr.practice_date as d,
           public.team_practice_time(pr.team_times, pr.roster_ids, public._child_rosters(p_player), 'start', pr.start_time) as st,
           public.team_practice_time(pr.team_times, pr.roster_ids, public._child_rosters(p_player), 'end', pr.expected_end_time) as et,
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

-- Check: should say "team practice times ready | true"
select 'team practice times ready' as check,
       exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'practices' and column_name = 'team_times') as ready;
