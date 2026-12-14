BEGIN;
SET search_path = public, extensions;
SELECT plan(8);

SELECT ok(
  strpos(pg_get_functiondef('public.start_auction(uuid,text,text,timestamptz,timestamptz,bigint,bigint)'::regprocedure), 'lock_marketplace_user') > 0
    AND strpos(pg_get_functiondef('public.start_auction(uuid,text,text,timestamptz,timestamptz,bigint,bigint)'::regprocedure), 'lock_marketplace_user')
      < strpos(pg_get_functiondef('public.start_auction(uuid,text,text,timestamptz,timestamptz,bigint,bigint)'::regprocedure), 'FROM app.properties'),
  'start_auction locks profiles before properties'
);

SELECT ok(
  strpos(pg_get_functiondef('public.create_property(text,text,text,text,text,integer,integer,integer,integer,bigint,bigint,text[],text,double precision,double precision)'::regprocedure), 'lock_marketplace_user') > 0,
  'create_property (listing publish) acquires marketplace user lock'
);

SELECT ok(
  strpos(pg_get_functiondef('public.update_property(uuid,text,text,text,text,text,integer,integer,integer,integer,bigint,bigint,text[],text,double precision,double precision)'::regprocedure), 'lock_marketplace_user') > 0
    AND strpos(pg_get_functiondef('public.update_property(uuid,text,text,text,text,text,integer,integer,integer,integer,bigint,bigint,text[],text,double precision,double precision)'::regprocedure), 'lock_marketplace_user')
      < strpos(pg_get_functiondef('public.update_property(uuid,text,text,text,text,text,integer,integer,integer,integer,bigint,bigint,text[],text,double precision,double precision)'::regprocedure), 'FROM app.properties'),
  'update_property locks profiles before properties'
);

SELECT ok(
  strpos(pg_get_functiondef('public.prepare_property_promo(uuid,uuid,uuid,text)'::regprocedure), 'lock_marketplace_user') > 0
    AND strpos(pg_get_functiondef('public.prepare_property_promo(uuid,uuid,uuid,text)'::regprocedure), 'lock_marketplace_user')
      < strpos(pg_get_functiondef('public.prepare_property_promo(uuid,uuid,uuid,text)'::regprocedure), 'FROM app.properties'),
  'prepare_property_promo locks profiles before properties'
);

SELECT ok(
  NOT has_function_privilege('authenticated', 'app.lock_marketplace_user(uuid)', 'EXECUTE'),
  'migration 053 leaves lock_marketplace_user off authenticated'
);

SELECT ok(
  NOT has_function_privilege('anon', 'app.lock_marketplace_user(uuid)', 'EXECUTE'),
  'migration 053 leaves lock_marketplace_user off anon'
);

INSERT INTO auth.users(id, email, email_confirmed_at)
VALUES ('e0560000-0000-4000-8000-000000000001', 'seller-lock-owner@test.local', now());
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"e0560000-0000-4000-8000-000000000001","role":"authenticated"}',
  true
);
CREATE TEMP TABLE seller_lock_fixture AS
  SELECT public.create_property(
    'Seller lock flat', 'Fixture', 'Dorobanti', 'Private seller lock address', 'apartment',
    60, 2, 4, 2018, 9000000, 45000, '{}'
  ) j;
SELECT set_config(
  'test.seller_lock_prop_id',
  (SELECT j->>'id' FROM seller_lock_fixture),
  true
);
SELECT set_config(
  'test.seller_lock_sale_listing',
  (SELECT id::text FROM app.listings WHERE property_id = (SELECT (j->>'id')::uuid FROM seller_lock_fixture) AND transaction_type = 'sale'),
  true
);

SELECT lives_ok(
  format(
    $sql$SELECT public.start_auction(%L,'ascending','public',clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 hour',1000,100)$sql$,
    current_setting('test.seller_lock_sale_listing')::uuid
  ),
  'start_auction still works when lock is acquired via SECURITY DEFINER RPC path'
);

SET LOCAL ROLE service_role;
SELECT lives_ok(
  format(
    $sql$SELECT public.prepare_property_promo(%L,%L,gen_random_uuid(),'mock')$sql$,
    current_setting('test.seller_lock_prop_id')::uuid,
    'e0560000-0000-4000-8000-000000000001'::uuid
  ),
  'prepare_property_promo still works when lock is acquired via service_role path'
);

SELECT * FROM finish();
ROLLBACK;