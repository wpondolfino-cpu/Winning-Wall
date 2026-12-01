-- 226_tryout_practice_wins.sql
-- Practice wins for tryout pool kids who don't have an account yet.
--
-- A win used to need an account (player_id). Now it can belong to a
-- tryout pool kid instead (tryout_player_id). When that kid later links
-- an account, their wins move onto the account automatically, so their
-- tryout results count toward their record.
--
-- A win for a pool kid who already has an account is saved on both:
-- the account (so it counts right away) and the pool kid.
--
-- Leaderboards and crowning count by account, so a win with no account
-- yet simply isn't counted until the kid links one.

alter table public.practice_wins
  add column if not exists tryout_player_id uuid references public.tryout_players(id) on delete cascade;

alter table public.practice_wins alter column player_id drop not null;

alter table public.practice_wins drop constraint if exists practice_wins_someone;
alter table public.practice_wins
  add constraint practice_wins_someone check (player_id is not null or tryout_player_id is not null);

create index if not exists practice_wins_tryout_idx on public.practice_wins(tryout_player_id);

-- A pool kid links an account (or is relinked): their account-less wins
-- move onto it.
create or replace function public.carry_tryout_wins()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.linked_profile_id is not null
     and new.linked_profile_id is distinct from old.linked_profile_id then
    update public.practice_wins
       set player_id = new.linked_profile_id
     where tryout_player_id = new.id
       and (player_id is null or player_id = old.linked_profile_id);
  end if;
  return new;
end;
$$;
revoke all on function public.carry_tryout_wins() from public, anon, authenticated;

drop trigger if exists carry_tryout_wins on public.tryout_players;
create trigger carry_tryout_wins
  after update of linked_profile_id on public.tryout_players
  for each row execute function public.carry_tryout_wins();

-- Check: should say "tryout wins ready | true | 1"
select 'tryout wins ready' as check,
       exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'practice_wins' and column_name = 'tryout_player_id') as has_column,
       (select count(*) from pg_trigger where tgname = 'carry_tryout_wins') as triggers;
