BEGIN;
SET search_path = public, extensions;
SELECT plan(2);

SET LOCAL ROLE service_role;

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

INSERT INTO app.mfa_verify_ip_limits(user_id, factor_id, client_ip, failure_count, window_started_at)
VALUES (
  'aaaaaaaa-0000-4000-8000-000000000099'::uuid,
  'bbbbbbbb-0000-4000-8000-000000000098'::uuid,
  '198.51.100.42'::inet,
  19,
  clock_timestamp()
);

SELECT is(
  public.mfa_verify_rate_limit(
    'aaaaaaaa-0000-4000-8000-000000000099'::uuid,
    'bbbbbbbb-0000-4000-8000-000000000098'::uuid,
    '198.51.100.42',
    'attempt'
  )->>'allowed',
  'true',
  'twentieth failure for one user+factor+IP still reserves when factor limit not exhausted'
);

SELECT ok(
  (
    SELECT count(*)::integer
    FROM app.audit_events
    WHERE actor_id = 'aaaaaaaa-0000-4000-8000-000000000099'::uuid
      AND event = 'mfa.verify_ip_locked'
      AND payload ? 'client_ip_hash'
      AND length(payload->>'client_ip_hash') = 64
  ) = 1,
  'ip_locked audit uses sha256 client_ip_hash for user+factor+IP bucket'
);

SELECT * FROM finish();
ROLLBACK;