BEGIN;
SET search_path = public, extensions;
SELECT plan(10);

SELECT has_function('app', 'lock_marketplace_users', ARRAY['uuid', 'uuid'], 'lock_marketplace_users helper exists');

SELECT ok(
  strpos(pg_get_functiondef('public.advance_reservation(uuid,text,uuid)'::regprocedure), 'lock_marketplace_users') > 0
    AND strpos(pg_get_functiondef('public.advance_reservation(uuid,text,uuid)'::regprocedure), 'lock_marketplace_users')
      < strpos(pg_get_functiondef('public.advance_reservation(uuid,text,uuid)'::regprocedure), 'FROM app.properties'),
  'advance_reservation locks parties before properties'
);

SELECT ok(
  strpos(pg_get_functiondef('public.invite_bidder(uuid,text)'::regprocedure), 'lock_marketplace_user') > 0,
  'invite_bidder acquires marketplace user lock'
);

SELECT ok(
  strpos(pg_get_functiondef('public.send_message(uuid,text,uuid)'::regprocedure), 'lock_marketplace_users') > 0,
  'send_message acquires marketplace user locks'
);

SELECT ok(
  strpos(pg_get_functiondef('public.request_viewing(uuid,timestamptz,text)'::regprocedure), 'lock_marketplace_users') > 0,
  'request_viewing acquires marketplace user locks'
);

SELECT ok(
  strpos(pg_get_functiondef('public.complete_mock_property_promo(uuid,uuid,uuid)'::regprocedure), 'lock_marketplace_user') > 0
    AND strpos(pg_get_functiondef('public.complete_mock_property_promo(uuid,uuid,uuid)'::regprocedure), 'lock_marketplace_user')
      < strpos(pg_get_functiondef('public.complete_mock_property_promo(uuid,uuid,uuid)'::regprocedure), 'FROM app.properties'),
  'complete_mock_property_promo locks profiles before properties'
);

SELECT ok(
  strpos(pg_get_functiondef('public.attach_promo_checkout_session(uuid,uuid,text)'::regprocedure), 'lock_marketplace_user') > 0
    AND strpos(pg_get_functiondef('public.attach_promo_checkout_session(uuid,uuid,text)'::regprocedure), 'lock_marketplace_user')
      < strpos(pg_get_functiondef('public.attach_promo_checkout_session(uuid,uuid,text)'::regprocedure), 'FROM app.properties'),
  'attach_promo_checkout_session locks profiles before properties'
);

SELECT ok(
  strpos(pg_get_functiondef('public.complete_promo_stripe_checkout(text,text,boolean,text,text,uuid,uuid)'::regprocedure), 'lock_marketplace_user') > 0
    AND strpos(pg_get_functiondef('public.complete_promo_stripe_checkout(text,text,boolean,text,text,uuid,uuid)'::regprocedure), 'lock_marketplace_user')
      < strpos(pg_get_functiondef('public.complete_promo_stripe_checkout(text,text,boolean,text,text,uuid,uuid)'::regprocedure), 'FROM app.properties'),
  'complete_promo_stripe_checkout locks profiles before properties'
);

SELECT ok(
  strpos(pg_get_functiondef('public.start_auction(uuid,text,text,timestamptz,timestamptz,bigint,bigint)'::regprocedure), 'lock_marketplace_user') > 0
    AND strpos(pg_get_functiondef('public.start_auction(uuid,text,text,timestamptz,timestamptz,bigint,bigint)'::regprocedure), 'lock_marketplace_user')
      < strpos(pg_get_functiondef('public.start_auction(uuid,text,text,timestamptz,timestamptz,bigint,bigint)'::regprocedure), 'FROM app.listings'),
  'start_auction locks profiles before listings (migration 055)'
);

SELECT ok(
  NOT has_function_privilege('authenticated', 'app.lock_marketplace_users(uuid,uuid)', 'EXECUTE'),
  'lock_marketplace_users is not granted to authenticated'
);

SELECT * FROM finish();
ROLLBACK;