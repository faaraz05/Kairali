-- pgTAP test: 016_delivery_driver_on_confirm.sql
-- Verifies:
--   1. create_delivery succeeds with p_driver_id = NULL (leaves driver_id NULL).
--   2. A sales user can see and confirm an unassigned delivery created by Owner,
--      and becomes deliveries.driver_id.
--   3. An owner confirming an unassigned delivery becomes deliveries.driver_id.
--   4. A sales user cannot confirm a delivery already assigned to another driver.

begin;
select plan(6);

-- Setup users
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('e6000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner016@kairali.local', crypt('TestPass123!', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
  ('e6000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sales016a@kairali.local', crypt('TestPass123!', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
  ('e6000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sales016b@kairali.local', crypt('TestPass123!', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now())
on conflict (id) do nothing;

insert into public.employees (name, job_title, active) values ('Owner 016', 'Owner', true);
insert into public.profiles (user_id, employee_id, role, active) values ('e6000000-0000-0000-0000-000000000001', currval('public.employees_id_seq'), 'owner', true);

insert into public.employees (name, job_title, active) values ('Sales 016 A', 'Sales', true);
insert into public.profiles (user_id, employee_id, role, active) values ('e6000000-0000-0000-0000-000000000002', currval('public.employees_id_seq'), 'sales', true);

insert into public.employees (name, job_title, active) values ('Sales 016 B', 'Sales', true);
insert into public.profiles (user_id, employee_id, role, active) values ('e6000000-0000-0000-0000-000000000003', currval('public.employees_id_seq'), 'sales', true);

insert into public.routes (name, active) values ('Route 016', true);
insert into public.customers (name, type, route_id, active) values ('Hotel 016', 'hotel', currval('public.routes_id_seq'), true);
insert into public.products (name, price, shelf_life_days, recyclable, active) values ('Appam 016', 10.00, 2, false, true);

-- Act as Owner: create 3 orders and create unassigned deliveries for first 2, assigned for 3rd
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"e6000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

select public.create_order(
  currval('public.customers_id_seq'), current_date, currval('public.routes_id_seq'),
  jsonb_build_array(jsonb_build_object('product_id', currval('public.products_id_seq'), 'qty', 5)),
  'Order 1', 'e6100000-0000-0000-0000-000000000001'::uuid
);
select public.create_order(
  currval('public.customers_id_seq'), current_date, currval('public.routes_id_seq'),
  jsonb_build_array(jsonb_build_object('product_id', currval('public.products_id_seq'), 'qty', 4)),
  'Order 2', 'e6100000-0000-0000-0000-000000000002'::uuid
);
select public.create_order(
  currval('public.customers_id_seq'), current_date, currval('public.routes_id_seq'),
  jsonb_build_array(jsonb_build_object('product_id', currval('public.products_id_seq'), 'qty', 3)),
  'Order 3', 'e6100000-0000-0000-0000-000000000003'::uuid
);

-- Create delivery with NULL driver_id
select public.create_delivery(
  currval('public.routes_id_seq'),
  null,
  current_date,
  array[(select oi.id from public.order_items oi join public.orders o on o.id = oi.order_id where o.client_request_id = 'e6100000-0000-0000-0000-000000000001'::uuid)],
  'e6200000-0000-0000-0000-000000000001'::uuid
);

select is(
  (select driver_id from public.deliveries where client_request_id = 'e6200000-0000-0000-0000-000000000001'::uuid),
  null::uuid,
  'create_delivery allows p_driver_id = NULL'
);

-- Create second unassigned delivery (owner will confirm)
select public.create_delivery(
  currval('public.routes_id_seq'),
  null,
  current_date,
  array[(select oi.id from public.order_items oi join public.orders o on o.id = oi.order_id where o.client_request_id = 'e6100000-0000-0000-0000-000000000002'::uuid)],
  'e6200000-0000-0000-0000-000000000002'::uuid
);

-- Create third delivery already assigned to Sales B
select set_config(
  'test.delivery3_id',
  public.create_delivery(
    currval('public.routes_id_seq'),
    'e6000000-0000-0000-0000-000000000003'::uuid,
    current_date,
    array[(select oi.id from public.order_items oi join public.orders o on o.id = oi.order_id where o.client_request_id = 'e6100000-0000-0000-0000-000000000003'::uuid)],
    'e6200000-0000-0000-0000-000000000003'::uuid
  )::text,
  true
);

-- Owner confirms second unassigned delivery -> driver_id becomes Owner
select public.confirm_delivery(
  (select id from public.deliveries where client_request_id = 'e6200000-0000-0000-0000-000000000002'::uuid),
  (
    select jsonb_build_array(jsonb_build_object('delivery_item_id', di.id, 'delivered', 4, 'returned', 0, 'over_delivered', false))
    from public.delivery_items di
    join public.deliveries d on d.id = di.delivery_id
    where d.client_request_id = 'e6200000-0000-0000-0000-000000000002'::uuid
  ),
  'e6300000-0000-0000-0000-000000000002'::uuid
);

select is(
  (select driver_id from public.deliveries where client_request_id = 'e6200000-0000-0000-0000-000000000002'::uuid),
  'e6000000-0000-0000-0000-000000000001'::uuid,
  'owner confirming unassigned delivery becomes driver_id'
);

-- Switch to Sales A: should SEE unassigned delivery created by Owner, confirm it, and become driver_id
select set_config('request.jwt.claims', '{"sub":"e6000000-0000-0000-0000-000000000002","role":"authenticated"}', true);

select is(
  (select count(*)::int from public.deliveries where client_request_id = 'e6200000-0000-0000-0000-000000000001'::uuid),
  1,
  'sales can see unassigned delivery created by owner'
);

select public.confirm_delivery(
  (select id from public.deliveries where client_request_id = 'e6200000-0000-0000-0000-000000000001'::uuid),
  (
    select jsonb_build_array(jsonb_build_object('delivery_item_id', di.id, 'delivered', 5, 'returned', 0, 'over_delivered', false))
    from public.delivery_items di
    join public.deliveries d on d.id = di.delivery_id
    where d.client_request_id = 'e6200000-0000-0000-0000-000000000001'::uuid
  ),
  'e6300000-0000-0000-0000-000000000001'::uuid
);

select is(
  (select driver_id from public.deliveries where client_request_id = 'e6200000-0000-0000-0000-000000000001'::uuid),
  'e6000000-0000-0000-0000-000000000002'::uuid,
  'sales confirming unassigned delivery becomes driver_id'
);

select is(
  (select status from public.deliveries where client_request_id = 'e6200000-0000-0000-0000-000000000001'::uuid),
  'Completed',
  'delivery status updated to Completed'
);

-- Sales A cannot confirm Delivery 3 (already assigned to Sales B)
select throws_ok(
  $$
    select public.confirm_delivery(
      current_setting('test.delivery3_id')::bigint,
      '[{"order_item_id": 1, "delivered": 3, "returned": 0, "over_delivered": false}]'::jsonb,
      'e6300000-0000-0000-0000-000000000003'::uuid
    )
  $$,
  '42501',
  null,
  'sales cannot confirm delivery already assigned to another driver'
);

select * from finish();
rollback;
