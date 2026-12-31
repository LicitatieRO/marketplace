BEGIN;
SET LOCAL search_path = public, extensions;
SELECT no_plan();

SELECT ok(NOT has_table_privilege(r, 'app.reward_records', 'SELECT,INSERT,UPDATE,DELETE'),
          r || ' cannot read or modify the reward ledger')
FROM unnest(ARRAY['anon','authenticated']) r;
SELECT ok(NOT has_function_privilege('anon', rpc, 'EXECUTE')
          AND NOT has_function_privilege('authenticated', rpc, 'EXECUTE')
          AND has_function_privilege('service_role', rpc, 'EXECUTE'),
          'Only the backend can call ' || rpc)
FROM unnest(ARRAY['public.reward_record(text)', 'public.commit_reward_records(jsonb)',
                  'public.reward_owned_property(uuid,uuid)']) rpc;
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'app.reward_records'::regclass),
          'Reward records also enforce row level security');

SET LOCAL ROLE anon;
SELECT throws_ok($$SELECT public.reward_record('config')$$, '42501', NULL, 'Guest read denied');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT public.commit_reward_records('[{"key":"config","version":0,"value":{}}]')$$,
                 '42501', NULL, 'Browser cannot manufacture a receipt');
RESET ROLE;

-- Two claims see the same version. Both the write set and read-only preconditions
-- must agree before the wallet or stock is changed.
SELECT ok(public.commit_reward_records('[{"key":"test:stock","version":0,"value":1}]'), 'Initial stock');
SELECT ok(public.commit_reward_records('[
  {"key":"test:stock","version":1,"value":0},
  {"key":"test:first","version":0,"value":{"delivered":true}}
]'), 'First claim consumes the last item');
SELECT is(public.commit_reward_records('[
  {"key":"test:other","version":0,"value":{"delivered":true}},
  {"key":"test:stock","version":1,"value":0}
]'), false, 'Stale second claim rejected');
SELECT is(public.reward_record('test:other'), NULL::jsonb, 'Losing claim leaves no debit');
SELECT is(public.commit_reward_records('[
  {"key":"test:stock","version":1},
  {"key":"test:first","version":1,"value":null}
]'), false, 'Stale read-only precondition rejects the whole batch');
SELECT is(public.reward_record('test:first'), '{"version":1,"value":{"delivered":true}}'::jsonb,
          'Failed commit leaves first claim untouched');
SELECT is(public.reward_record('test:stock'), '{"version":2,"value":0}'::jsonb,
          'Exactly one stock decrement');
SELECT throws_ok($$SELECT public.commit_reward_records('[
  {"key":"test:stock","version":2,"value":1},
  {"key":"u:59595959-0000-4000-8000-000000000099","version":0,"value":{}}
]')$$, 'P0001', 'Unknown account', 'No wallet for missing profile');
SELECT is(public.reward_record('test:stock')->>'version', '2', 'Unknown profile rolls back the stock write');

-- A used code and an expired recovery record are eligible for bounded cleanup.
INSERT INTO app.reward_records(key,value,touched_at) VALUES
 ('g:test-expired','{}',now()-interval '91 days'),
 ('g:test-active','{}',now()-interval '89 days'),
 ('code:test-expired',jsonb_build_object('expires',now()),now()),
 ('code:test-active',jsonb_build_object('expires',now()+interval '1 minute'),now()),
 ('code:test-consumed','{}',now());
SELECT ok(public.commit_reward_records('[{"key":"code:test-consumed","version":1,"value":null}]'),
          'Invalidate code with original version');
SELECT is(public.reward_record('code:test-consumed'),NULL::jsonb,'Used code removed');
SELECT is(public.reward_record('code:test-expired'),NULL::jsonb,'Expired recovery code removed');
SELECT is(public.reward_record('g:test-expired'),NULL::jsonb,'Inactive guest removed');
SELECT ok(public.reward_record('code:test-active') IS NOT NULL AND public.reward_record('g:test-active') IS NOT NULL,
          'Cleanup preserves active guest records and codes');

INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
 ('59595959-0000-4000-8000-000000000001','reward-owner@example.test',now()),
 ('59595959-0000-4000-8000-000000000002','reward-other@example.test',now()),
 ('59595959-0000-4000-8000-000000000003','reward-deletion@example.test',now()),
 ('59595959-0000-4000-8000-000000000004','reward-new@example.test',now());
SELECT set_config('request.jwt.claims','{"sub":"59595959-0000-4000-8000-000000000001","role":"authenticated"}',true);
CREATE TEMP TABLE property_fixture AS
 SELECT (public.create_property('Rewards test home','Description','Cotroceni','Test address',
                                'apartment',70,3,2,2010,100000,NULL,'{}')->>'id')::uuid id;
SELECT ok(public.reward_owned_property(auth.uid(), id), 'Published property belongs to the seller')
FROM property_fixture;
SELECT is(public.reward_owned_property('59595959-0000-4000-8000-000000000002', id), false,
          'Other account cannot claim a seller reward') FROM property_fixture;
SELECT is(public.reward_owned_property(auth.uid(), gen_random_uuid()), false, 'Unknown property earns nothing');
UPDATE app.listings SET status='closed' WHERE property_id=(SELECT id FROM property_fixture);
SELECT is(public.reward_owned_property(auth.uid(), id),false,'Closed listing does not qualify') FROM property_fixture;

-- Isolate the shared queue and inventory inside this rollback-only fixture.
DELETE FROM app.reward_records WHERE key IN ('queue','config');
SELECT ok(public.commit_reward_records('[
 {"key":"u:59595959-0000-4000-8000-000000000003","version":0,"value":{"receipts":[
   {"item":"gift","status":"held","cost":20},{"item":"promo","status":"held"},
   {"item":"frame","status":"delivered"},{"item":"voucher","status":"refunded"}
 ]}},
 {"key":"invite:test-59","version":0,"value":{"owner":"u:59595959-0000-4000-8000-000000000003"}},
 {"key":"u:59595959-0000-4000-8000-000000000004","version":0,"value":{
   "invitedBy":"u:59595959-0000-4000-8000-000000000003","issued":true,"events":[]}},
 {"key":"config","version":0,"value":{"catalog":{
   "gift":{"stock":2,"committed":50},"promo":{"stock":0},"frame":{"stock":3},"voucher":{"stock":4}
 },"claims":true}},
 {"key":"queue","version":0,"value":{
   "reviews":[{"owner":"u:59595959-0000-4000-8000-000000000003"},
              {"owner":"u:59595959-0000-4000-8000-000000000004"}],
   "deliveries":[{"owner":"u:59595959-0000-4000-8000-000000000003","receipt":{"item":"gift"}},
                 {"owner":"u:59595959-0000-4000-8000-000000000004","receipt":{"item":"voucher"}},
                 {"owner":"u:59595959-0000-4000-8000-000000000003","receipt":{"item":"promo"}}]
 }}
]'), 'Create a sponsor with pending claims, an invitee, inventory and shared queues');
DELETE FROM auth.users WHERE id='59595959-0000-4000-8000-000000000003';
SELECT is(public.reward_record('u:59595959-0000-4000-8000-000000000003'), NULL::jsonb, 'Deletion removes wallet');
SELECT is(public.reward_record('invite:test-59'), NULL::jsonb, 'Deletion removes invitation');
SELECT is(public.reward_record('config'), '{"version":2,"value":{"catalog":{
 "gift":{"stock":3,"committed":30},"promo":{"stock":1},"frame":{"stock":3},"voucher":{"stock":4}
},"claims":true}}'::jsonb, 'Only held inventory returns, with one version increment');
SELECT is(public.reward_record('queue'), '{"version":2,"value":{
 "reviews":[{"owner":"u:59595959-0000-4000-8000-000000000004"}],
 "deliveries":[{"owner":"u:59595959-0000-4000-8000-000000000004","receipt":{"item":"voucher"}}]
}}'::jsonb, 'Queue cleanup drops all and only the deleted owner entries');
SELECT is(public.reward_record('u:59595959-0000-4000-8000-000000000004'),
 '{"version":2,"value":{"issued":true,"events":[]}}'::jsonb,
 'Invitee keeps progress and prior award marker without retaining a deleted sponsor');
SELECT is(public.commit_reward_records('[{"key":"queue","version":1,"value":{}}]'),false,
          'Stale queue write cannot restore deleted items');
SELECT is(public.commit_reward_records('[{"key":"config","version":1,"value":{}}]'),false,
          'Stale config write cannot overwrite replenished stock');
SELECT is(public.commit_reward_records('[
 {"key":"u:59595959-0000-4000-8000-000000000004","version":1,"value":{"invitedBy":"deleted"}}
]'),false,'Stale invitee cannot restore the old sponsor');

SELECT throws_ok($$SELECT public.commit_reward_records('[
 {"key":"u:59595959-0000-4000-8000-000000000001","version":0,"value":{"receipts":[{"item":"slot","status":"delivered"}]}}
]')$$, 'P0001','Five saved searches required','No slot charge before all five free searches are in use');
INSERT INTO app.saved_searches(user_id,name,filters)
 SELECT auth.uid(),'Original search',jsonb_build_object('min_rooms',i) FROM generate_series(1,5) i;
SELECT throws_ok($$SELECT public.save_saved_search('Sixth','{"min_rooms":6}')$$,
                 'P0001','Saved search limit reached','Five free searches stay the default');
SELECT ok(public.commit_reward_records('[
 {"key":"u:59595959-0000-4000-8000-000000000001","version":0,"value":{"receipts":[{"item":"slot","status":"held"}]}}
]'), 'A held receipt exists');
SELECT throws_ok($$SELECT public.save_saved_search('Sixth','{"min_rooms":6}')$$,
                 'P0001','Saved search limit reached','Held slot is not a delivered entitlement');

-- Reach 999 real filters. An unused sixth slot must count towards capacity
-- even before its owner creates the sixth filter.
INSERT INTO app.saved_searches(user_id,name,filters)
 SELECT '59595959-0000-4000-8000-000000000002','Second buyer',jsonb_build_object('min_rooms',i)
 FROM generate_series(1,5) i;
CREATE TEMP TABLE capacity_users AS SELECT gen_random_uuid() id FROM generate_series(1,200);
INSERT INTO auth.users(id,email,email_confirmed_at)
 SELECT id,'reward-cap-'||id||'@example.test',now() FROM capacity_users;
INSERT INTO app.saved_searches(user_id,name,filters)
 SELECT id,'Capacity',jsonb_build_object('min_rooms',n)
 FROM capacity_users CROSS JOIN generate_series(1,5) n
 ORDER BY id,n LIMIT (SELECT 999-count(*) FROM app.saved_searches);
SELECT ok(public.commit_reward_records('[
 {"key":"u:59595959-0000-4000-8000-000000000001","version":1,"value":{"receipts":[{"item":"slot","status":"delivered"}]}}
]'), 'First buyer reserves the final slot');
SELECT throws_ok($$SELECT public.commit_reward_records('[
 {"key":"u:59595959-0000-4000-8000-000000000002","version":0,"value":{"receipts":[{"item":"slot","status":"delivered"}]}}
]')$$, 'P0001','Saved search capacity reached','No second charge for the same final slot');
SELECT is(public.reward_record('u:59595959-0000-4000-8000-000000000002'),NULL::jsonb,
          'Failed reservation does not debit another wallet');
SELECT throws_ok($$INSERT INTO app.saved_searches(user_id,name,filters)
 VALUES ('59595959-0000-4000-8000-000000000004','Extra','{}')$$,
 'P0001','Saved search capacity reached','Ordinary inserts respect the reservation');
SELECT lives_ok($$SELECT public.save_saved_search('Sixth','{"min_rooms":6}')$$,
                'Buyer can use their reserved search');
SELECT is(jsonb_array_length(public.get_saved_searches()), 6, 'The six owner filters survive delivery');
SELECT is((SELECT count(*)::integer FROM app.saved_searches), 1000, 'No capacity overflow');
SELECT lives_ok($$SELECT public.save_saved_search('Renamed','{"min_rooms":6}')$$,
                'Replay of an existing filter stays possible at capacity');
DELETE FROM app.saved_searches WHERE user_id IN (SELECT id FROM capacity_users);
SELECT throws_ok($$SELECT public.save_saved_search('Seventh','{"min_rooms":7}')$$,
 'P0001','Saved search limit reached','Even with spare global capacity, no seventh filter');
SELECT * FROM finish();
ROLLBACK;
