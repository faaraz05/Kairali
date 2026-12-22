-- Orders POS UI Consolidation:
-- 1. Ensures a shared "Walk-in Customer" row exists in public.customers so walk-in
--    orders save in public.orders without making customer_id nullable.
-- 2. Grants Accountant role access to create/edit/cancel/template/repeat orders
--    (owner, accountant, sales) alongside the unified POS-style Order UI.

-- ---------------------------------------------------------------------------
-- 1. Shared "Walk-in Customer" master record (idempotent)
-- ---------------------------------------------------------------------------
insert into public.customers (
  name,
  type,
  contact,
  delivery_address,
  route_id,
  gst_no,
  payment_terms,
  credit_limit,
  opening_bal,
  active
)
select
  'Walk-in Customer',
  'retailer',
  null,
  null,
  null,
  null,
  'Immediate',
  0.00,
  0.00,
  true
where not exists (
  select 1
  from public.customers
  where lower(btrim(name)) = 'walk-in customer'
);

-- ---------------------------------------------------------------------------
-- 2. Order RPCs: allow owner, accountant, and sales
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
  v_cust_route_id bigint;
  v_route_id bigint;
  v_item record;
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

  select route_id into v_cust_route_id
  from public.customers
  where id = p_customer_id;

  if not found then
    raise exception 'customer not found';
  end if;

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
    'New',
    p_notes,
    p_client_request_id,
    auth.uid()
  )
  returning id into v_order_id;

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
    values (v_order_id, v_item.product_id, v_item.qty, v_unit_price);
  end loop;

  return v_order_id;
end;
$$;

revoke all on function public.create_order(bigint, date, bigint, jsonb, text, uuid) from public, anon;
grant execute on function public.create_order(bigint, date, bigint, jsonb, text, uuid) to authenticated;

create or replace function public.edit_order(
  p_order_id bigint,
  p_delivery_date date,
  p_route_id bigint,
  p_items jsonb,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_plan_warning boolean := false;
  v_item record;
  v_existing_item public.order_items%rowtype;
  v_unit_price numeric(12,2);
  v_old_items jsonb;
  v_new_items jsonb;
  v_incoming_product_ids bigint[];
begin
  if app.current_role() not in ('owner', 'accountant', 'sales') then
    raise exception 'forbidden: owner, accountant, or sales role required' using errcode = '42501';
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'order not found';
  end if;

  if v_order.status in ('Delivered', 'Cancelled') then
    raise exception 'cannot edit order with status %', v_order.status;
  end if;

  if v_order.status = 'Pending' then
    if exists (
      select 1
      from public.delivery_items di
      join public.order_items oi on oi.id = di.order_item_id
      where oi.order_id = p_order_id
        and di.confirmed_at is not null
    ) then
      raise exception 'cannot edit order after delivery confirmation has started';
    end if;
  end if;

  if p_delivery_date is null then
    raise exception 'delivery_date is required';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'items must be a non-empty array';
  end if;

  for v_item in
    select product_id, qty
    from jsonb_to_recordset(p_items) as x(product_id bigint, qty integer)
  loop
    if v_item.product_id is null or v_item.qty is null or v_item.qty <= 0 then
      raise exception 'each order item requires product_id and qty > 0';
    end if;
  end loop;

  select array_agg(product_id)
  into v_incoming_product_ids
  from jsonb_to_recordset(p_items) as x(product_id bigint, qty integer);

  if (select count(distinct pid) from unnest(v_incoming_product_ids) as pid) <> array_length(v_incoming_product_ids, 1) then
    raise exception 'duplicate product_id in items';
  end if;

  if to_regclass('public.production_plans') is not null then
    execute 'select exists (select 1 from public.production_plans where plan_date in ($1, $2))'
      into v_plan_warning
      using v_order.delivery_date, p_delivery_date;
  end if;

  select coalesce(
    jsonb_agg(jsonb_build_object('product_id', oi.product_id, 'qty', oi.qty, 'unit_price', oi.unit_price) order by oi.product_id),
    '[]'::jsonb
  )
  into v_old_items
  from public.order_items oi
  where oi.order_id = p_order_id;

  update public.orders
  set delivery_date = p_delivery_date,
      route_id = p_route_id,
      notes = p_notes
  where id = p_order_id;

  delete from public.delivery_items di
  using public.order_items oi
  where di.order_item_id = oi.id
    and oi.order_id = p_order_id
    and not (oi.product_id = any(v_incoming_product_ids))
    and di.confirmed_at is null;

  delete from public.order_items oi
  where oi.order_id = p_order_id
    and not (oi.product_id = any(v_incoming_product_ids));

  for v_item in
    select product_id, qty
    from jsonb_to_recordset(p_items) as x(product_id bigint, qty integer)
  loop
    select * into v_existing_item
    from public.order_items
    where order_id = p_order_id
      and product_id = v_item.product_id;

    if found then
      if v_existing_item.qty <> v_item.qty then
        update public.order_items
        set qty = v_item.qty
        where id = v_existing_item.id;
      end if;
    else
      v_unit_price := null;
      select cp.price into v_unit_price
      from public.customer_prices cp
      where cp.customer_id = v_order.customer_id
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
      values (p_order_id, v_item.product_id, v_item.qty, v_unit_price);
    end if;
  end loop;

  select coalesce(
    jsonb_agg(jsonb_build_object('product_id', oi.product_id, 'qty', oi.qty, 'unit_price', oi.unit_price) order by oi.product_id),
    '[]'::jsonb
  )
  into v_new_items
  from public.order_items oi
  where oi.order_id = p_order_id;

  if v_old_items is distinct from v_new_items then
    insert into public.activity_log (user_id, action, entity, entity_id, changes, at)
    values (
      auth.uid(),
      'UPDATE',
      'orders',
      p_order_id::text,
      jsonb_build_object(
        'items', jsonb_build_object('old', v_old_items, 'new', v_new_items),
        'plan_warning', v_plan_warning
      ),
      now()
    );
  end if;

  return jsonb_build_object(
    'order_id', p_order_id,
    'plan_warning', v_plan_warning
  );
end;
$$;

revoke all on function public.edit_order(bigint, date, bigint, jsonb, text) from public, anon;
grant execute on function public.edit_order(bigint, date, bigint, jsonb, text) to authenticated;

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

  delete from public.delivery_items di
  using public.order_items oi
  where di.order_item_id = oi.id
    and oi.order_id = p_order_id
    and di.confirmed_at is null;

  update public.orders
  set status = 'Cancelled',
      cancel_reason = v_reason
  where id = p_order_id;
end;
$$;

revoke all on function public.cancel_order(bigint, text) from public, anon;
grant execute on function public.cancel_order(bigint, text) to authenticated;

create or replace function public.save_order_template(
  p_name text,
  p_customer_id bigint,
  p_route_id bigint,
  p_items jsonb,
  p_notes text default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_cust_route_id bigint;
  v_template_id bigint;
  v_item record;
begin
  if app.current_role() not in ('owner', 'accountant', 'sales') then
    raise exception 'forbidden: owner, accountant, or sales role required' using errcode = '42501';
  end if;

  v_name := btrim(coalesce(p_name, ''));
  if v_name = '' then
    raise exception 'template name is required';
  end if;

  select route_id into v_cust_route_id
  from public.customers
  where id = p_customer_id;

  if not found then
    raise exception 'customer not found';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'items must be a non-empty array';
  end if;

  insert into public.order_templates (
    name,
    customer_id,
    route_id,
    notes,
    active,
    created_by
  )
  values (
    v_name,
    p_customer_id,
    coalesce(p_route_id, v_cust_route_id),
    p_notes,
    true,
    auth.uid()
  )
  returning id into v_template_id;

  for v_item in
    select product_id, qty
    from jsonb_to_recordset(p_items) as x(product_id bigint, qty integer)
  loop
    if v_item.product_id is null or v_item.qty is null or v_item.qty <= 0 then
      raise exception 'each template item requires product_id and qty > 0';
    end if;

    insert into public.order_template_items (template_id, product_id, qty)
    values (v_template_id, v_item.product_id, v_item.qty);
  end loop;

  return v_template_id;
end;
$$;

revoke all on function public.save_order_template(text, bigint, bigint, jsonb, text) from public, anon;
grant execute on function public.save_order_template(text, bigint, bigint, jsonb, text) to authenticated;

create or replace function public.repeat_order(
  p_source_type text,
  p_source_id bigint,
  p_new_delivery_date date,
  p_client_request_id uuid default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing_id bigint;
  v_customer_id bigint;
  v_route_id bigint;
  v_notes text;
  v_active boolean;
  v_items jsonb;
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

  if p_source_type = 'order' then
    select customer_id, route_id, notes
    into v_customer_id, v_route_id, v_notes
    from public.orders
    where id = p_source_id;

    if not found then
      raise exception 'source order not found';
    end if;

    select jsonb_agg(jsonb_build_object('product_id', oi.product_id, 'qty', oi.qty) order by oi.id)
    into v_items
    from public.order_items oi
    where oi.order_id = p_source_id;
  elsif p_source_type = 'template' then
    select customer_id, route_id, notes, active
    into v_customer_id, v_route_id, v_notes, v_active
    from public.order_templates
    where id = p_source_id;

    if not found then
      raise exception 'order template not found';
    end if;

    if not v_active then
      raise exception 'order template is inactive';
    end if;

    select jsonb_agg(jsonb_build_object('product_id', ti.product_id, 'qty', ti.qty) order by ti.id)
    into v_items
    from public.order_template_items ti
    where ti.template_id = p_source_id;
  else
    raise exception 'source_type must be order or template';
  end if;

  return public.create_order(
    v_customer_id,
    p_new_delivery_date,
    v_route_id,
    v_items,
    v_notes,
    p_client_request_id
  );
end;
$$;

revoke all on function public.repeat_order(text, bigint, date, uuid) from public, anon;
grant execute on function public.repeat_order(text, bigint, date, uuid) to authenticated;
