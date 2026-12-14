BEGIN;
SET search_path = public, extensions;
SELECT plan(3);

SELECT public.mfa_verify_rate_limit(
  '55555555-0000-4000-8000-000000000105'::uuid,
  '66666666-0000-4000-8000-000000000106'::uuid,
  '203.0.113.88',
  'reset'
);

SELECT public.mfa_verify_rate_limit(
  '55555555-0000-4000-8000-000000000105'::uuid,
  '66666666-0000-4000-8000-000000000106'::uuid,
  '203.0.113.88',
  'attempt'
);

SELECT is(
  (
    SELECT failure_count::integer
    FROM app.mfa_verify_ip_limits
    WHERE user_id = '55555555-0000-4000-8000-000000000105'::uuid
      AND factor_id = '66666666-0000-4000-8000-000000000106'::uuid
      AND client_ip = '203.0.113.88'::inet
  ),
  1,
  'failed verify attempt increments IP counter for user and factor'
);

SELECT public.mfa_verify_rate_limit(
  '55555555-0000-4000-8000-000000000105'::uuid,
  '66666666-0000-4000-8000-000000000106'::uuid,
  '203.0.113.88',
  'reset'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM app.mfa_verify_ip_limits
    WHERE user_id = '55555555-0000-4000-8000-000000000105'::uuid
      AND factor_id = '66666666-0000-4000-8000-000000000106'::uuid
      AND client_ip = '203.0.113.88'::inet
  ),
  0,
  'reset with client IP clears IP limit row for that user, factor, and IP'
);

SELECT public.mfa_verify_rate_limit(
  '77777777-0000-4000-8000-000000000107'::uuid,
  '88888888-0000-4000-8000-000000000108'::uuid,
  '203.0.113.88',
  'attempt'
);

SELECT public.mfa_verify_rate_limit(
  '55555555-0000-4000-8000-000000000105'::uuid,
  '66666666-0000-4000-8000-000000000106'::uuid,
  '203.0.113.88',
  'reset'
);

SELECT is(
  (
    SELECT failure_count::integer
    FROM app.mfa_verify_ip_limits
    WHERE user_id = '77777777-0000-4000-8000-000000000107'::uuid
      AND factor_id = '88888888-0000-4000-8000-000000000108'::uuid
      AND client_ip = '203.0.113.88'::inet
  ),
  1,
  'reset for one user does not clear another user IP limit on the same address'
);

SELECT * FROM finish();
ROLLBACK;