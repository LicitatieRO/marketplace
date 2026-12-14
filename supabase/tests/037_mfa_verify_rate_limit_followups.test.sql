BEGIN;
SET search_path = public, extensions;
SELECT plan(2);

SELECT is(
  public.mfa_verify_rate_limit(
    'eeeeeeee-0000-4000-8000-000000000010'::uuid,
    'ffffffff-0000-4000-8000-000000000011'::uuid,
    'not-a-valid-ip',
    'attempt'
  )->>'allowed',
  'true',
  'unparseable client IP skips IP bucket without error'
);

SELECT public.mfa_verify_rate_limit(
  'aaaaaaaa-0000-4000-8000-000000000099'::uuid,
  'bbbbbbbb-0000-4000-8000-000000000098'::uuid,
  '198.51.100.42',
  'reset'
);

DO $$
DECLARE
  i integer;
  j integer;
BEGIN
  FOR i IN 1..4 LOOP
    FOR j IN 1..5 LOOP
      PERFORM public.mfa_verify_rate_limit(
        'aaaaaaaa-0000-4000-8000-000000000099'::uuid,
        'bbbbbbbb-0000-4000-8000-000000000098'::uuid,
        '198.51.100.42',
        'attempt'
      );
    END LOOP;
    IF i < 4 THEN
      UPDATE app.mfa_verify_factor_limits
      SET window_started_at = clock_timestamp() - interval '11 minutes'
      WHERE user_id = 'aaaaaaaa-0000-4000-8000-000000000099'::uuid
        AND factor_id = 'bbbbbbbb-0000-4000-8000-000000000098'::uuid;
    END IF;
  END LOOP;
END
$$;

SELECT ok(
  (
    SELECT count(*)::integer
    FROM app.audit_events
    WHERE actor_id = 'aaaaaaaa-0000-4000-8000-000000000099'::uuid
      AND event = 'mfa.verify_ip_locked'
      AND payload ? 'client_ip_hash'
      AND length(payload->>'client_ip_hash') = 64
  ) = 1,
  'twenty failures for one user+factor+IP write one ip_locked audit with sha256 client_ip_hash'
);

SELECT * FROM finish();
ROLLBACK;