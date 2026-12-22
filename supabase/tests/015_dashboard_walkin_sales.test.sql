-- pgTAP test: 015_dashboard_walkin_sales.sql
-- Verifies dashboard_summary separates linked Customer Orders from Walk-in Customer orders
-- without double-counting, and merges Walk-in orders into counter_sales alongside historical pos_sales.

begin;
select plan(4);

-- Arrange: auth owner, linked customer, product, and route
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('e5000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner015@kairali.local', crypt('TestPass123!', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now())
on conflict (id) do nothing;

insert into public.employees (name, job_title, active)
values ('Owner 015', 'Owner', true);

insert into public.profiles (user_id, employee_id, role, active)
values ('e5000000-0000-0000-0000-000000000001', currval('public.employees_id_seq'), 'owner', true);

insert into public.routes (name, active) values ('Route 015', true);
insert into public.customers (name, type, route_id, active)
values ('Hotel 015', 'hotel', currval('public.routes_id_seq'), true);
insert into public.products (name, price, shelf_life_days, recyclable, active)
values ('Chapathi 015', 10.00, 3, true, true);
insert into public.product_prices (product_id, price)
values (currval('public.products_id_seq'), 10.00);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"e5000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- Create a Walk-in Customer order (auto-delivered): 3 * 10 = 30.00
select public.create_order(
  (select id from public.customers where lower(btrim(name)) = 'walk-in customer' limit 1),
  (now() at time zone 'Asia/Kolkata')::date,
  null,
  jsonb_build_array(jsonb_build_object('product_id', currval('public.products_id_seq'), 'qty', 3)),
  'Walk-in test 015',
  'e5100000-0000-0000-0000-000000000001'::uuid
);

-- Create a linked Customer order: 5 * 10 = 50.00 and confirm its auto-created delivery
select public.create_order(
  currval('public.customers_id_seq'),
  (now() at time zone 'Asia/Kolkata')::date,
  currval('public.routes_id_seq'),
  jsonb_build_array(jsonb_build_object('product_id', currval('public.products_id_seq'), 'qty', 5)),
  'Linked test 015',
  'e5100000-0000-0000-0000-000000000002'::uuid
);

select public.confirm_delivery(
  (
    select d.id
    from public.deliveries d
    join public.delivery_items di on di.delivery_id = d.id
    join public.order_items oi on oi.id = di.order_item_id
    join public.orders o on o.id = oi.order_id
    where o.client_request_id = 'e5100000-0000-0000-0000-000000000002'::uuid
    limit 1
  ),
  (
    select jsonb_build_array(
      jsonb_build_object(
        'delivery_item_id', di.id,
        'delivered', 5,
        'returned', 0,
        'over_delivered', false
      )
    )
    from public.delivery_items di
    join public.order_items oi on oi.id = di.order_item_id
    join public.orders o on o.id = oi.order_id
    where o.client_request_id = 'e5100000-0000-0000-0000-000000000002'::uuid
    limit 1
  ),
  'e5100000-0000-0000-0000-000000000003'::uuid
);

-- Assert dashboard_summary split for today
select is(
  (public.dashboard_summary((now() at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date) ->> 'customer_sales')::numeric(12,2),
  50.00::numeric(12,2),
  'customer_sales includes only linked delivered orders (50.00)'
);

select is(
  (public.dashboard_summary((now() at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date) ->> 'counter_sales')::numeric(12,2),
  30.00::numeric(12,2),
  'counter_sales includes delivered Walk-in Customer orders (30.00)'
);

select is(
  (public.dashboard_summary((now() at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date) ->> 'total_sales')::numeric(12,2),
  80.00::numeric(12,2),
  'total_sales equals customer_sales + counter_sales (80.00) with no double counting'
);

select is(
  (
    select (elem ->> 'counter_sales')::numeric(12,2)
    from jsonb_array_elements(
      public.dashboard_summary((now() at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date) -> 'sales_trend'
    ) elem
    limit 1
  ),
  30.00::numeric(12,2),
  'sales_trend counter_sales includes Walk-in Customer orders for that day'
);

select * from finish();
rollback;
