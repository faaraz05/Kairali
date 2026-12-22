-- Week 6 UX & Workflow Updates:
-- 1. Make deliveries.driver_id nullable so linked-customer orders auto-create
--    a Pending delivery mapped by route_id (driver assigned on day of delivery).
-- 2. Add public.assign_delivery_driver() and public.assign_route_driver() RPCs.
-- 3. Update public.create_order():
--      - Linked customer -> order status 'Pending', auto-create Pending delivery (driver_id NULL, mapped by route_id)
--      - Walk-in Customer -> order status 'Delivered', auto-create Completed delivery (driver_id = auth.uid()),
--        mark delivery_items confirmed, and deduct finished_goods_movements immediately.
-- 4. Update public.v_day_cash_summary_for_date() so Walk-in Customer cash/UPI payments
--    appear in cash_pos_sales / upi_pos_sales (and are excluded from handed_over_cash_collections
--    to prevent double-counting).

-- ---------------------------------------------------------------------------
-- 1. Nullable driver_id on public.deliveries + RLS update
-- ---------------------------------------------------------------------------
alter table public.deliveries
  alter column driver_id drop not null;

drop policy if exists deliveries_select_authenticated on public.deliveries;
create policy deliveries_select_authenticated
  on public.deliveries for select to authenticated
  using (
    (select app.current_role()) in ('owner', 'accountant')
    or (
      (select app.current_role()) = 'sales'
      and (
        driver_id = (select auth.uid())
        or (driver_id is null and created_by = (select auth.uid()))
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
            or (d.driver_id is null and d.created_by = (select auth.uid()))
          )
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Driver Assignment RPCs (assign driver on day of delivery)
-- ---------------------------------------------------------------------------
create or replace function public.assign_delivery_driver(
  p_delivery_id bigint,
  p_driver_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if app.current_role() not in ('owner', 'accountant', 'sales') then
    raise exception 'forbidden: authenticated ERP role required' using errcode = '42501';
  end if;

  if p_driver_id is null then
    raise exception 'driver_id is required';
  end if;

  if not exists (
    select 1
    from public.profiles p
    where p.user_id = p_driver_id
      and p.active = true
  ) then
    raise exception 'driver profile not found or inactive';
  end if;

  update public.deliveries
  set driver_id = p_driver_id
  where id = p_delivery_id;

  if not found then
    raise exception 'delivery not found';
  end if;
end;
$$;

revoke all on function public.assign_delivery_driver(bigint, uuid) from public, anon;
grant execute on function public.assign_delivery_driver(bigint, uuid) to authenticated;

create or replace function public.assign_route_driver(
  p_route_id bigint,
  p_delivered_on date,
  p_driver_id uuid
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if app.current_role() not in ('owner', 'accountant', 'sales') then
    raise exception 'forbidden: authenticated ERP role required' using errcode = '42501';
  end if;

  if p_driver_id is null then
    raise exception 'driver_id is required';
  end if;

  if p_delivered_on is null then
    raise exception 'delivered_on is required';
  end if;

  if not exists (
    select 1
    from public.profiles p
    where p.user_id = p_driver_id
      and p.active = true
  ) then
    raise exception 'driver profile not found or inactive';
  end if;

  update public.deliveries d
  set driver_id = p_driver_id
  where d.delivered_on = p_delivered_on
    and d.status = 'Pending'
    and (
      (p_route_id is null and d.route_id is null)
      or d.route_id = p_route_id
    );

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.assign_route_driver(bigint, date, uuid) from public, anon;
grant execute on function public.assign_route_driver(bigint, date, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Update public.create_order() to auto-create delivery
-- ---------------------------------------------------------------------------
create or replace function public.create_order(
  p_customer_id bigint,
  p_delivery_date date,
  p_route_id bigint,
  p_items jsonb,
  p_notes text default null,
  p_client_request_id uuid default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing_id bigint;
  v_order_id bigint;
  v_cust_name text;
  v_cust_route_id bigint;
  v_route_id bigint;
  v_is_walk_in boolean := false;
  v_delivery_id bigint;
  v_item record;
  v_oi_id bigint;
  v_di_id bigint;
  v_unit_price numeric(12,2);
begin
  if app.current_role() not in ('owner', 'accountant', 'sales') then
    raise exception 'forbidden: owner, accountant, or sales role required' using errcode = '42501';
  end if;

  if p_client_request_id is not null then
    select id into v_existing_id
    from public.orders
    where client_request_id = p_client_request_id;

    if v_existing_id is not null then
      return v_existing_id;
    end if;
  end if;

  if p_delivery_date is null then
    raise exception 'delivery_date is required';
  end if;

  select name, route_id
  into v_cust_name, v_cust_route_id
  from public.customers
  where id = p_customer_id;

  if not found then
    raise exception 'customer not found';
  end if;

  v_is_walk_in := lower(btrim(v_cust_name)) = 'walk-in customer';
  v_route_id := coalesce(p_route_id, v_cust_route_id);

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'items must be a non-empty array';
  end if;

  insert into public.orders (
    customer_id,
    delivery_date,
    route_id,
    status,
    notes,
    client_request_id,
    created_by
  )
  values (
    p_customer_id,
    p_delivery_date,
    v_route_id,
    case when v_is_walk_in then 'Delivered' else 'Pending' end,
    p_notes,
    p_client_request_id,
    auth.uid()
  )
  returning id into v_order_id;

  insert into public.deliveries (
    driver_id,
    route_id,
    delivered_on,
    status,
    client_request_id,
    created_by
  )
  values (
    case when v_is_walk_in then auth.uid() else null end,
    v_route_id,
    p_delivery_date,
    case when v_is_walk_in then 'Completed' else 'Pending' end,
    null,
    auth.uid()
  )
  returning id into v_delivery_id;

  for v_item in
    select product_id, qty
    from jsonb_to_recordset(p_items) as x(product_id bigint, qty integer)
  loop
    if v_item.product_id is null or v_item.qty is null or v_item.qty <= 0 then
      raise exception 'each order item requires product_id and qty > 0';
    end if;

    v_unit_price := null;

    select cp.price into v_unit_price
    from public.customer_prices cp
    where cp.customer_id = p_customer_id
      and cp.product_id = v_item.product_id
      and cp.active = true;

    if v_unit_price is null then
      select p.price into v_unit_price
      from public.products p
      where p.id = v_item.product_id;

      if not found then
        raise exception 'product % not found', v_item.product_id;
      end if;
    end if;

    insert into public.order_items (order_id, product_id, qty, unit_price)
    values (v_order_id, v_item.product_id, v_item.qty, v_unit_price)
    returning id into v_oi_id;

    insert into public.delivery_items (
      delivery_id,
      order_item_id,
      delivered,
      returned,
      reason,
      over_delivered,
      confirmed_at,
      confirmed_by
    )
    values (
      v_delivery_id,
      v_oi_id,
      case when v_is_walk_in then v_item.qty else 0 end,
      0,
      null,
      false,
      case when v_is_walk_in then now() else null end,
      case when v_is_walk_in then auth.uid() else null end
    )
    returning id into v_di_id;

    if v_is_walk_in then
      insert into public.finished_goods_movements (
        product_id,
        qty,
        type,
        source_table,
        source_id,
        user_id,
        reason
      )
      values (
        v_item.product_id,
        -v_item.qty,
        'delivery',
        'delivery_items',
        v_di_id,
        auth.uid(),
        'Walk-in order delivery'
      );
    end if;
  end loop;

  return v_order_id;
end;
$$;

revoke all on function public.create_order(bigint, date, bigint, jsonb, text, uuid) from public, anon;
grant execute on function public.create_order(bigint, date, bigint, jsonb, text, uuid) to authenticated;

-- Allow create_delivery() to reassign items from auto-created unassigned Pending deliveries
-- while still blocking reassignment of confirmed or already-driver-assigned deliveries.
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

  if p_driver_id is null then
    raise exception 'driver_id is required';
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
-- 4. Update public.v_day_cash_summary_for_date() for Walk-in Customer payments
-- ---------------------------------------------------------------------------
create or replace function public.v_day_cash_summary_for_date(
  p_date date default (now() at time zone 'Asia/Kolkata')::date
)
returns table (
  summary_date date,
  is_closed boolean,
  opening_float numeric(12,2),
  cash_pos_sales numeric(12,2),
  upi_pos_sales numeric(12,2),
  handed_over_cash_collections numeric(12,2),
  cash_expenses numeric(12,2),
  cash_voids_on_date numeric(12,2),
  upi_voids_on_date numeric(12,2),
  expected_cash numeric(12,2),
  actual_cash numeric(12,2),
  diff numeric(12,2),
  float_change_reason text,
  closed_by uuid
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_date date;
  v_closing public.cash_closings%rowtype;
  v_has_closing boolean := false;
  v_opening_float numeric(12,2);
  v_cash_pos_sales numeric(12,2);
  v_upi_pos_sales numeric(12,2);
  v_walkin_cash numeric(12,2);
  v_walkin_upi numeric(12,2);
  v_handed_over_cash numeric(12,2);
  v_cash_expenses numeric(12,2);
  v_cash_voids numeric(12,2);
  v_upi_voids numeric(12,2);
  v_expected_cash numeric(12,2);
begin
  if app.current_role() not in ('owner', 'accountant') then
    raise exception 'forbidden: owner or accountant role required' using errcode = '42501';
  end if;

  v_date := coalesce(p_date, (now() at time zone 'Asia/Kolkata')::date);

  select * into v_closing
  from public.cash_closings cc
  where cc.closing_date = v_date;
  v_has_closing := found;

  if v_has_closing then
    v_opening_float := v_closing.opening_float;
  else
    select coalesce(
      (
        select cc2.actual_cash
        from public.cash_closings cc2
        where cc2.closing_date < v_date
        order by cc2.closing_date desc
        limit 1
      ),
      0.00
    )
    into v_opening_float;
  end if;

  select
    round(coalesce(sum(case when pp.mode = 'cash' then pp.amount else 0 end), 0), 2)::numeric(12,2),
    round(coalesce(sum(case when pp.mode = 'UPI' then pp.amount else 0 end), 0), 2)::numeric(12,2)
  into v_cash_pos_sales, v_upi_pos_sales
  from public.pos_payments pp
  join public.pos_sales ps on ps.id = pp.sale_id
  where ps.sale_date = v_date;

  -- Walk-in Customer order payments count inside Cash/UPI POS Sales on their effective cash day
  select
    round(coalesce(sum(case when p.mode = 'cash' then p.amount else 0 end), 0), 2)::numeric(12,2),
    round(coalesce(sum(case when p.mode = 'UPI' then p.amount else 0 end), 0), 2)::numeric(12,2)
  into v_walkin_cash, v_walkin_upi
  from public.payments p
  join public.customers c on c.id = p.customer_id
  where lower(btrim(c.name)) = 'walk-in customer'
    and (
      (p.mode = 'cash' and p.handed_over = true and (
        case
          when p.received_by is distinct from p.handed_over_by
            then (p.handed_over_at at time zone 'Asia/Kolkata')::date
          else p.paid_on
        end
      ) = v_date)
      or (p.mode = 'UPI' and p.paid_on = v_date)
    );

  v_cash_pos_sales := round(v_cash_pos_sales + v_walkin_cash, 2)::numeric(12,2);
  v_upi_pos_sales := round(v_upi_pos_sales + v_walkin_upi, 2)::numeric(12,2);

  -- D-07: Only non-walk-in cash collections handed over at the counter count here
  -- (Walk-in cash is already included in v_cash_pos_sales to prevent double-counting).
  select round(coalesce(sum(p.amount), 0), 2)::numeric(12,2)
  into v_handed_over_cash
  from public.payments p
  join public.customers c on c.id = p.customer_id
  where lower(btrim(c.name)) <> 'walk-in customer'
    and p.mode = 'cash'
    and p.handed_over = true
    and (
      case
        when p.received_by is distinct from p.handed_over_by
          then (p.handed_over_at at time zone 'Asia/Kolkata')::date
        else p.paid_on
      end
    ) = v_date;

  -- D-09: Only cash expenses reduce expected cash
  select round(coalesce(sum(e.amount), 0), 2)::numeric(12,2)
  into v_cash_expenses
  from public.expenses e
  where e.payment_mode = 'cash'
    and e.spent_on = v_date;

  -- D-05: Cash/UPI refunds from voided bills are posted on voided_on
  select
    round(coalesce(sum(case when pp.mode = 'cash' then pp.amount else 0 end), 0), 2)::numeric(12,2),
    round(coalesce(sum(case when pp.mode = 'UPI' then pp.amount else 0 end), 0), 2)::numeric(12,2)
  into v_cash_voids, v_upi_voids
  from public.pos_payments pp
  join public.pos_sales ps on ps.id = pp.sale_id
  where ps.pay_status = 'void'
    and ps.voided_on = v_date;

  v_expected_cash := case
    when v_has_closing then v_closing.expected_cash
    else round(v_opening_float + v_cash_pos_sales + v_handed_over_cash - v_cash_expenses - v_cash_voids, 2)::numeric(12,2)
  end;

  return query
  select
    v_date,
    v_has_closing,
    v_opening_float,
    v_cash_pos_sales,
    v_upi_pos_sales,
    v_handed_over_cash,
    v_cash_expenses,
    v_cash_voids,
    v_upi_voids,
    v_expected_cash,
    case when v_has_closing then v_closing.actual_cash else null end,
    case when v_has_closing then v_closing.diff else null end,
    case when v_has_closing then v_closing.float_change_reason else null end,
    case when v_has_closing then v_closing.closed_by else null end;
end;
$$;

revoke all on function public.v_day_cash_summary_for_date(date) from public, anon;
grant execute on function public.v_day_cash_summary_for_date(date) to authenticated;
