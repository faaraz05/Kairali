-- Remove required driver_id on delivery creation and automatically assign
-- auth.uid() as deliveries.driver_id when any user confirms/updates delivery status.
-- Also allow sales users to view and confirm unassigned (driver_id IS NULL) deliveries.

-- ---------------------------------------------------------------------------
-- 1. Broaden RLS so sales can see their own or unassigned deliveries
-- ---------------------------------------------------------------------------
drop policy if exists deliveries_select_authenticated on public.deliveries;
create policy deliveries_select_authenticated
  on public.deliveries for select to authenticated
  using (
    (select app.current_role()) in ('owner', 'accountant')
    or (
      (select app.current_role()) = 'sales'
      and (
        driver_id = (select auth.uid())
        or driver_id is null
      )
    )
  );

drop policy if exists delivery_items_select_authenticated on public.delivery_items;
create policy delivery_items_select_authenticated
  on public.delivery_items for select to authenticated
  using (
    (select app.current_role()) in ('owner', 'accountant')
    or (
      (select app.current_role()) = 'sales'
      and exists (
        select 1
        from public.deliveries d
        where d.id = delivery_id
          and (
            d.driver_id = (select auth.uid())
            or d.driver_id is null
          )
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Allow create_delivery() with p_driver_id = null
-- ---------------------------------------------------------------------------
create or replace function public.create_delivery(
  p_route_id bigint,
  p_driver_id uuid,
  p_delivered_on date,
  p_order_item_ids bigint[],
  p_client_request_id uuid default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing_id bigint;
  v_delivery_id bigint;
  v_item_ids bigint[];
  v_bad_status text;
  v_found_count integer;
  v_old_delivery_ids bigint[];
begin
  if app.current_role() not in ('owner', 'sales') then
    raise exception 'forbidden: owner or sales role required' using errcode = '42501';
  end if;

  if p_client_request_id is not null then
    select id into v_existing_id
    from public.deliveries
    where client_request_id = p_client_request_id;

    if v_existing_id is not null then
      return v_existing_id;
    end if;
  end if;

  if p_delivered_on is null then
    raise exception 'delivered_on is required';
  end if;

  if p_order_item_ids is null or coalesce(array_length(p_order_item_ids, 1), 0) = 0 then
    raise exception 'order_item_ids must be non-empty';
  end if;

  select array_agg(distinct x)
  into v_item_ids
  from unnest(p_order_item_ids) as x
  where x is not null;

  select count(*)
  into v_found_count
  from public.order_items oi
  where oi.id = any(v_item_ids);

  if v_found_count <> array_length(v_item_ids, 1) then
    raise exception 'one or more order_item_ids not found';
  end if;

  select o.status into v_bad_status
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  where oi.id = any(v_item_ids)
    and o.status not in ('New', 'Pending')
  limit 1;

  if v_bad_status is not null then
    raise exception 'cannot assign order items with order status %', v_bad_status;
  end if;

  if exists (
    select 1
    from public.delivery_items di
    join public.deliveries d on d.id = di.delivery_id
    where di.order_item_id = any(v_item_ids)
      and (di.confirmed_at is not null or d.driver_id is not null)
  ) then
    raise exception 'one or more order items are already assigned to a delivery';
  end if;

  -- Remember any unassigned stub deliveries whose items are being moved
  select array_agg(distinct di.delivery_id)
  into v_old_delivery_ids
  from public.delivery_items di
  join public.deliveries d on d.id = di.delivery_id
  where di.order_item_id = any(v_item_ids)
    and d.driver_id is null
    and di.confirmed_at is null;

  insert into public.deliveries (
    driver_id,
    route_id,
    delivered_on,
    status,
    client_request_id,
    created_by
  )
  values (
    p_driver_id,
    p_route_id,
    p_delivered_on,
    'Pending',
    p_client_request_id,
    auth.uid()
  )
  returning id into v_delivery_id;

  -- Remove unassigned stub items being consolidated, then insert under the new delivery
  if v_old_delivery_ids is not null then
    delete from public.delivery_items
    where order_item_id = any(v_item_ids)
      and delivery_id = any(v_old_delivery_ids);

    delete from public.deliveries d
    where d.id = any(v_old_delivery_ids)
      and d.driver_id is null
      and not exists (
        select 1 from public.delivery_items di where di.delivery_id = d.id
      );
  end if;

  insert into public.delivery_items (delivery_id, order_item_id)
  select v_delivery_id, id
  from unnest(v_item_ids) as id;

  update public.orders
  set status = 'Pending'
  where id in (
    select distinct oi.order_id
    from public.order_items oi
    where oi.id = any(v_item_ids)
  )
    and status = 'New';

  return v_delivery_id;
end;
$$;

revoke all on function public.create_delivery(bigint, uuid, date, bigint[], uuid) from public, anon;
grant execute on function public.create_delivery(bigint, uuid, date, bigint[], uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Update confirm_delivery() so auth.uid() is always assigned as driver_id
--    and sales can confirm unassigned deliveries
-- ---------------------------------------------------------------------------
create or replace function public.confirm_delivery(
  p_delivery_id bigint,
  p_lines jsonb,
  p_client_request_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text;
  v_delivery public.deliveries%rowtype;
  v_line record;
  v_di public.delivery_items%rowtype;
  v_oi public.order_items%rowtype;
  v_product public.products%rowtype;
  v_reason text;
  v_delivered integer;
  v_returned integer;
  v_over_delivered boolean;
  v_order_id bigint;
  v_spanned_order_ids bigint[] := '{}';
begin
  v_role := app.current_role();
  if v_role not in ('owner', 'accountant', 'sales') then
    raise exception 'forbidden: authenticated ERP role required' using errcode = '42501';
  end if;

  select * into v_delivery
  from public.deliveries
  where id = p_delivery_id
  for update;

  if not found then
    raise exception 'delivery not found';
  end if;

  if v_role = 'sales'
     and v_delivery.driver_id is not null
     and v_delivery.driver_id is distinct from auth.uid() then
    raise exception 'forbidden: sales can only confirm own or unassigned deliveries' using errcode = '42501';
  end if;

  if p_client_request_id is not null then
    if exists (
      select 1
      from app.rpc_requests
      where client_request_id = p_client_request_id
    ) then
      return;
    end if;
  end if;

  if v_delivery.status = 'Completed' then
    if p_client_request_id is not null then
      insert into app.rpc_requests (client_request_id, rpc_name)
      values (p_client_request_id, 'confirm_delivery')
      on conflict (client_request_id) do nothing;
    end if;
    return;
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'lines must be a non-empty array';
  end if;

  for v_line in
    select delivery_item_id, order_item_id, delivered, returned, reason, over_delivered
    from jsonb_to_recordset(p_lines) as x(
      delivery_item_id bigint,
      order_item_id bigint,
      delivered integer,
      returned integer,
      reason text,
      over_delivered boolean
    )
  loop
    v_delivered := v_line.delivered;
    v_returned := coalesce(v_line.returned, 0);
    v_reason := nullif(btrim(coalesce(v_line.reason, '')), '');
    v_over_delivered := coalesce(v_line.over_delivered, false);

    if v_delivered is null or v_delivered < 0 or v_returned < 0 then
      raise exception 'delivered must be >= 0 and returned must be >= 0';
    end if;

    if v_line.delivery_item_id is not null then
      select * into v_di
      from public.delivery_items
      where id = v_line.delivery_item_id
        and delivery_id = p_delivery_id
      for update;
    elsif v_line.order_item_id is not null then
      select * into v_di
      from public.delivery_items
      where order_item_id = v_line.order_item_id
        and delivery_id = p_delivery_id
      for update;
    else
      raise exception 'each line requires delivery_item_id or order_item_id';
    end if;

    if not found then
      raise exception 'delivery item not found for delivery %', p_delivery_id;
    end if;

    if v_di.confirmed_at is not null then
      continue;
    end if;

    select * into v_oi
    from public.order_items
    where id = v_di.order_item_id
    for update;

    select * into v_product
    from public.products
    where id = v_oi.product_id;

    if v_delivered > v_oi.qty or (v_delivered + v_returned) > v_oi.qty then
      if not v_over_delivered then
        raise exception 'over_delivered flag is required when delivered (%) + returned (%) exceeds ordered qty (%)',
          v_delivered, v_returned, v_oi.qty;
      end if;

      update public.order_items
      set qty = greatest(v_oi.qty, v_delivered, v_delivered + v_returned)
      where id = v_oi.id;
    end if;

    if v_returned > 0 and not v_product.recyclable and v_reason is null then
      raise exception 'reason is mandatory for returned non-recyclable goods';
    end if;

    if v_delivered > 0 then
      insert into public.finished_goods_movements (
        product_id,
        qty,
        type,
        source_table,
        source_id,
        user_id
      )
      values (
        v_oi.product_id,
        -v_delivered,
        'delivery',
        'delivery_items',
        v_di.id,
        auth.uid()
      );
    end if;

    if v_returned > 0 then
      if v_product.recyclable then
        insert into public.finished_goods_movements (
          product_id,
          qty,
          type,
          source_table,
          source_id,
          reason,
          user_id
        )
        values (
          v_oi.product_id,
          -v_returned,
          'recycle',
          'delivery_items',
          v_di.id,
          v_reason,
          auth.uid()
        );

        perform app.create_recycle_entry(
          v_oi.product_id,
          v_returned,
          25.00,
          v_delivery.delivered_on,
          'delivery_return',
          v_di.id,
          null
        );
      else
        insert into public.finished_goods_movements (
          product_id,
          qty,
          type,
          source_table,
          source_id,
          reason,
          user_id
        )
        values (
          v_oi.product_id,
          -v_returned,
          'wastage',
          'delivery_items',
          v_di.id,
          v_reason,
          auth.uid()
        );
      end if;
    end if;

    update public.delivery_items
    set delivered = v_delivered,
        returned = v_returned,
        reason = v_reason,
        over_delivered = v_over_delivered,
        confirmed_at = now(),
        confirmed_by = auth.uid()
    where id = v_di.id;

    v_spanned_order_ids := array_append(v_spanned_order_ids, v_oi.order_id);
  end loop;

  for v_order_id in
    select distinct oid
    from unnest(v_spanned_order_ids) as oid
  loop
    if not exists (
      select 1
      from public.order_items oi
      left join public.delivery_items di on di.order_item_id = oi.id
      where oi.order_id = v_order_id
        and di.confirmed_at is null
    ) then
      update public.orders
      set status = 'Delivered'
      where id = v_order_id
        and status in ('New', 'Pending');
    end if;
  end loop;

  -- Always assign the confirming user as the delivery driver; mark Completed when all items are confirmed
  if not exists (
    select 1
    from public.delivery_items di
    where di.delivery_id = p_delivery_id
      and di.confirmed_at is null
  ) then
    update public.deliveries
    set status = 'Completed',
        driver_id = auth.uid()
    where id = p_delivery_id;
  else
    update public.deliveries
    set driver_id = auth.uid()
    where id = p_delivery_id;
  end if;

  if p_client_request_id is not null then
    insert into app.rpc_requests (client_request_id, rpc_name)
    values (p_client_request_id, 'confirm_delivery')
    on conflict (client_request_id) do nothing;
  end if;
end;
$$;

revoke all on function public.confirm_delivery(bigint, jsonb, uuid) from public, anon;
grant execute on function public.confirm_delivery(bigint, jsonb, uuid) to authenticated;
