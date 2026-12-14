-- Account delete (#209 F1): serialise per-user mutations with account_delete_prepare.
--
-- Lock ordering (always acquire in this order when multiple layers apply):
--   1) app.profiles (subject user) — app.lock_marketplace_user
--   2) app.properties
--   3) app.auctions / app.reservations

CREATE OR REPLACE FUNCTION app.lock_marketplace_user(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User id required' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM app.profiles AS p WHERE p.id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0002';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.lock_marketplace_user(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app.lock_marketplace_user(uuid) TO authenticated, service_role;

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

  PERFORM app.lock_marketplace_user(p_user_id);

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

CREATE OR REPLACE FUNCTION public.place_bid(p_auction_id uuid,p_amount_minor bigint,p_idempotency_key uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE u uuid:=app.require_user(); a app.auctions; b app.bids; pid uuid; r jsonb; payload jsonb:=jsonb_build_object('auction',p_auction_id,'amount',p_amount_minor); minimum bigint; t timestamptz; next_end timestamptz; BEGIN
 PERFORM app.lock_marketplace_user(u);
 SELECT property_id INTO pid FROM app.auctions WHERE id=p_auction_id; IF NOT FOUND THEN RAISE EXCEPTION 'Auction not found'; END IF;
 PERFORM 1 FROM app.properties WHERE id=pid FOR UPDATE; SELECT * INTO a FROM app.auctions WHERE id=p_auction_id FOR UPDATE;
 IF a.owner_id=u THEN RAISE EXCEPTION 'Owner cannot bid'; END IF;
 IF a.access='invite' AND NOT EXISTS(SELECT 1 FROM app.auction_members WHERE auction_id=a.id AND user_id=u) THEN RAISE EXCEPTION 'Invitation required'; END IF;
 r:=app.replay(u,p_idempotency_key,'bid',payload); IF r IS NOT NULL THEN RETURN r; END IF;
 PERFORM app.expire_property(pid); t:=clock_timestamp();
 IF a.status NOT IN ('scheduled','active') OR t<a.starts_at OR t>=a.ends_at THEN RAISE EXCEPTION 'Auction is not accepting bids'; END IF;
 IF EXISTS(SELECT 1 FROM app.reservations WHERE property_id=pid AND status IN ('requested','funded')) THEN RAISE EXCEPTION 'Property is reserved'; END IF;
 IF p_amount_minor IS NULL OR p_amount_minor<=0 OR p_amount_minor>1000000000000 THEN RAISE EXCEPTION 'Invalid bid amount'; END IF;
 IF a.mode='ascending' THEN SELECT greatest(coalesce(a.starting_price_minor,1),coalesce(max(amount_minor)+a.min_increment_minor,1)) INTO minimum FROM app.bids WHERE auction_id=a.id; IF p_amount_minor<minimum THEN RAISE EXCEPTION 'Bid below minimum'; END IF; END IF;
 IF (SELECT count(*) FROM app.bids WHERE bidder_id=u AND created_at>clock_timestamp()-interval '1 minute')>=30 THEN RAISE EXCEPTION 'Bid rate limit exceeded'; END IF;
 INSERT INTO app.bids(auction_id,bidder_id,amount_minor,idempotency_key) VALUES(a.id,u,p_amount_minor,p_idempotency_key) RETURNING * INTO b;
 next_end := a.ends_at;
 IF a.mode='ascending' AND a.soft_close_seconds>0
    AND a.ends_at-t <= make_interval(secs=>a.soft_close_seconds) THEN
   next_end := least(a.max_ends_at,t+make_interval(secs=>a.soft_close_seconds));
 END IF;
 UPDATE app.auctions SET status='active',ends_at=next_end WHERE id=a.id;
 IF next_end>a.ends_at THEN
   PERFORM app.audit('auction.extended',a.id,jsonb_build_object('ends_at',next_end));
 END IF; r:=to_jsonb(b); PERFORM app.remember(u,p_idempotency_key,'bid',payload,r); PERFORM app.audit('bid.placed',b.id,jsonb_build_object('auction_id',a.id)); INSERT INTO app.notification_outbox(user_id,event,entity_id) VALUES(a.owner_id,'bid.placed',a.id); RETURN r;
END $$;

CREATE OR REPLACE FUNCTION public.request_reservation(p_bid_id uuid,p_deposit_minor bigint,p_idempotency_key uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE u uuid:=app.require_user(); b app.bids; a app.auctions; r app.reservations; response jsonb; payload jsonb:=jsonb_build_object('bid',p_bid_id,'deposit',p_deposit_minor); BEGIN
 SELECT * INTO b FROM app.bids WHERE id=p_bid_id; IF NOT FOUND THEN RAISE EXCEPTION 'Bid not found'; END IF;
 PERFORM app.lock_marketplace_user(b.bidder_id);
 SELECT * INTO a FROM app.auctions WHERE id=b.auction_id; PERFORM 1 FROM app.properties WHERE id=a.property_id FOR UPDATE; SELECT * INTO a FROM app.auctions WHERE id=b.auction_id FOR UPDATE;
 IF a.owner_id<>u THEN RAISE EXCEPTION 'Owner required'; END IF;
 response:=app.replay(u,p_idempotency_key,'reserve',payload); IF response IS NOT NULL THEN RETURN response; END IF;
 PERFORM app.expire_property(a.property_id);
 IF clock_timestamp()<a.ends_at THEN RAISE EXCEPTION 'Auction must expire first'; END IF;
 IF EXISTS(SELECT 1 FROM app.listings WHERE id=a.listing_id AND (status<>'published' OR auction_id IS DISTINCT FROM a.id)) THEN RAISE EXCEPTION 'Listing is closed'; END IF;
 IF EXISTS(SELECT 1 FROM app.auctions WHERE property_id=a.property_id AND status IN ('scheduled','active')) THEN RAISE EXCEPTION 'Property already has an active auction'; END IF;
 IF EXISTS(SELECT 1 FROM app.reservations WHERE property_id=a.property_id AND status IN ('requested','funded')) THEN RAISE EXCEPTION 'Property is reserved'; END IF;
 IF a.mode='ascending' AND b.id IS DISTINCT FROM (SELECT id FROM app.bids WHERE auction_id=a.id ORDER BY amount_minor DESC,created_at,id LIMIT 1) THEN RAISE EXCEPTION 'Highest bidder required'; END IF;
 IF p_deposit_minor IS NULL OR p_deposit_minor<=0 OR p_deposit_minor>b.amount_minor THEN RAISE EXCEPTION 'Invalid simulated deposit'; END IF;
 INSERT INTO app.reservations(property_id,listing_id,bid_id,owner_id,buyer_id,deposit_minor) VALUES(a.property_id,a.listing_id,b.id,u,b.bidder_id,p_deposit_minor) RETURNING * INTO r;
 response:=to_jsonb(r); PERFORM app.remember(u,p_idempotency_key,'reserve',payload,response); PERFORM app.audit('reservation.requested',r.id); INSERT INTO app.notification_outbox(user_id,event,entity_id) VALUES(r.buyer_id,'reservation.requested',r.id); RETURN response;
END $$;