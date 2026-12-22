begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, auth, app;

select plan(10);

-- Setup owner user, route, customer, product
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeee14', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'w14.owner@kairali.test', 'x', now(), now(), now());

insert into public.employees (name, job_title)
values ('W14 Owner', 'Owner');

insert into public.profiles (user_id, employee_id, role, active)
values ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeee14', (select id from public.employees where name = 'W14 Owner'), 'owner', true);

insert into public.routes (name) values ('W14 Route');
insert into public.customers (name, type, route_id)
values ('W14 Linked Cust', 'hotel', (select id from public.routes where name = 'W14 Route'));
insert into public.products (name, price, recyclable, shelf_life_days, active)
values ('W14 Appam', 10.00, false, 2, true);

set local role authenticated;
select set_config('request.jwt.claim.sub', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeee14', true);
select set_config('request.jwt.claims', '{"sub":"eeeeeeee-eeee-eeee-eeee-eeeeeeeeee14","role":"authenticated"}', true);

-- 1. Linked customer order -> status Pending, auto-creates Pending delivery mapped to route with NULL driver_id
select public.create_order(
  (select id from public.customers where name = 'W14 Linked Cust'),
  current_date,
  null,
  jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where name = 'W14 Appam'), 'qty', 10)),
  'Linked test',
  'f1400000-0000-0000-0000-000000000001'::uuid
);

select is(
  (select status from public.orders where client_request_id = 'f1400000-0000-0000-0000-000000000001'::uuid),
  'Pending',
  'linked customer order starts as Pending'
);
select is(
  (select d.status from public.deliveries d
   join public.delivery_items di on di.delivery_id = d.id
   join public.order_items oi on oi.id = di.order_item_id
   join public.orders o on o.id = oi.order_id
   where o.client_request_id = 'f1400000-0000-0000-0000-000000000001'::uuid
   limit 1),
  'Pending',
  'linked customer order auto-creates Pending delivery'
);
select is(
  (select d.driver_id from public.deliveries d
   join public.delivery_items di on di.delivery_id = d.id
   join public.order_items oi on oi.id = di.order_item_id
   join public.orders o on o.id = oi.order_id
   where o.client_request_id = 'f1400000-0000-0000-0000-000000000001'::uuid
   limit 1),
  null::uuid,
  'auto-created linked delivery has NULL driver_id until assigned to route'
);
select is(
  (select d.route_id from public.deliveries d
   join public.delivery_items di on di.delivery_id = d.id
   join public.order_items oi on oi.id = di.order_item_id
   join public.orders o on o.id = oi.order_id
   where o.client_request_id = 'f1400000-0000-0000-0000-000000000001'::uuid
   limit 1),
  (select id from public.routes where name = 'W14 Route'),
  'auto-created linked delivery maps to customer route_id'
);

-- 2. Assign route driver assigns the Pending delivery
select is(
  public.assign_route_driver(
    (select id from public.routes where name = 'W14 Route'),
    current_date,
    'eeeeeeee-eeee-eeee-eeee-eeeeeeeeee14'::uuid
  ),
  1,
  'assign_route_driver assigns 1 pending delivery on the route'
);
select is(
  (select d.driver_id from public.deliveries d
   join public.delivery_items di on di.delivery_id = d.id
   join public.order_items oi on oi.id = di.order_item_id
   join public.orders o on o.id = oi.order_id
   where o.client_request_id = 'f1400000-0000-0000-0000-000000000001'::uuid
   limit 1),
  'eeeeeeee-eeee-eeee-eeee-eeeeeeeeee14'::uuid,
  'delivery now has assigned driver_id'
);

-- 3. Walk-in customer order -> status Delivered, Completed delivery, FG stock reduced
select public.create_order(
  (select id from public.customers where lower(btrim(name)) = 'walk-in customer' limit 1),
  current_date,
  null,
  jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where name = 'W14 Appam'), 'qty', 5)),
  'Walk-in test',
  'f1400000-0000-0000-0000-000000000002'::uuid
);

select is(
  (select status from public.orders where client_request_id = 'f1400000-0000-0000-0000-000000000002'::uuid),
  'Delivered',
  'walk-in order starts directly as Delivered'
);
select is(
  (select d.status from public.deliveries d
   join public.delivery_items di on di.delivery_id = d.id
   join public.order_items oi on oi.id = di.order_item_id
   join public.orders o on o.id = oi.order_id
   where o.client_request_id = 'f1400000-0000-0000-0000-000000000002'::uuid
   limit 1),
  'Completed',
  'walk-in order auto-creates Completed delivery'
);

-- 4. Walk-in cash payment appears in cash_pos_sales and NOT in handed_over_cash_collections
select public.record_payment(
  (select id from public.customers where lower(btrim(name)) = 'walk-in customer' limit 1),
  50.00,
  'cash',
  current_date,
  'Walk-in cash',
  jsonb_build_array(
    jsonb_build_object(
      'order_id',
      (select id from public.orders where client_request_id = 'f1400000-0000-0000-0000-000000000002'::uuid),
      'pos_sale_id',
      null,
      'amount',
      50.00
    )
  ),
  'f1400000-0000-0000-0000-000000000003'::uuid
);

select is(
  (select cash_pos_sales from public.v_day_cash_summary_for_date(current_date)),
  50.00::numeric(12,2),
  'walk-in cash payment displays inside cash_pos_sales'
);
select is(
  (select handed_over_cash_collections from public.v_day_cash_summary_for_date(current_date)),
  0.00::numeric(12,2),
  'walk-in cash payment is excluded from handed_over_cash_collections to prevent double-counting'
);

select * from finish();
rollback;
