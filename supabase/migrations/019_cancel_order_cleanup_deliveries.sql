-- Clean up orphaned deliveries when an order is cancelled:
-- 1. Update cancel_order() so any delivery left with 0 delivery_items is deleted,
--    and any mixed delivery whose remaining items are all confirmed is marked Completed.
-- 2. Remove any existing orphaned deliveries that have 0 delivery_items.

create or replace function public.cancel_order(
  p_order_id bigint,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_reason text;
  v_affected_delivery_ids bigint[];
begin
  if app.current_role() not in ('owner', 'accountant', 'sales') then
    raise exception 'forbidden: owner, accountant, or sales role required' using errcode = '42501';
  end if;

  v_reason := btrim(coalesce(p_reason, ''));
  if v_reason = '' then
    raise exception 'cancel reason is mandatory';
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'order not found';
  end if;

  if v_order.status not in ('New', 'Pending') then
    raise exception 'cannot cancel order with status %', v_order.status;
  end if;

  if exists (
    select 1
    from public.delivery_items di
    join public.order_items oi on oi.id = di.order_item_id
    where oi.order_id = p_order_id
      and di.confirmed_at is not null
  ) then
    raise exception 'cannot cancel order after delivery confirmation has started';
  end if;

  select coalesce(array_agg(distinct di.delivery_id), '{}'::bigint[])
  into v_affected_delivery_ids
  from public.delivery_items di
  join public.order_items oi on oi.id = di.order_item_id
  where oi.order_id = p_order_id
    and di.confirmed_at is null;

  delete from public.delivery_items di
  using public.order_items oi
  where di.order_item_id = oi.id
    and oi.order_id = p_order_id
    and di.confirmed_at is null;

  delete from public.deliveries d
  where d.id = any(v_affected_delivery_ids)
    and not exists (
      select 1
      from public.delivery_items di
      where di.delivery_id = d.id
    );

  update public.deliveries d
  set status = 'Completed'
  where d.id = any(v_affected_delivery_ids)
    and d.status <> 'Completed'
    and exists (
      select 1
      from public.delivery_items di
      where di.delivery_id = d.id
    )
    and not exists (
      select 1
      from public.delivery_items di
      where di.delivery_id = d.id
        and di.confirmed_at is null
    );

  update public.orders
  set status = 'Cancelled',
      cancel_reason = v_reason
  where id = p_order_id;
end;
$$;

revoke all on function public.cancel_order(bigint, text) from public, anon;
grant execute on function public.cancel_order(bigint, text) to authenticated;

-- One-time cleanup of any existing orphaned deliveries with no delivery_items
delete from public.deliveries d
where not exists (
  select 1
  from public.delivery_items di
  where di.delivery_id = d.id
);
