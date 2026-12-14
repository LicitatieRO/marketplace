-- Account delete (#172): service_role can use schema app; anonymise audit rows; drop has_history gate.

GRANT USAGE ON SCHEMA app TO service_role;

CREATE OR REPLACE FUNCTION app.deleted_account_profile_id()
RETURNS uuid
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT '00000000-0000-4000-8000-00000000dead'::uuid;
$$;

REVOKE ALL ON FUNCTION app.deleted_account_profile_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.deleted_account_profile_id() TO service_role;

CREATE OR REPLACE FUNCTION app.ensure_deleted_account_tombstone()
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid := app.deleted_account_profile_id();
  v_email constant text := 'deleted-account@internal.licitatiero.invalid';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = v_id) THEN
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'auth'
        AND table_name = 'users'
        AND column_name = 'instance_id'
    ) THEN
      INSERT INTO auth.users (
        instance_id,
        id,
        aud,
        role,
        email,
        encrypted_password,
        email_confirmed_at,
        raw_app_meta_data,
        raw_user_meta_data,
        created_at,
        updated_at,
        confirmation_token,
        recovery_token,
        email_change_token_new,
        email_change
      )
      VALUES (
        '00000000-0000-0000-0000-000000000000',
        v_id,
        'authenticated',
        'authenticated',
        v_email,
        extensions.crypt(gen_random_uuid()::text, extensions.gen_salt('bf')),
        NULL,
        '{"provider":"email","providers":["email"],"account_type":"deleted_tombstone"}',
        '{"display_name":""}'::jsonb,
        clock_timestamp(),
        clock_timestamp(),
        '',
        '',
        '',
        ''
      )
      ON CONFLICT (id) DO NOTHING;
    ELSE
      INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data)
      VALUES (
        v_id,
        v_email,
        NULL,
        '{"display_name":""}'::jsonb
      )
      ON CONFLICT (id) DO NOTHING;
    END IF;
  END IF;

  INSERT INTO app.profiles (id, display_name, is_staff)
  VALUES (v_id, '', false)
  ON CONFLICT (id) DO UPDATE
    SET display_name = '',
        is_staff = false;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION app.ensure_deleted_account_tombstone() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.ensure_deleted_account_tombstone() TO service_role;

SELECT app.ensure_deleted_account_tombstone();

CREATE OR REPLACE FUNCTION app.account_delete_prepare(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tombstone uuid;
  v_conv uuid;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User id required' USING ERRCODE = 'P0001';
  END IF;

  v_tombstone := app.ensure_deleted_account_tombstone();

  IF p_user_id = v_tombstone THEN
    RAISE EXCEPTION 'Tombstone account cannot be deleted' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM auth.users AS u WHERE u.id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account not found' USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM app.profiles AS p
    WHERE p.id = p_user_id AND p.is_staff
  ) THEN
    RAISE EXCEPTION 'Staff accounts cannot be deleted here' USING ERRCODE = 'P0003';
  END IF;

  IF app.account_delete_eligibility(p_user_id) IS NOT NULL THEN
    RAISE EXCEPTION 'Account delete blocked by active marketplace obligations'
      USING ERRCODE = 'P0004';
  END IF;

  PERFORM app.account_delete_release_invites(p_user_id);

  DELETE FROM app.favorites AS f WHERE f.user_id = p_user_id;

  DELETE FROM app.viewings AS v
  WHERE v.owner_id = p_user_id OR v.buyer_id = p_user_id;

  DELETE FROM app.idempotency AS i WHERE i.actor_id = p_user_id;

  DELETE FROM app.mfa_verify_factor_limits AS m
  WHERE m.user_id = p_user_id;

  DELETE FROM app.mfa_verify_ip_limits AS i
  WHERE i.user_id = p_user_id;

  FOR v_conv IN
    SELECT c.id
    FROM app.conversations AS c
    WHERE c.owner_id = p_user_id OR c.buyer_id = p_user_id
  LOOP
    DELETE FROM app.messages AS m WHERE m.conversation_id = v_conv;
    DELETE FROM app.conversation_members AS cm WHERE cm.conversation_id = v_conv;
    DELETE FROM app.conversations AS c WHERE c.id = v_conv;
  END LOOP;

  UPDATE app.bids AS b
  SET bidder_id = v_tombstone
  WHERE b.bidder_id = p_user_id;

  UPDATE app.reservations AS r
  SET owner_id = v_tombstone
  WHERE r.owner_id = p_user_id;

  UPDATE app.reservations AS r
  SET buyer_id = v_tombstone
  WHERE r.buyer_id = p_user_id;

  UPDATE app.auction_members AS m
  SET invited_by = v_tombstone
  WHERE m.invited_by = p_user_id;

  DELETE FROM app.auction_members AS m WHERE m.user_id = p_user_id;

  UPDATE app.properties AS p
  SET owner_id = v_tombstone
  WHERE p.owner_id = p_user_id;

  UPDATE app.listings AS l
  SET owner_id = v_tombstone
  WHERE l.owner_id = p_user_id;

  UPDATE app.auctions AS a
  SET owner_id = v_tombstone
  WHERE a.owner_id = p_user_id;

  UPDATE app.property_promos AS pp
  SET owner_id = v_tombstone
  WHERE pp.owner_id = p_user_id
    AND pp.status IN ('expired', 'cancelled');

  DELETE FROM auth.users AS u WHERE u.id = p_user_id;
END;
$$;

REVOKE ALL ON FUNCTION app.account_delete_prepare(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.account_delete_prepare(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.account_delete_prepare(p_user_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app.account_delete_prepare(p_user_id);
$$;

REVOKE ALL ON FUNCTION public.account_delete_prepare(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_delete_prepare(uuid) TO service_role;

CREATE OR REPLACE FUNCTION app.account_delete_eligibility(p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User id required' USING ERRCODE = 'P0001';
  END IF;

  IF p_user_id = app.deleted_account_profile_id() THEN
    RETURN 'not_found';
  END IF;

  PERFORM 1 FROM auth.users AS u WHERE u.id = p_user_id;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF EXISTS (
    SELECT 1 FROM app.profiles AS p
    WHERE p.id = p_user_id AND p.is_staff
  ) THEN
    RETURN 'staff';
  END IF;

  IF EXISTS (
    SELECT 1 FROM app.listings AS l
    WHERE l.owner_id = p_user_id AND l.status = 'published'
  ) THEN
    RETURN 'published_listings';
  END IF;

  IF EXISTS (
    SELECT 1 FROM app.auctions AS a
    WHERE a.owner_id = p_user_id AND a.status IN ('scheduled', 'active')
  ) THEN
    RETURN 'active_auctions';
  END IF;

  IF EXISTS (
    SELECT 1 FROM app.reservations AS r
    WHERE (r.owner_id = p_user_id OR r.buyer_id = p_user_id)
      AND r.status IN ('requested', 'funded')
  ) THEN
    RETURN 'open_reservations';
  END IF;

  IF EXISTS (
    SELECT 1 FROM app.property_promos AS pp
    WHERE pp.owner_id = p_user_id AND pp.status IN ('pending', 'active')
  ) THEN
    RETURN 'open_promotions';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM app.bids AS b
    JOIN app.auctions AS a ON a.id = b.auction_id
    WHERE b.bidder_id = p_user_id AND a.status IN ('scheduled', 'active')
  ) THEN
    RETURN 'open_bids';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION app.account_delete_eligibility(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.account_delete_eligibility(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.account_delete_eligibility(p_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app.account_delete_eligibility(p_user_id);
$$;

REVOKE ALL ON FUNCTION public.account_delete_eligibility(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_delete_eligibility(uuid) TO service_role;