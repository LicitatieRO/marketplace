BEGIN;
SET search_path = public, extensions;
SELECT plan(23);

SELECT ok(
  has_schema_privilege('service_role', 'app', 'USAGE'),
  'service_role has USAGE on schema app'
);

SELECT ok(
  has_function_privilege('service_role', 'public.account_delete_prepare(uuid)', 'EXECUTE'),
  'service_role may call account delete prepare RPC'
);
SELECT ok(
  NOT has_function_privilege('authenticated', 'public.account_delete_prepare(uuid)', 'EXECUTE'),
  'authenticated cannot call account delete prepare RPC'
);
SELECT ok(
  NOT has_function_privilege('anon', 'public.account_delete_prepare(uuid)', 'EXECUTE'),
  'anon cannot call account delete prepare RPC'
);

SELECT is(
  app.deleted_account_profile_id(),
  '00000000-0000-4000-8000-00000000dead'::uuid,
  'deleted account tombstone id is stable'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM app.profiles AS p
    WHERE p.id = app.deleted_account_profile_id()
      AND NOT p.is_staff
  ),
  'tombstone profile exists and is not staff'
);

INSERT INTO auth.users (id, email, email_confirmed_at)
VALUES
  ('a1720001-0000-4000-8000-000000000001', 'adelete-prepare-clean@example.test', now()),
  ('a1720001-0000-4000-8000-000000000002', 'adelete-prepare-history@example.test', now()),
  ('a1720001-0000-4000-8000-000000000003', 'adelete-prepare-owner@example.test', now()),
  ('a1720001-0000-4000-8000-000000000005', 'adelete-prepare-atomic@example.test', now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.profiles (id, display_name, is_staff)
VALUES
  ('a1720001-0000-4000-8000-000000000001', 'Prepare clean', false),
  ('a1720001-0000-4000-8000-000000000002', 'Prepare history', false),
  ('a1720001-0000-4000-8000-000000000003', 'Prepare owner', false),
  ('a1720001-0000-4000-8000-000000000005', 'Prepare atomic', false)
ON CONFLICT (id) DO NOTHING;

SELECT set_config('test.prepare_clean', 'a1720001-0000-4000-8000-000000000001', true);
SELECT set_config('test.prepare_history', 'a1720001-0000-4000-8000-000000000002', true);
SELECT set_config('test.prepare_owner', 'a1720001-0000-4000-8000-000000000003', true);
SELECT set_config('test.prepare_atomic', 'a1720001-0000-4000-8000-000000000005', true);

INSERT INTO app.properties (
  id,
  owner_id,
  title,
  description,
  neighborhood,
  exact_address,
  property_type,
  area_sqm,
  rooms,
  floor,
  built_year,
  judet
) VALUES (
  'a1720100-0000-4000-8000-000000000020',
  current_setting('test.prepare_owner')::uuid,
  'Prepare history fixture',
  'Closed auction for anonymised delete coverage.',
  'Cotroceni',
  '20 Fixture Street',
  'apartment',
  55,
  2,
  2,
  1990,
  'București'
);

INSERT INTO app.listings (
  id,
  property_id,
  owner_id,
  transaction_type,
  price_minor,
  status
) VALUES (
  'a1720101-0000-4000-8000-000000000020',
  'a1720100-0000-4000-8000-000000000020',
  current_setting('test.prepare_owner')::uuid,
  'sale',
  35000000,
  'closed'
);

INSERT INTO app.properties (
  id,
  owner_id,
  title,
  description,
  neighborhood,
  exact_address,
  property_type,
  area_sqm,
  rooms,
  floor,
  built_year,
  judet
) VALUES (
  'a17200f0-0000-4000-8000-000000000021',
  current_setting('test.prepare_owner')::uuid,
  'Prepare atomic rollback fixture',
  'Closed auction and messaging before failed prepare.',
  'Cotroceni',
  '21 Fixture Street',
  'apartment',
  55,
  2,
  2,
  1990,
  'București'
);

INSERT INTO app.listings (
  id,
  property_id,
  owner_id,
  transaction_type,
  price_minor,
  status
) VALUES (
  'a17200f1-0000-4000-8000-000000000021',
  'a17200f0-0000-4000-8000-000000000021',
  current_setting('test.prepare_owner')::uuid,
  'sale',
  35000000,
  'closed'
);

INSERT INTO app.auctions (
  id,
  property_id,
  listing_id,
  owner_id,
  mode,
  access,
  starts_at,
  ends_at,
  status,
  starting_price_minor,
  min_increment_minor
) VALUES (
  'a17200f2-0000-4000-8000-000000000021',
  'a17200f0-0000-4000-8000-000000000021',
  'a17200f1-0000-4000-8000-000000000021',
  current_setting('test.prepare_owner')::uuid,
  'ascending',
  'public',
  clock_timestamp() - interval '2 days',
  clock_timestamp() - interval '1 day',
  'closed',
  30000000,
  10000
);

INSERT INTO app.bids (
  id,
  auction_id,
  bidder_id,
  amount_minor,
  idempotency_key
) VALUES (
  'a17200f3-0000-4000-8000-000000000021',
  'a17200f2-0000-4000-8000-000000000021',
  current_setting('test.prepare_atomic')::uuid,
  31000000,
  'a17200f4-0000-4000-8000-000000000021'
);

INSERT INTO app.conversations (
  id,
  listing_id,
  owner_id,
  buyer_id
) VALUES (
  'a17200f5-0000-4000-8000-000000000021',
  'a17200f1-0000-4000-8000-000000000021',
  current_setting('test.prepare_owner')::uuid,
  current_setting('test.prepare_atomic')::uuid
);

INSERT INTO app.messages (
  id,
  conversation_id,
  sender_id,
  body
) VALUES (
  'a17200f6-0000-4000-8000-000000000021',
  'a17200f5-0000-4000-8000-000000000021',
  current_setting('test.prepare_atomic')::uuid,
  'Atomic rollback message must survive failed prepare.'
);

INSERT INTO app.favorites (user_id, listing_id)
VALUES (
  current_setting('test.prepare_atomic')::uuid,
  'a17200f1-0000-4000-8000-000000000021'
);

CREATE OR REPLACE FUNCTION app._pgtap_abort_account_delete_auth()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.id = current_setting('test.prepare_atomic', true)::uuid THEN
    RAISE EXCEPTION 'pgtap simulated auth delete failure' USING ERRCODE = 'P1999';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER _pgtap_abort_account_delete_auth_tr
  BEFORE DELETE ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION app._pgtap_abort_account_delete_auth();

SET LOCAL ROLE service_role;
SELECT throws_ok(
  format(
    'SELECT public.account_delete_prepare(%L::uuid)',
    current_setting('test.prepare_atomic')
  ),
  'P1999',
  NULL,
  'prepare rolls back when auth.users delete fails'
);
RESET ROLE;

SELECT ok(
  EXISTS (
    SELECT 1 FROM auth.users
    WHERE id = current_setting('test.prepare_atomic')::uuid
  ),
  'auth user remains after failed prepare'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM app.favorites
    WHERE user_id = current_setting('test.prepare_atomic')::uuid
  ),
  'favorites remain after failed prepare'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM app.bids
    WHERE id = 'a17200f3-0000-4000-8000-000000000021'
      AND bidder_id = current_setting('test.prepare_atomic')::uuid
  ),
  'bids remain attributed to user after failed prepare'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM app.messages
    WHERE id = 'a17200f6-0000-4000-8000-000000000021'
      AND sender_id = current_setting('test.prepare_atomic')::uuid
  ),
  'messages remain after failed prepare'
);

DROP TRIGGER IF EXISTS _pgtap_abort_account_delete_auth_tr ON auth.users;
DROP FUNCTION IF EXISTS app._pgtap_abort_account_delete_auth();

INSERT INTO app.auctions (
  id,
  property_id,
  listing_id,
  owner_id,
  mode,
  access,
  starts_at,
  ends_at,
  status,
  starting_price_minor,
  min_increment_minor
) VALUES (
  'a1720102-0000-4000-8000-000000000020',
  'a1720100-0000-4000-8000-000000000020',
  'a1720101-0000-4000-8000-000000000020',
  current_setting('test.prepare_owner')::uuid,
  'ascending',
  'public',
  clock_timestamp() - interval '2 days',
  clock_timestamp() - interval '1 day',
  'closed',
  30000000,
  10000
);

UPDATE app.listings
SET auction_id = 'a1720102-0000-4000-8000-000000000020'
WHERE id = 'a1720101-0000-4000-8000-000000000020';

INSERT INTO app.bids (
  id,
  auction_id,
  bidder_id,
  amount_minor,
  idempotency_key
) VALUES (
  'a1720103-0000-4000-8000-000000000020',
  'a1720102-0000-4000-8000-000000000020',
  current_setting('test.prepare_history')::uuid,
  31000000,
  'a1720104-0000-4000-8000-000000000020'
);

INSERT INTO app.favorites (user_id, listing_id)
VALUES (
  current_setting('test.prepare_history')::uuid,
  'a1720101-0000-4000-8000-000000000020'
)
ON CONFLICT DO NOTHING;

SET LOCAL ROLE service_role;
SELECT is(
  public.account_delete_eligibility(current_setting('test.prepare_history')::uuid),
  NULL,
  'bidder with closed-auction history may delete'
);
SELECT lives_ok(
  format(
    'SELECT public.account_delete_prepare(%L::uuid)',
    current_setting('test.prepare_history')
  ),
  'prepare succeeds for bidder with closed-auction bid'
);
RESET ROLE;

SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM app.favorites
    WHERE user_id = current_setting('test.prepare_history')::uuid
  ),
  'prepare removed favorites'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM auth.users
    WHERE id = current_setting('test.prepare_history')::uuid
  ),
  'prepare removed auth user'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM app.profiles
    WHERE id = current_setting('test.prepare_history')::uuid
  ),
  'prepare removed profile via auth cascade'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM app.bids
    WHERE id = 'a1720103-0000-4000-8000-000000000020'
      AND bidder_id = app.deleted_account_profile_id()
  ),
  'bid row kept with tombstone bidder_id'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM app.bids
    WHERE id = 'a1720103-0000-4000-8000-000000000020'
      AND amount_minor = 31000000
  ),
  'bid amount preserved for other bidders audit trail'
);

INSERT INTO app.reservations (
  id,
  property_id,
  listing_id,
  bid_id,
  owner_id,
  buyer_id,
  deposit_minor,
  status,
  deposit_status,
  expires_at
) VALUES (
  'a1720110-0000-4000-8000-000000000030',
  'a1720100-0000-4000-8000-000000000020',
  'a1720101-0000-4000-8000-000000000020',
  'a1720103-0000-4000-8000-000000000020',
  current_setting('test.prepare_owner')::uuid,
  current_setting('test.prepare_clean')::uuid,
  100000,
  'signed',
  'released',
  clock_timestamp() + interval '1 day'
);

INSERT INTO auth.users (id, email, email_confirmed_at)
VALUES
  ('a1720001-0000-4000-8000-000000000004', 'adelete-prepare-res@example.test', now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.profiles (id, display_name, is_staff)
VALUES ('a1720001-0000-4000-8000-000000000004', 'Prepare res', false)
ON CONFLICT (id) DO NOTHING;

SELECT set_config('test.prepare_res', 'a1720001-0000-4000-8000-000000000004', true);

UPDATE app.reservations
SET buyer_id = current_setting('test.prepare_res')::uuid
WHERE id = 'a1720110-0000-4000-8000-000000000030';

INSERT INTO app.mfa_verify_ip_limits (
  user_id,
  factor_id,
  client_ip,
  failure_count
) VALUES (
  current_setting('test.prepare_clean')::uuid,
  'a1720200-0000-4000-8000-000000000099',
  '203.0.113.10'::inet,
  1
);

SET LOCAL ROLE service_role;
SELECT lives_ok(
  format(
    'SELECT public.account_delete_prepare(%L::uuid)',
    current_setting('test.prepare_res')
  ),
  'prepare succeeds for user with completed reservation'
);
SELECT lives_ok(
  format(
    'SELECT public.account_delete_prepare(%L::uuid)',
    current_setting('test.prepare_clean')
  ),
  'prepare succeeds for user with no activity rows'
);
RESET ROLE;

SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM app.mfa_verify_ip_limits
    WHERE user_id = current_setting('test.prepare_clean')::uuid
  ),
  'prepare deletes MFA verify IP limit rows for user'
);

SELECT is(
  (
    SELECT buyer_id
    FROM app.reservations
    WHERE id = 'a1720110-0000-4000-8000-000000000030'
  ),
  app.deleted_account_profile_id(),
  'completed reservation buyer anonymised to tombstone'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM app.profiles WHERE id = current_setting('test.prepare_res')::uuid
  ),
  'reservation history user profile removed after prepare'
);

SELECT * FROM finish();
ROLLBACK;