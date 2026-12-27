-- Account delete (#209): extend per-user locks and fix start_auction ordering.
--
-- Lock ordering (always acquire in this order when multiple layers apply):
--   1) app.profiles (subject user) — app.lock_marketplace_user / app.lock_marketplace_users
--   2) app.properties
--   3) app.auctions / app.reservations / app.property_promos

CREATE OR REPLACE FUNCTION app.lock_marketplace_users(p_a uuid, p_b uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_a IS NULL OR p_b IS NULL THEN
    RAISE EXCEPTION 'User id required' USING ERRCODE = 'P0001';
  END IF;
  IF p_a = p_b THEN
    PERFORM app.lock_marketplace_user(p_a);
    RETURN;
  END IF;
  IF p_a < p_b THEN
    PERFORM app.lock_marketplace_user(p_a);
    PERFORM app.lock_marketplace_user(p_b);
  ELSE
    PERFORM app.lock_marketplace_user(p_b);
    PERFORM app.lock_marketplace_user(p_a);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.lock_marketplace_users(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.lock_marketplace_users(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION app.lock_marketplace_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.lock_marketplace_user(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.start_auction(
  p_listing_id uuid,
  p_mode text,
  p_access text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_starting_price_minor bigint,
  p_min_increment_minor bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  u uuid := app.require_user();
  l app.listings;
  p app.properties;
  a app.auctions;
  t timestamptz;
BEGIN
 PERFORM app.lock_marketplace_user(u);
 SELECT * INTO l FROM app.listings WHERE id = p_listing_id;
 IF NOT FOUND OR l.owner_id <> u THEN RAISE EXCEPTION 'Owner required'; END IF;
 SELECT * INTO p FROM app.properties WHERE id = l.property_id FOR UPDATE;
 IF p.owner_id <> u THEN RAISE EXCEPTION 'Owner required'; END IF;
 SELECT * INTO l FROM app.listings WHERE id = p_listing_id;
 PERFORM app.expire_property(p.id);
 t := clock_timestamp();
 IF EXISTS(SELECT 1 FROM app.reservations WHERE property_id = p.id AND status IN ('requested', 'funded')) THEN
  RAISE EXCEPTION 'Property is reserved';
 END IF;
 IF EXISTS(SELECT 1 FROM app.auctions WHERE property_id = p.id AND status IN ('scheduled', 'active')) THEN
  RAISE EXCEPTION 'Property already has an active auction';
 END IF;
 IF l.status <> 'published' THEN RAISE EXCEPTION 'Listing is closed'; END IF;
 IF p_mode IS NULL OR p_mode NOT IN ('ascending', 'sealed')
    OR p_access IS NULL OR p_access NOT IN ('public', 'invite')
    OR p_ends_at IS NULL OR p_starts_at IS NULL OR p_ends_at <= t OR p_ends_at <= p_starts_at
    OR p_ends_at > t + interval '90 days'
    OR p_min_increment_minor IS NULL OR p_min_increment_minor <= 0 OR p_min_increment_minor > 1000000000000
    OR (p_starting_price_minor IS NOT NULL AND (p_starting_price_minor <= 0 OR p_starting_price_minor > 1000000000000)) THEN
  RAISE EXCEPTION 'Invalid auction parameters';
 END IF;
 INSERT INTO app.auctions(property_id, listing_id, owner_id, mode, access, starts_at, ends_at, status, starting_price_minor, min_increment_minor)
 VALUES(p.id, l.id, u, p_mode, p_access, p_starts_at, p_ends_at, CASE WHEN p_starts_at > t THEN 'scheduled' ELSE 'active' END, p_starting_price_minor, p_min_increment_minor)
 RETURNING * INTO a;
 UPDATE app.listings SET auction_id = a.id WHERE id = l.id;
 PERFORM app.audit('auction.started', a.id);
 RETURN to_jsonb(a);
END $$;

CREATE OR REPLACE FUNCTION public.invite_bidder(p_auction_id uuid, p_email text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid := app.require_user(); a app.auctions; target uuid;
BEGIN
 PERFORM app.lock_marketplace_user(u);
 SELECT * INTO a FROM app.auctions WHERE id = p_auction_id;
 IF NOT FOUND OR a.owner_id <> u THEN RAISE EXCEPTION 'Owner required'; END IF;
 SELECT id INTO target FROM auth.users WHERE lower(email) = lower(trim(p_email)) AND email_confirmed_at IS NOT NULL;
 IF target IS NULL OR target = u THEN RAISE EXCEPTION 'Verified bidder account required'; END IF;
 INSERT INTO app.auction_members VALUES(a.id, target, u) ON CONFLICT DO NOTHING;
 PERFORM app.audit('auction.invited', a.id);
 INSERT INTO app.notification_outbox(user_id, event, entity_id) VALUES(target, 'auction.invited', a.id);
 RETURN jsonb_build_object('auction_id', a.id, 'user_id', target);
END $$;

CREATE OR REPLACE FUNCTION public.advance_reservation(p_reservation_id uuid, p_action text, p_idempotency_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  u uuid := app.require_user();
  r app.reservations;
  l app.listings;
  response jsonb;
  payload jsonb := jsonb_build_object('reservation', p_reservation_id, 'action', p_action);
BEGIN
 SELECT * INTO r FROM app.reservations WHERE id = p_reservation_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Reservation not found'; END IF;
 PERFORM app.lock_marketplace_users(r.owner_id, r.buyer_id);
 PERFORM 1 FROM app.properties WHERE id = r.property_id FOR UPDATE;
 SELECT * INTO r FROM app.reservations WHERE id = p_reservation_id FOR UPDATE;
 IF u NOT IN (r.owner_id, r.buyer_id) THEN RAISE EXCEPTION 'Reservation party required'; END IF;
 response := app.replay(u, p_idempotency_key, 'advance', payload);
 IF response IS NOT NULL THEN RETURN response; END IF;
 PERFORM app.expire_property(r.property_id);
 SELECT * INTO r FROM app.reservations WHERE id = p_reservation_id;
 IF r.status NOT IN ('requested', 'funded') THEN RAISE EXCEPTION 'Reservation is finalized'; END IF;
 IF p_action = 'fund' THEN
  IF u <> r.buyer_id OR r.status <> 'requested' THEN RAISE EXCEPTION 'Applicant funding required'; END IF;
  UPDATE app.reservations SET status = 'funded', deposit_status = 'funded' WHERE id = r.id;
 ELSIF p_action = 'cancel' THEN
  UPDATE app.reservations SET status = 'cancelled', deposit_status = CASE WHEN deposit_status = 'funded' THEN 'refunded' ELSE 'pending' END WHERE id = r.id;
 ELSIF p_action = 'sign' THEN
  IF r.status <> 'funded' THEN RAISE EXCEPTION 'Fund simulation before signing'; END IF;
  UPDATE app.reservations SET
    owner_signed_at = CASE WHEN u = owner_id THEN coalesce(owner_signed_at, clock_timestamp()) ELSE owner_signed_at END,
    buyer_signed_at = CASE WHEN u = buyer_id THEN coalesce(buyer_signed_at, clock_timestamp()) ELSE buyer_signed_at END
  WHERE id = r.id RETURNING * INTO r;
  IF r.owner_signed_at IS NOT NULL AND r.buyer_signed_at IS NOT NULL THEN
   UPDATE app.reservations SET status = 'signed', deposit_status = 'released' WHERE id = r.id;
   SELECT * INTO l FROM app.listings WHERE id = r.listing_id;
   IF l.transaction_type = 'sale' THEN
    UPDATE app.listings SET status = 'closed' WHERE property_id = r.property_id AND owner_id = r.owner_id;
   ELSE
    UPDATE app.listings SET status = 'closed' WHERE id = r.listing_id;
    UPDATE app.properties SET tenancy_status = 'occupied' WHERE id = r.property_id;
   END IF;
  END IF;
 ELSE RAISE EXCEPTION 'Invalid reservation action';
 END IF;
 SELECT to_jsonb(x) INTO response FROM app.reservations x WHERE id = r.id;
 PERFORM app.remember(u, p_idempotency_key, 'advance', payload, response);
 PERFORM app.audit('reservation.' || p_action, r.id);
 INSERT INTO app.notification_outbox(user_id, event, entity_id)
 VALUES(CASE WHEN u = r.owner_id THEN r.buyer_id ELSE r.owner_id END, 'reservation.' || p_action, r.id);
 RETURN response;
END $$;

CREATE OR REPLACE FUNCTION public.request_viewing(p_listing_id uuid, p_requested_at timestamptz, p_message text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid := app.require_user(); l app.listings; v app.viewings;
BEGIN
 SELECT * INTO l FROM app.listings WHERE id = p_listing_id;
 IF NOT FOUND OR l.status <> 'published' OR l.owner_id = u THEN RAISE EXCEPTION 'Available listing required'; END IF;
 PERFORM app.lock_marketplace_users(l.owner_id, u);
 IF p_requested_at IS NULL OR p_requested_at <= clock_timestamp() OR p_requested_at > clock_timestamp() + interval '90 days' THEN
  RAISE EXCEPTION 'Future viewing required';
 END IF;
 IF (SELECT count(*) FROM app.viewings WHERE buyer_id = u AND created_at > clock_timestamp() - interval '1 day') >= 10 THEN
  RAISE EXCEPTION 'Viewing rate limit exceeded';
 END IF;
 INSERT INTO app.viewings(listing_id, owner_id, buyer_id, requested_at, message)
 VALUES(l.id, l.owner_id, u, p_requested_at, coalesce(p_message, '')) RETURNING * INTO v;
 PERFORM app.audit('viewing.requested', v.id);
 INSERT INTO app.notification_outbox(user_id, event, entity_id) VALUES(l.owner_id, 'viewing.requested', v.id);
 RETURN to_jsonb(v);
END $$;

CREATE OR REPLACE FUNCTION public.send_message(p_listing_id uuid, p_body text, p_conversation_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid := app.require_user(); l app.listings; c app.conversations; m app.messages;
BEGIN
 IF p_body IS NULL OR length(trim(p_body)) NOT BETWEEN 1 AND 3000 THEN RAISE EXCEPTION 'Message length must be 1 to 3000'; END IF;
 IF (SELECT count(*) FROM app.messages WHERE sender_id = u AND created_at > clock_timestamp() - interval '1 minute') >= 20 THEN
  RAISE EXCEPTION 'Message rate limit exceeded';
 END IF;
 IF p_conversation_id IS NOT NULL THEN
  SELECT * INTO c FROM app.conversations WHERE id = p_conversation_id;
  IF NOT FOUND OR c.listing_id <> p_listing_id OR u NOT IN (c.owner_id, c.buyer_id) THEN RAISE EXCEPTION 'Conversation party required'; END IF;
  PERFORM app.lock_marketplace_users(c.owner_id, c.buyer_id);
 ELSE
  SELECT * INTO l FROM app.listings WHERE id = p_listing_id;
  IF NOT FOUND OR l.owner_id = u THEN RAISE EXCEPTION 'Buyer inquiry required'; END IF;
  PERFORM app.lock_marketplace_users(l.owner_id, u);
  INSERT INTO app.conversations(listing_id, owner_id, buyer_id)
  VALUES(l.id, l.owner_id, u) ON CONFLICT(listing_id, buyer_id) DO UPDATE SET listing_id = excluded.listing_id RETURNING * INTO c;
  INSERT INTO app.conversation_members VALUES(c.id, c.owner_id), (c.id, c.buyer_id) ON CONFLICT DO NOTHING;
 END IF;
 INSERT INTO app.messages(conversation_id, sender_id, body) VALUES(c.id, u, trim(p_body)) RETURNING * INTO m;
 PERFORM app.audit('message.sent', m.id);
 INSERT INTO app.notification_outbox(user_id, event, entity_id)
 VALUES(CASE WHEN u = c.owner_id THEN c.buyer_id ELSE c.owner_id END, 'message.received', c.id);
 RETURN to_jsonb(m);
END $$;

CREATE OR REPLACE FUNCTION public.attach_promo_checkout_session(p_promo_id uuid, p_owner_id uuid, p_stripe_session_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE promo app.property_promos;
BEGIN
 SELECT * INTO promo FROM app.property_promos WHERE id = p_promo_id;
 IF NOT FOUND OR promo.owner_id <> p_owner_id THEN RAISE EXCEPTION 'Owner required'; END IF;
 PERFORM app.lock_marketplace_user(p_owner_id);
 PERFORM 1 FROM app.properties WHERE id = promo.property_id FOR UPDATE;
 SELECT * INTO promo FROM app.property_promos WHERE id = p_promo_id FOR UPDATE;
 IF promo.owner_id <> p_owner_id OR promo.status <> 'pending' OR promo.mode <> 'stripe_test' THEN
  RAISE EXCEPTION 'Promotion state mismatch';
 END IF;
 UPDATE app.property_promos SET stripe_session_id = p_stripe_session_id WHERE id = p_promo_id RETURNING * INTO promo;
 RETURN to_jsonb(promo);
END $$;

CREATE OR REPLACE FUNCTION public.complete_mock_property_promo(p_promo_id uuid, p_owner_id uuid, p_idempotency_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  promo app.property_promos;
  r jsonb;
  payload jsonb;
  ledger_id uuid;
  mock_event text;
  step_key uuid;
  step_digest text;
BEGIN
 step_digest := md5(p_idempotency_key::text || ':complete');
 step_key := (
   substr(step_digest, 1, 8) || '-' || substr(step_digest, 9, 4) || '-' || substr(step_digest, 13, 4) || '-'
   || substr(step_digest, 17, 4) || '-' || substr(step_digest, 21, 12)
 )::uuid;
 SELECT * INTO promo FROM app.property_promos WHERE id = p_promo_id;
 IF NOT FOUND OR promo.owner_id <> p_owner_id THEN RAISE EXCEPTION 'Owner required'; END IF;
 PERFORM app.lock_marketplace_user(p_owner_id);
 PERFORM 1 FROM app.properties WHERE id = promo.property_id FOR UPDATE;
 SELECT * INTO promo FROM app.property_promos WHERE id = p_promo_id FOR UPDATE;
 IF promo.mode <> 'mock' THEN RAISE EXCEPTION 'Mock checkout only'; END IF;
 payload := jsonb_build_object('promo', p_promo_id);
 r := app.replay(p_owner_id, step_key, 'promo_mock', payload);
 IF r IS NOT NULL THEN RETURN r; END IF;
 IF promo.status <> 'pending' THEN RAISE EXCEPTION 'Promotion is not pending'; END IF;
 mock_event := 'mock_' || p_promo_id::text;
 IF EXISTS(SELECT 1 FROM app.stripe_events WHERE event_id = mock_event AND processed_at IS NOT NULL) THEN
  r := (SELECT to_jsonb(pp) FROM app.property_promos pp WHERE id = p_promo_id);
  PERFORM app.remember(p_owner_id, step_key, 'promo_mock', payload, r);
  RETURN r;
 END IF;
 INSERT INTO app.stripe_events(event_id, type, payload_digest, livemode, rejected, processed_at)
 VALUES(mock_event, 'mock.checkout.completed', md5(p_promo_id::text), false, false, clock_timestamp());
 UPDATE app.property_promos SET status = 'active', starts_at = clock_timestamp(), ends_at = clock_timestamp() + interval '7 days',
  expires_at = clock_timestamp() + interval '7 days', stripe_session_id = 'mock_session_' || p_promo_id::text
 WHERE id = p_promo_id RETURNING * INTO promo;
 INSERT INTO app.ledger_entries(account, amount_minor, currency, direction, purpose, stripe_event_id, promo_id, mode, idempotency_key)
 VALUES('platform:promo_simulated', 0, 'EUR', 'credit', 'property_promo', mock_event, promo.id, 'mock', p_idempotency_key::text)
 RETURNING id INTO ledger_id;
 r := to_jsonb(promo) || jsonb_build_object('ledger_id', ledger_id, 'real_amount_minor', 0, 'label', 'POC / Simulare');
 PERFORM app.remember(p_owner_id, step_key, 'promo_mock', payload, r);
 PERFORM app.audit('promo.mock_completed', promo.id, jsonb_build_object('property_id', promo.property_id));
 RETURN r;
END $$;

CREATE OR REPLACE FUNCTION public.complete_promo_stripe_checkout(
  p_stripe_event_id text,
  p_event_type text,
  p_livemode boolean,
  p_payload_digest text,
  p_session_id text,
  p_property_id uuid,
  p_promo_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE promo app.property_promos; ledger_id uuid; inserted_event_id text;
BEGIN
 INSERT INTO app.stripe_events(event_id, type, payload_digest, livemode, rejected, processed_at)
 VALUES(p_stripe_event_id, p_event_type, p_payload_digest, p_livemode, p_livemode, CASE WHEN p_livemode THEN clock_timestamp() ELSE NULL END)
 ON CONFLICT(event_id) DO NOTHING
 RETURNING event_id INTO inserted_event_id;
 IF inserted_event_id IS NULL THEN
  RETURN jsonb_build_object('status', 'duplicate', 'event_id', p_stripe_event_id);
 END IF;
 IF p_livemode IS DISTINCT FROM false THEN
  UPDATE app.stripe_events SET rejected = true, processed_at = clock_timestamp() WHERE event_id = p_stripe_event_id;
  RETURN jsonb_build_object('status', 'rejected_livemode', 'event_id', p_stripe_event_id);
 END IF;
 SELECT * INTO promo FROM app.property_promos WHERE id = p_promo_id;
 IF NOT FOUND THEN
  UPDATE app.stripe_events SET rejected = true, processed_at = clock_timestamp() WHERE event_id = p_stripe_event_id;
  RETURN jsonb_build_object('status', 'rejected_mismatch', 'event_id', p_stripe_event_id);
 END IF;
 PERFORM app.lock_marketplace_user(promo.owner_id);
 PERFORM 1 FROM app.properties WHERE id = promo.property_id FOR UPDATE;
 SELECT * INTO promo FROM app.property_promos WHERE id = p_promo_id FOR UPDATE;
 IF promo.property_id <> p_property_id OR promo.status <> 'pending' OR promo.mode <> 'stripe_test'
  OR promo.stripe_session_id IS DISTINCT FROM p_session_id THEN
  UPDATE app.stripe_events SET rejected = true, processed_at = clock_timestamp() WHERE event_id = p_stripe_event_id;
  RETURN jsonb_build_object('status', 'rejected_mismatch', 'event_id', p_stripe_event_id);
 END IF;
 UPDATE app.property_promos SET status = 'active', starts_at = clock_timestamp(), ends_at = clock_timestamp() + interval '7 days',
  expires_at = clock_timestamp() + interval '7 days', stripe_session_id = p_session_id
 WHERE id = p_promo_id RETURNING * INTO promo;
 INSERT INTO app.ledger_entries(account, amount_minor, currency, direction, purpose, stripe_event_id, promo_id, mode, idempotency_key)
 VALUES('platform:promo', 1000, 'EUR', 'credit', 'property_promo', p_stripe_event_id, promo.id, 'stripe_test', 'stripe:' || p_stripe_event_id || ':property_promo')
 ON CONFLICT(stripe_event_id, purpose) DO NOTHING RETURNING id INTO ledger_id;
 UPDATE app.stripe_events SET rejected = false, processed_at = clock_timestamp() WHERE event_id = p_stripe_event_id;
 PERFORM app.audit('promo.stripe_completed', promo.id, jsonb_build_object('property_id', promo.property_id, 'session_id', p_session_id));
 RETURN jsonb_build_object('status', 'ok', 'promo', to_jsonb(promo), 'ledger_id', ledger_id);
END $$;