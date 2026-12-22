begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, auth, app;

select plan(6);

-- 1. Shared Walk-in Customer exists (created by 013_orders_pos_ui.sql)
select is(
  (select count(*) from public.customers where lower(btrim(name)) = 'walk-in customer' and active = true),
  1::bigint,
  'shared active Walk-in Customer row exists'
);

-- Setup accountant user & linked customer
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeee2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'w13.accountant@kairali.test', 'x', now(), now(), now());

insert into public.employees (name, job_title)
values ('W13 Accountant', 'Accountant');

insert into public.profiles (user_id, employee_id, role, active)
values ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeee2', (select id from public.employees where name = 'W13 Accountant'), 'accountant', true);

insert into public.customers (name, type)
values ('W13 Linked Customer', 'retailer');

insert into public.products (name, price, recyclable, shelf_life_days, active)
values ('W13 Chapathi', 8.00, true, 3, true);

set local role authenticated;
select set_config('request.jwt.claim.sub', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeee2', true);
select set_config('request.jwt.claims', '{"sub":"eeeeeeee-eeee-eeee-eeee-eeeeeeeeeee2","role":"authenticated"}', true);

-- 2. Accountant can create an order for linked customer (starts Pending with Pending delivery)
select lives_ok(
  $$select public.create_order(
    (select id from public.customers where name = 'W13 Linked Customer' limit 1),
    current_date,
    null,
    jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where name = 'W13 Chapathi'), 'qty', 10)),
    'Linked order',
    'f1300000-0000-0000-0000-000000000001'::uuid
  )$$,
  'accountant can create order'
);

select is(
  (select status from public.orders where client_request_id = 'f1300000-0000-0000-0000-000000000001'::uuid),
  'Pending',
  'linked order saved with status Pending'
);

-- 3. Accountant can edit the Pending unconfirmed order
select lives_ok(
  $$select public.edit_order(
    (select id from public.orders where client_request_id = 'f1300000-0000-0000-0000-000000000001'::uuid),
    current_date,
    null,
    jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where name = 'W13 Chapathi'), 'qty', 12)),
    'Updated qty'
  )$$,
  'accountant can edit order'
);

-- 4. Accountant can cancel the Pending unconfirmed order with a reason
select lives_ok(
  $$select public.cancel_order(
    (select id from public.orders where client_request_id = 'f1300000-0000-0000-0000-000000000001'::uuid),
    'Customer changed mind'
  )$$,
  'accountant can cancel order with reason'
);

select is(
  (select status from public.orders where client_request_id = 'f1300000-0000-0000-0000-000000000001'::uuid),
  'Cancelled',
  'order status is Cancelled after accountant cancel_order'
);

select * from finish();
rollback;
