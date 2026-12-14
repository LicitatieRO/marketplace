BEGIN;
SET search_path = public, extensions;
SELECT plan(3);

SELECT has_function(
  'app',
  'lock_marketplace_user',
  ARRAY['uuid'],
  'lock_marketplace_user helper exists'
);

SELECT ok(
  has_function_privilege('authenticated', 'app.lock_marketplace_user(uuid)', 'EXECUTE'),
  'authenticated may acquire marketplace user locks via RPCs'
);

SELECT ok(
  has_function_privilege('service_role', 'app.lock_marketplace_user(uuid)', 'EXECUTE'),
  'service_role may acquire marketplace user locks for account delete prepare'
);

SELECT * FROM finish();
ROLLBACK;