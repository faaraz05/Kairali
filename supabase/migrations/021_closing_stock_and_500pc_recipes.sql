-- 1. Add set_closing_stock() RPC for physical raw material closing stock reconciliation.
-- 2. Rename recipe_items.qty_per_100_pieces -> qty_per_500_pieces (scaling existing rows x5).
-- 3. Update v_product_cost and record_batch() to use qty_per_500_pieces / 500.0.

-- ---------------------------------------------------------------------------
-- 1. Raw Material Closing Stock RPC
-- ---------------------------------------------------------------------------
create or replace function public.set_closing_stock(
  p_material_id bigint,
  p_closing_qty numeric,
  p_reason text default null,
  p_client_request_id uuid default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing_id bigint;
  v_current_stock numeric(12,3);
  v_target_qty numeric(12,3);
  v_diff numeric(12,3);
  v_reason text;
  v_movement_id bigint;
begin
  if app.current_role() not in ('owner', 'accountant') then
    raise exception 'forbidden: owner or accountant role required' using errcode = '42501';
  end if;

  if p_closing_qty is null or p_closing_qty < 0 then
    raise exception 'closing stock qty must be >= 0';
  end if;

  if p_client_request_id is not null then
    select id into v_existing_id
    from public.raw_material_movements
    where client_request_id = p_client_request_id;

    if v_existing_id is not null then
      return v_existing_id;
    end if;
  end if;

  if not exists (select 1 from public.raw_materials where id = p_material_id) then
    raise exception 'raw material not found';
  end if;

  select coalesce(sum(qty), 0)::numeric(12,3)
  into v_current_stock
  from public.raw_material_movements
  where material_id = p_material_id;

  v_target_qty := round(p_closing_qty, 3);
  v_diff := round(v_target_qty - v_current_stock, 3);

  if v_diff = 0 then
    return 0;
  end if;

  v_reason := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'closing stock');

  insert into public.raw_material_movements (
    material_id,
    qty,
    type,
    source_table,
    reason,
    client_request_id,
    user_id
  )
  values (
    p_material_id,
    v_diff,
    'adjustment',
    'closing_stock',
    v_reason,
    p_client_request_id,
    auth.uid()
  )
  returning id into v_movement_id;

  return v_movement_id;
end;
$$;

revoke all on function public.set_closing_stock(bigint, numeric, text, uuid) from public, anon;
grant execute on function public.set_closing_stock(bigint, numeric, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Rename recipe_items.qty_per_100_pieces -> qty_per_500_pieces
-- ---------------------------------------------------------------------------
alter table public.recipe_items
  rename column qty_per_100_pieces to qty_per_500_pieces;

update public.recipe_items
set qty_per_500_pieces = round(qty_per_500_pieces * 5.0, 3);

-- ---------------------------------------------------------------------------
-- 3. Update v_product_cost to compute cost_per_piece from qty_per_500_pieces / 500
-- ---------------------------------------------------------------------------
create or replace view public.v_product_cost
with (security_invoker = true) as
select
  p.id as product_id,
  p.name as product_name,
  p.price as selling_price,
  round(
    coalesce(
      sum(
        ri.qty_per_500_pieces * coalesce(
          case
            when app.current_role() in ('owner', 'accountant')
              then public.latest_rate(ri.material_id)
            else 0
          end,
          0
        )
      ),
      0
    ) / 5.0,
    2
  )::numeric(12,2) as cost_per_100_pieces,
  round(
    coalesce(
      sum(
        ri.qty_per_500_pieces * coalesce(
          case
            when app.current_role() in ('owner', 'accountant')
              then public.latest_rate(ri.material_id)
            else 0
          end,
          0
        )
      ),
      0
    ) / 500.0,
    4
  )::numeric(12,4) as cost_per_piece,
  p.cost_per_piece::numeric(12,2) as ideal_cost_per_piece
from public.products p
left join public.recipes r on r.product_id = p.id and r.active = true
left join public.recipe_items ri on ri.recipe_id = r.id
where app.current_role() in ('owner', 'accountant')
group by p.id, p.name, p.price, p.cost_per_piece;

-- ---------------------------------------------------------------------------
-- 4. Update record_batch() to scale planned_qty per 500 pieces
-- ---------------------------------------------------------------------------
create or replace function public.record_batch(
  p_product_id bigint,
  p_production_date date,
  p_qty_produced integer,
  p_wastage_qty integer default 0,
  p_wastage_reason text default null,
  p_overrides jsonb default '[]'::jsonb,
  p_recycled_used numeric default 0,
  p_allow_negative boolean default false,
  p_negative_reason text default null,
  p_client_request_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing public.production_batches%rowtype;
  v_product public.products%rowtype;
  v_recipe_id bigint;
  v_expiry_date date;
  v_batch_no text;
  v_batch_id bigint;
  v_wastage_qty integer;
  v_wastage_reason text;
  v_recycled_used numeric(12,3);
  v_recycled_avail numeric(12,3);
  v_negative_reason text;
  v_overrides jsonb;
  v_mat record;
  v_current_stock numeric(12,3);
  v_remaining jsonb;
begin
  if app.current_role() not in ('owner', 'accountant') then
    raise exception 'forbidden: owner or accountant role required' using errcode = '42501';
  end if;

  if p_client_request_id is not null then
    select * into v_existing
    from public.production_batches
    where client_request_id = p_client_request_id;

    if found then
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'material_id', rm.id,
            'name', rm.name,
            'unit', rm.unit,
            'stock_qty', coalesce(s.stock_qty, 0)
          )
          order by rm.id
        ),
        '[]'::jsonb
      )
      into v_remaining
      from public.batch_materials bm
      join public.raw_materials rm on rm.id = bm.material_id
      left join public.v_raw_material_stock s on s.material_id = rm.id
      where bm.batch_id = v_existing.id;

      return jsonb_build_object(
        'batch_id', v_existing.id,
        'batch_no', v_existing.batch_no,
        'expiry_date', v_existing.expiry_date,
        'remaining_materials', v_remaining
      );
    end if;
  end if;

  if p_production_date is null then
    raise exception 'production_date is required';
  end if;

  if p_qty_produced is null or p_qty_produced <= 0 then
    raise exception 'qty_produced must be greater than zero';
  end if;

  v_wastage_qty := coalesce(p_wastage_qty, 0);
  if v_wastage_qty < 0 then
    raise exception 'wastage_qty must be >= 0';
  end if;
  v_wastage_reason := nullif(btrim(coalesce(p_wastage_reason, '')), '');

  v_recycled_used := round(coalesce(p_recycled_used, 0), 3);
  if v_recycled_used < 0 then
    raise exception 'recycled_used must be >= 0';
  end if;

  v_overrides := coalesce(p_overrides, '[]'::jsonb);
  if jsonb_typeof(v_overrides) <> 'array' then
    raise exception 'overrides must be a JSON array';
  end if;

  v_negative_reason := nullif(btrim(coalesce(p_negative_reason, '')), '');

  select * into v_product
  from public.products
  where id = p_product_id;

  if not found then
    raise exception 'product not found';
  end if;

  if v_recycled_used > 0 then
    if not v_product.recyclable then
      raise exception 'recycled stock can only be used for recyclable products';
    end if;

    select coalesce(sum(qty), 0)::numeric(12,3)
    into v_recycled_avail
    from public.recycled_stock_movements
    where product_id = p_product_id;

    if v_recycled_avail < v_recycled_used then
      raise exception 'insufficient recycled stock (available %, requested %)', v_recycled_avail, v_recycled_used;
    end if;
  end if;

  select id into v_recipe_id
  from public.recipes
  where product_id = p_product_id
    and active = true;

  if not found then
    raise exception 'active recipe not found for product %', p_product_id;
  end if;

  v_expiry_date := p_production_date + v_product.shelf_life_days;

  -- Validate overrides and raw material stock levels before writing
  for v_mat in
    with override_rows as (
      select
        x.material_id,
        round(coalesce(x.qty_used, x.qty), 3) as qty_used
      from jsonb_to_recordset(v_overrides) as x(material_id bigint, qty_used numeric, qty numeric)
    ),
    recipe_rows as (
      select
        ri.material_id,
        round((ri.qty_per_500_pieces * p_qty_produced) / 500.0, 3) as planned_qty
      from public.recipe_items ri
      where ri.recipe_id = v_recipe_id
    )
    select
      coalesce(rr.material_id, ov.material_id) as material_id,
      coalesce(rr.planned_qty, 0)::numeric(12,3) as planned_qty,
      coalesce(ov.qty_used, rr.planned_qty)::numeric(12,3) as qty_used,
      (ov.material_id is not null and ov.qty_used is distinct from coalesce(rr.planned_qty, 0)) as is_overridden
    from recipe_rows rr
    full outer join override_rows ov on ov.material_id = rr.material_id
  loop
    if v_mat.material_id is null or v_mat.qty_used is null or v_mat.qty_used < 0 then
      raise exception 'material override requires valid material_id and qty_used >= 0';
    end if;

    if v_mat.qty_used > 0 then
      select coalesce(sum(qty), 0)::numeric(12,3)
      into v_current_stock
      from public.raw_material_movements
      where material_id = v_mat.material_id;

      if (v_current_stock - v_mat.qty_used) < 0 then
        if not coalesce(p_allow_negative, false) or v_negative_reason is null then
          raise exception 'insufficient raw material stock for material % (available %, required %)',
            v_mat.material_id, v_current_stock, v_mat.qty_used;
        end if;
      end if;
    end if;
  end loop;

  v_batch_no := 'B-' || to_char(p_production_date, 'YYYYMMDD') || '-' || lpad(nextval('public.batch_no_seq')::text, 4, '0');

  insert into public.production_batches (
    batch_no,
    production_date,
    expiry_date,
    product_id,
    qty_produced,
    wastage_qty,
    wastage_reason,
    recycled_used,
    client_request_id,
    created_by
  )
  values (
    v_batch_no,
    p_production_date,
    v_expiry_date,
    p_product_id,
    p_qty_produced,
    v_wastage_qty,
    v_wastage_reason,
    v_recycled_used,
    p_client_request_id,
    auth.uid()
  )
  returning id into v_batch_id;

  -- Record batch_materials, deduct raw_material_movements, and log overrides
  for v_mat in
    with override_rows as (
      select
        x.material_id,
        round(coalesce(x.qty_used, x.qty), 3) as qty_used
      from jsonb_to_recordset(v_overrides) as x(material_id bigint, qty_used numeric, qty numeric)
    ),
    recipe_rows as (
      select
        ri.material_id,
        round((ri.qty_per_500_pieces * p_qty_produced) / 500.0, 3) as planned_qty
      from public.recipe_items ri
      where ri.recipe_id = v_recipe_id
    )
    select
      coalesce(rr.material_id, ov.material_id) as material_id,
      coalesce(rr.planned_qty, 0)::numeric(12,3) as planned_qty,
      coalesce(ov.qty_used, rr.planned_qty)::numeric(12,3) as qty_used,
      (ov.material_id is not null and ov.qty_used is distinct from coalesce(rr.planned_qty, 0)) as is_overridden
    from recipe_rows rr
    full outer join override_rows ov on ov.material_id = rr.material_id
  loop
    insert into public.batch_materials (batch_id, material_id, planned_qty, qty_used, is_overridden)
    values (v_batch_id, v_mat.material_id, v_mat.planned_qty, v_mat.qty_used, v_mat.is_overridden);

    if v_mat.qty_used > 0 then
      select coalesce(sum(qty), 0)::numeric(12,3)
      into v_current_stock
      from public.raw_material_movements
      where material_id = v_mat.material_id;

      insert into public.raw_material_movements (
        material_id,
        qty,
        type,
        source_table,
        source_id,
        batch_id,
        reason,
        user_id
      )
      values (
        v_mat.material_id,
        -v_mat.qty_used,
        'production_use',
        'production_batches',
        v_batch_id,
        v_batch_id,
        case when (v_current_stock - v_mat.qty_used) < 0 then v_negative_reason else null end,
        auth.uid()
      );
    end if;

    if v_mat.is_overridden then
      insert into public.activity_log (user_id, action, entity, entity_id, changes, at)
      values (
        auth.uid(),
        'OVERRIDE',
        'batch_materials',
        v_batch_id::text,
        jsonb_build_object(
          'batch_id', v_batch_id,
          'material_id', v_mat.material_id,
          'planned_qty', v_mat.planned_qty,
          'qty_used', v_mat.qty_used
        ),
        now()
      );
    end if;
  end loop;

  -- Add finished goods production output
  insert into public.finished_goods_movements (
    product_id,
    qty,
    type,
    source_table,
    source_id,
    batch_id,
    user_id
  )
  values (
    p_product_id,
    p_qty_produced,
    'production_output',
    'production_batches',
    v_batch_id,
    v_batch_id,
    auth.uid()
  );

  -- Record wastage if wastage_qty > 0
  if v_wastage_qty > 0 then
    insert into public.finished_goods_movements (
      product_id,
      qty,
      type,
      source_table,
      source_id,
      batch_id,
      reason,
      user_id
    )
    values (
      p_product_id,
      -v_wastage_qty,
      'wastage',
      'production_batches',
      v_batch_id,
      v_batch_id,
      v_wastage_reason,
      auth.uid()
    );
  end if;

  -- Deduct recycled stock if recycled_used > 0
  if v_recycled_used > 0 then
    insert into public.recycled_stock_movements (
      product_id,
      qty,
      source_table,
      source_id,
      user_id
    )
    values (
      p_product_id,
      -v_recycled_used,
      'production_batches',
      v_batch_id,
      auth.uid()
    );
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'material_id', rm.id,
        'name', rm.name,
        'unit', rm.unit,
        'stock_qty', coalesce(s.stock_qty, 0)
      )
      order by rm.id
    ),
    '[]'::jsonb
  )
  into v_remaining
  from public.batch_materials bm
  join public.raw_materials rm on rm.id = bm.material_id
  left join public.v_raw_material_stock s on s.material_id = rm.id
  where bm.batch_id = v_batch_id;

  return jsonb_build_object(
    'batch_id', v_batch_id,
    'batch_no', v_batch_no,
    'expiry_date', v_expiry_date,
    'remaining_materials', v_remaining
  );
end;
$$;

revoke all on function public.record_batch(bigint, date, integer, integer, text, jsonb, numeric, boolean, text, uuid) from public, anon;
grant execute on function public.record_batch(bigint, date, integer, integer, text, jsonb, numeric, boolean, text, uuid) to authenticated;
