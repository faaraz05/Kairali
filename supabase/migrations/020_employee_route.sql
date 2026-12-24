-- Add optional route_id to public.employees for Sales / Dispatch users
-- and return route_id from public.get_my_profile().

alter table public.employees
  add column route_id bigint references public.routes(id);

create index idx_employees_route_id on public.employees (route_id);

drop function if exists public.get_my_profile();

create function public.get_my_profile()
returns table (
  user_id uuid,
  employee_id bigint,
  employee_name text,
  role text,
  active boolean,
  route_id bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    p.user_id,
    p.employee_id,
    e.name as employee_name,
    p.role,
    p.active,
    e.route_id
  from public.profiles p
  left join public.employees e on e.id = p.employee_id
  where p.user_id = auth.uid()
  limit 1;
$$;

revoke all on function public.get_my_profile() from public, anon;
grant execute on function public.get_my_profile() to authenticated;
