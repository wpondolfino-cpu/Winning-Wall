-- 225_reset_requests_by_program.sql
-- "Forgot password" requests: each program only sees its own people's.
--
-- Before: any coach on staff of any program could read every request on the
-- platform (names and emails), and any head coach could change them.
-- Now:
--   * a request matched to an account is seen (and dismissed) by the staff
--     of a program that person belongs to
--   * a request that didn't match any account (wrong email typed) goes to
--     platform admins only, who can pick the right account for it
-- Anyone can still send a request from the sign-in page.
--
-- Also: the old reset_user_password(user, password) database function
-- (migration 150) let any coach set any player's password to one of their
-- choosing, in any program. Nothing in the app uses it anymore (resets go
-- through the reset-password edge function, which checks the program), so
-- it's closed to signed-in users here. Safe to run twice.

drop policy if exists "admins_read_reset"   on public.password_reset_requests;
drop policy if exists "admins_update_reset" on public.password_reset_requests;
drop policy if exists "staff_read_reset"    on public.password_reset_requests;
drop policy if exists "staff_update_reset"  on public.password_reset_requests;
drop policy if exists "reset_requests_read"   on public.password_reset_requests;
drop policy if exists "reset_requests_update" on public.password_reset_requests;

-- Is the caller on staff of a program this account belongs to?
create or replace function public.staffs_person(p_person uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and p_person is not null and exists (
    select 1
    from public.program_members target
    join public.program_members me
      on me.program_id = target.program_id
     and me.user_id = auth.uid()
     and me.status = 'active'
     and me.role in ('head_coach', 'coach')
    where target.user_id = p_person
  );
$$;
revoke all on function public.staffs_person(uuid) from public, anon;
grant execute on function public.staffs_person(uuid) to authenticated;

create policy "reset_requests_read" on public.password_reset_requests
  for select using (public.is_platform_admin(auth.uid()) or public.staffs_person(player_id));

create policy "reset_requests_update" on public.password_reset_requests
  for update using (public.is_platform_admin(auth.uid()) or public.staffs_person(player_id))
  with check (public.is_platform_admin(auth.uid()) or public.staffs_person(player_id));

-- The old direct reset: nobody signed in can call it now.
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'reset_user_password') then
    revoke all on function public.reset_user_password(uuid, text) from public, anon, authenticated;
  end if;
end $$;

-- Check: the two new rules are in place.
select 'reset request rules' as item, count(*)::text as value
from pg_policies
where schemaname = 'public' and tablename = 'password_reset_requests'
  and policyname in ('reset_requests_read', 'reset_requests_update');
