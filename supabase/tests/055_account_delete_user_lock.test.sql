BEGIN;
SET search_path = public, extensions;
SELECT plan(7);

SELECT has_function(
  'app',
  'lock_marketplace_user',
  ARRAY['uuid'],
  'lock_marketplace_user helper exists'
);

SELECT ok(
  NOT has_function_privilege('authenticated', 'app.lock_marketplace_user(uuid)', 'EXECUTE'),
  'authenticated cannot call lock_marketplace_user directly'
);

SELECT ok(
  NOT has_function_privilege('anon', 'app.lock_marketplace_user(uuid)', 'EXECUTE'),
  'anon cannot call lock_marketplace_user directly'
);

SELECT ok(
  has_function_privilege('service_role', 'app.lock_marketplace_user(uuid)', 'EXECUTE'),
  'service_role may acquire marketplace user locks for account delete prepare'
);

INSERT INTO auth.users(id, email, email_confirmed_at)
VALUES (
  'a5550000-0000-4000-8000-000000000099',
  'lock-priv-test@example.test',
  now()
);

SET ROLE anon;
SELECT throws_ok(
  $$SELECT app.lock_marketplace_user('a5550000-0000-4000-8000-000000000099'::uuid)$$,
  '42501',
  NULL,
  'anon direct lock_marketplace_user call denied'
);

SELECT set_config(
  'request.jwt.claims',
  '{"sub":"a5550000-0000-4000-8000-000000000099","role":"authenticated"}',
  true
);
SET LOCAL ROLE authenticated;
SELECT throws_ok(
  $$SELECT app.lock_marketplace_user('a5550000-0000-4000-8000-000000000099'::uuid)$$,
  '42501',
  NULL,
  'authenticated direct lock_marketplace_user call denied'
);

SELECT * FROM finish();
ROLLBACK;