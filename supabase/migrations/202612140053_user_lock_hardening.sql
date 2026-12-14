-- Account delete (#209 N1–N2): harden per-user locks and extend seller RPC coverage.
--
-- Global lock ordering (always acquire in this order when multiple layers apply):
--   1) app.profiles (subject user) — app.lock_marketplace_user
--   2) app.properties
--   3) app.auctions / app.reservations

REVOKE ALL ON FUNCTION app.lock_marketplace_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.lock_marketplace_user(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.create_property(
  p_title text, p_description text, p_neighborhood text, p_exact_address text, p_property_type text,
  p_area_sqm integer, p_rooms integer, p_floor integer, p_built_year integer,
  p_sale_price_minor bigint DEFAULT NULL, p_rent_price_minor bigint DEFAULT NULL, p_image_urls text[] DEFAULT '{}',
  p_judet text DEFAULT 'București', p_lat double precision DEFAULT NULL, p_lng double precision DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid:=app.require_user(); p app.properties; j text;
BEGIN
 PERFORM app.lock_marketplace_user(u);
 IF coalesce(p_sale_price_minor,0)<=0 AND coalesce(p_rent_price_minor,0)<=0 THEN RAISE EXCEPTION 'At least one positive price required'; END IF;
 IF (p_sale_price_minor IS NOT NULL AND p_sale_price_minor<=0) OR (p_rent_price_minor IS NOT NULL AND p_rent_price_minor<=0) THEN RAISE EXCEPTION 'Prices must be positive'; END IF;
 j := app.resolve_judet(p_judet);
 IF cardinality(p_image_urls)>12 OR EXISTS(SELECT 1 FROM unnest(p_image_urls) x WHERE x IS NULL OR (x !~ '^https://(images[.]unsplash[.]com|images[.]pexels[.]com)/[^[:space:]]+$' AND x !~ ('^https://[a-z0-9-]+[.]supabase[.]co/storage/v1/object/public/listing-media/'||u::text||'/[a-zA-Z0-9._/-]+$') AND x !~ ('^http://(127[.]0[.]0[.]1|localhost):54321/storage/v1/object/public/listing-media/'||u::text||'/[a-zA-Z0-9._/-]+$'))) THEN RAISE EXCEPTION 'Unsupported image URL'; END IF;
 INSERT INTO app.properties(owner_id,title,description,neighborhood,exact_address,property_type,area_sqm,rooms,floor,built_year,image_urls,judet,lat,lng)
 VALUES(u,trim(p_title),p_description,trim(p_neighborhood),trim(p_exact_address),p_property_type,p_area_sqm,p_rooms,p_floor,p_built_year,coalesce(p_image_urls,'{}'),j,p_lat,p_lng) RETURNING * INTO p;
 IF p_sale_price_minor IS NOT NULL THEN INSERT INTO app.listings(property_id,owner_id,transaction_type,price_minor) VALUES(p.id,u,'sale',p_sale_price_minor); END IF;
 IF p_rent_price_minor IS NOT NULL THEN INSERT INTO app.listings(property_id,owner_id,transaction_type,price_minor) VALUES(p.id,u,'rent',p_rent_price_minor); END IF;
 PERFORM app.audit('property.created',p.id); RETURN to_jsonb(p);
END $$;

CREATE OR REPLACE FUNCTION public.update_property(
  p_property_id uuid,p_title text,p_description text,p_neighborhood text,p_exact_address text,p_property_type text,
  p_area_sqm integer,p_rooms integer,p_floor integer,p_built_year integer,
  p_sale_price_minor bigint DEFAULT NULL,p_rent_price_minor bigint DEFAULT NULL,p_image_urls text[] DEFAULT '{}',
  p_judet text DEFAULT NULL, p_lat double precision DEFAULT NULL, p_lng double precision DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid:=app.require_user(); p app.properties; j text;
BEGIN
 PERFORM app.lock_marketplace_user(u);
 SELECT * INTO p FROM app.properties WHERE id=p_property_id FOR UPDATE;
 IF NOT FOUND OR p.owner_id<>u THEN RAISE EXCEPTION 'Owner required'; END IF;
 PERFORM app.expire_property(p.id);
 IF EXISTS(SELECT 1 FROM app.auctions WHERE property_id=p.id AND status IN ('scheduled','active')) THEN RAISE EXCEPTION 'Property already has an active auction'; END IF;
 IF EXISTS(SELECT 1 FROM app.reservations WHERE property_id=p.id AND status IN ('requested','funded')) THEN RAISE EXCEPTION 'Property is reserved'; END IF;
 IF EXISTS(SELECT 1 FROM app.listings WHERE property_id=p.id AND transaction_type='sale' AND status='closed') THEN RAISE EXCEPTION 'Completed sale is final'; END IF;
 IF (p_sale_price_minor IS NOT NULL AND p_sale_price_minor<=0) OR (p_rent_price_minor IS NOT NULL AND p_rent_price_minor<=0) THEN RAISE EXCEPTION 'Prices must be positive'; END IF;
 IF cardinality(p_image_urls)>12 OR EXISTS(SELECT 1 FROM unnest(p_image_urls) x WHERE x IS NULL OR (x !~ '^https://(images[.]unsplash[.]com|images[.]pexels[.]com)/[^[:space:]]+$' AND x !~ ('^https://[a-z0-9-]+[.]supabase[.]co/storage/v1/object/public/listing-media/'||u::text||'/[a-zA-Z0-9._/-]+$') AND x !~ ('^http://(127[.]0[.]0[.]1|localhost):54321/storage/v1/object/public/listing-media/'||u::text||'/[a-zA-Z0-9._/-]+$'))) THEN RAISE EXCEPTION 'Unsupported image URL'; END IF;
 j := CASE WHEN p_judet IS NOT NULL AND btrim(p_judet) <> '' THEN app.resolve_judet(p_judet) ELSE p.judet END;
 UPDATE app.properties SET title=trim(p_title),description=p_description,neighborhood=trim(p_neighborhood),exact_address=trim(p_exact_address),property_type=p_property_type,area_sqm=p_area_sqm,rooms=p_rooms,floor=p_floor,built_year=p_built_year,image_urls=coalesce(p_image_urls,'{}'),judet=j,lat=coalesce(p_lat,lat),lng=coalesce(p_lng,lng) WHERE id=p.id RETURNING * INTO p;
 IF p_sale_price_minor IS NOT NULL THEN INSERT INTO app.listings(property_id,owner_id,transaction_type,price_minor) VALUES(p.id,u,'sale',p_sale_price_minor) ON CONFLICT(property_id,transaction_type) DO UPDATE SET price_minor=excluded.price_minor; END IF;
 IF p_rent_price_minor IS NOT NULL THEN INSERT INTO app.listings(property_id,owner_id,transaction_type,price_minor) VALUES(p.id,u,'rent',p_rent_price_minor) ON CONFLICT(property_id,transaction_type) DO UPDATE SET price_minor=excluded.price_minor; END IF;
 PERFORM app.audit('property.updated',p.id); RETURN to_jsonb(p);
END $$;

CREATE OR REPLACE FUNCTION public.start_auction(p_listing_id uuid,p_mode text,p_access text,p_starts_at timestamptz,p_ends_at timestamptz,p_starting_price_minor bigint,p_min_increment_minor bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE u uuid:=app.require_user(); l app.listings; p app.properties; a app.auctions; t timestamptz; BEGIN
 SELECT * INTO l FROM app.listings WHERE id=p_listing_id; IF NOT FOUND OR l.owner_id<>u THEN RAISE EXCEPTION 'Owner required'; END IF;
 PERFORM app.lock_marketplace_user(u);
 SELECT * INTO p FROM app.properties WHERE id=l.property_id FOR UPDATE; IF p.owner_id<>u THEN RAISE EXCEPTION 'Owner required'; END IF;
 SELECT * INTO l FROM app.listings WHERE id=p_listing_id;
 PERFORM app.expire_property(p.id); t:=clock_timestamp();
 IF EXISTS(SELECT 1 FROM app.reservations WHERE property_id=p.id AND status IN ('requested','funded')) THEN RAISE EXCEPTION 'Property is reserved'; END IF;
 IF EXISTS(SELECT 1 FROM app.auctions WHERE property_id=p.id AND status IN ('scheduled','active')) THEN RAISE EXCEPTION 'Property already has an active auction'; END IF;
 IF l.status<>'published' THEN RAISE EXCEPTION 'Listing is closed'; END IF;
 IF p_mode IS NULL OR p_mode NOT IN ('ascending','sealed') OR p_access IS NULL OR p_access NOT IN ('public','invite') OR p_ends_at IS NULL OR p_starts_at IS NULL OR p_ends_at<=t OR p_ends_at<=p_starts_at OR p_ends_at>t+interval '90 days' OR p_min_increment_minor IS NULL OR p_min_increment_minor<=0 OR p_min_increment_minor>1000000000000 OR (p_starting_price_minor IS NOT NULL AND (p_starting_price_minor<=0 OR p_starting_price_minor>1000000000000)) THEN RAISE EXCEPTION 'Invalid auction parameters'; END IF;
 INSERT INTO app.auctions(property_id,listing_id,owner_id,mode,access,starts_at,ends_at,status,starting_price_minor,min_increment_minor) VALUES(p.id,l.id,u,p_mode,p_access,p_starts_at,p_ends_at,CASE WHEN p_starts_at>t THEN 'scheduled' ELSE 'active' END,p_starting_price_minor,p_min_increment_minor) RETURNING * INTO a;
 UPDATE app.listings SET auction_id=a.id WHERE id=l.id; PERFORM app.audit('auction.started',a.id); RETURN to_jsonb(a);
END $$;

CREATE OR REPLACE FUNCTION public.prepare_property_promo(
  p_property_id uuid,
  p_owner_id uuid,
  p_idempotency_key uuid,
  p_mode text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  p app.properties;
  r jsonb;
  payload jsonb;
  promo app.property_promos;
  existing app.property_promos;
  step_key uuid;
  step_digest text;
BEGIN
 step_digest:=md5(p_idempotency_key::text || ':prepare');
 step_key:=(
   substr(step_digest, 1, 8) || '-' || substr(step_digest, 9, 4) || '-' || substr(step_digest, 13, 4) || '-'
   || substr(step_digest, 17, 4) || '-' || substr(step_digest, 21, 12)
 )::uuid;
 IF p_mode NOT IN ('stripe_test','mock') THEN RAISE EXCEPTION 'Invalid promotion mode'; END IF;
 PERFORM app.lock_marketplace_user(p_owner_id);
 SELECT * INTO p FROM app.properties WHERE id=p_property_id FOR UPDATE;
 IF NOT FOUND OR p.owner_id<>p_owner_id THEN RAISE EXCEPTION 'Owner required'; END IF;
 PERFORM app.sweep_property_promos(p_property_id);
 payload:=jsonb_build_object('property',p_property_id,'mode',p_mode);
 r:=app.replay(p_owner_id,step_key,'promo_prepare',payload);
 IF r IS NOT NULL THEN RETURN r; END IF;
 SELECT * INTO existing FROM app.property_promos
 WHERE property_id=p.id AND status='pending' AND expires_at>clock_timestamp()
 ORDER BY created_at DESC LIMIT 1;
 IF FOUND THEN
  r:=jsonb_build_object('id',existing.id,'property_id',existing.property_id,'status',existing.status,'mode',existing.mode,'amount_minor',existing.amount_minor,'stripe_session_id',existing.stripe_session_id,'reused',true);
  PERFORM app.remember(p_owner_id,step_key,'promo_prepare',payload,r);
  RETURN r;
 END IF;
 IF EXISTS(SELECT 1 FROM app.property_promos WHERE property_id=p.id AND status='active' AND expires_at>clock_timestamp()) THEN
  RAISE EXCEPTION 'Promotion already active for this property';
 END IF;
 INSERT INTO app.property_promos(property_id,owner_id,amount_minor,status,mode,expires_at)
 VALUES(p.id,p_owner_id,1000,'pending',p_mode,clock_timestamp()+interval '35 minutes') RETURNING * INTO promo;
 r:=jsonb_build_object('id',promo.id,'property_id',promo.property_id,'status',promo.status,'mode',promo.mode,'amount_minor',promo.amount_minor,'reused',false);
 PERFORM app.remember(p_owner_id,step_key,'promo_prepare',payload,r);
 RETURN r;
END $$;