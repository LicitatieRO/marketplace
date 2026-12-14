BEGIN;
SET search_path = public, extensions;
SELECT plan(4);

SET LOCAL ROLE service_role;

SELECT public.mfa_verify_rate_limit(
  '11111111-0000-4000-8000-000000000101'::uuid,
  '22222222-0000-4000-8000-000000000102'::uuid,
  '2001:db8:85a3::',
  'reset'
);

SELECT public.mfa_verify_rate_limit(
  '11111111-0000-4000-8000-000000000101'::uuid,
  '22222222-0000-4000-8000-000000000102'::uuid,
  '2001:db8:85a3::',
  'attempt'
);

SELECT is(
  (
    SELECT failure_count::integer
    FROM app.mfa_verify_ip_limits
    WHERE user_id = '11111111-0000-4000-8000-000000000101'::uuid
      AND factor_id = '22222222-0000-4000-8000-000000000102'::uuid
      AND client_ip = '2001:db8:85a3::'::inet
  ),
  1,
  'pre-bucketed IPv6 /64 increments one IP row per user and factor'
);

DO $$
DECLARE
  i integer;
BEGIN
  FOR i IN 1..19 LOOP
    PERFORM public.mfa_verify_rate_limit(
      gen_random_uuid(),
      gen_random_uuid(),
      '198.51.100.77',
      'attempt'
    );
  END LOOP;
END
$$;

SELECT is(
  (
    SELECT count(*)::integer
    FROM app.audit_events
    WHERE event = 'mfa.verify_ip_locked'
      AND payload ? 'client_ip_hash'
  ),
  0,
  'shared NAT: many users on one IPv4 do not trip a global IP lockout'
);

SELECT is(
  public.mfa_verify_rate_limit(
    '33333333-0000-4000-8000-000000000103'::uuid,
    '44444444-0000-4000-8000-000000000104'::uuid,
    '198.51.100.77',
    'attempt'
  )->>'allowed',
  'true',
  'another user on the same NAT IPv4 still reserves a factor attempt'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM app.mfa_verify_ip_limits
    WHERE client_ip = '2001:db8:85a3:1::'::inet
  ),
  0,
  'distinct IPv6 /64 bucket is a separate IP row until used'
);

SELECT * FROM finish();
ROLLBACK;