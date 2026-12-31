# Mobile, Academy and Rewards pilot

This is a simulation. The property pilot uses the existing website. Keep the main catalogue, five standard saved searches, free lessons and bidding independent of participation. The ledger has no cash conversion. No email, purchase, deposit, shipment, paid promotion or live bid is triggered by a reward.

## Environments

- An unconfigured loopback demo uses a process-local wallet that resets when the process restarts. Use synthetic data only. Open `/academy`, `/compare` or `/rewards`.
- A configured disposable loopback database requires migration `202612300056_rewards_pilot.sql`, the existing server-only service role configuration and server environment variable `REWARDS_SIMULATION=1`. The backend browser CI job sets this flag for its disposable test process only. Apply migrations through the existing database workflow. Do not mix local demo balances with configured data.
- The hosted pilot runs only on the dedicated staging project's protected primary deployment. Vercel labels that environment `production` for every project. In staging alone set `REWARDS_SIMULATION=1`, `REWARDS_STAGING_PROJECT_ID` to the verified staging project ID and `REWARDS_STAGING_SUPABASE_REF` to the verified staging database reference. Never set these in the live project. Deploy a tested commit after checking the existing APP_URL and database connection. Preserve deployment protection.
- The server checks the system project ID and primary domain, exact request host, same-origin request, configured application URL and staging database URL. The built Supabase client URL must match the runtime URL in both configured environments. Previews, aliases, missing bindings, mock backends on hosted sites and the live marketplace remain disabled. To stop the simulation set `REWARDS_SIMULATION=0` and redeploy staging. Browsing and free lessons remain available.
- The isolated CI lifecycle runs separately with one worker, real local Auth and a disposable MFA staff account. It checks the guest and approval flows, refunds and delivery. Never target a hosted service with this test.
- For staging acceptance, first verify preview ownership and source revision. Use the existing staging permissions for read-only inspection. Migration, provider configuration, test writes and any live activation have separate approval boundaries.

## Operations

1. Check the visitor wallet, compare distinct public listings, practise stopping at budget, then transfer to an empty browser. Test both code expiry and replay. Recovery codes belong to the learner. Avoid captures, analytics and logs containing credentials, codes or guest state.
2. Use a confirmed synthetic email account. Check the destination and deductions in the preview before merging. Changes of identity invalidate confirmation. Retain the source separately when declining. Test simultaneous confirmation and a lost transfer response.
3. Review daily activity by Bucharest date. A learner progresses through 40%, 30% and 20% education shares. New stages take effect immediately for badges and bonuses and the following day for the share. Only one day of education credit carries over. Pending seller and referral awards use their original allowance.
4. Use a separate verified staff account at AAL2 for approvals, pricing, budget, stock, family switches and future rules. Changes are audited. Catalogue edits apply on submission. A dated learning rule must begin on a future Romanian date. Never approve your own request.
5. The extra slot requires five saved searches and available global capacity. A profile frame, workshop and collectible are simulated digital entitlements. Promotion, voucher and gift requests start disabled. In a disposable simulation they can be enabled for held, delivered or refunded receipts. The per-family budget is a ceiling in test coins. It reserves the original cost across held and delivered receipts. Stock and budget return once on a failed delivery. A simulated promotion label appears in receipt history for seven days. The test voucher can be consumed once within 30 days of simulated delivery. Pilot support flags a receipt for staff review in the same internal queue without contacting anyone. Real partner codes, listing promotion, delivery, returns and cash budgets are outside this adapter.

## Stop and reconcile

Pause awards, claims or an individual family in the staff panel. Keep history and existing entitlements. For a general incident disable the server switch. Reconcile held receipt IDs against stock, committed totals and the staff queue before reopening. Never compensate by deleting the ledger or resubmitting a bid. Test restore on a separate disposable database and revisit consent, retention, support and fulfilment with the relevant owners before introducing live value.

## Verification

Run the repository unit, lint, type, build and database suites. SQL coverage includes grants, lost updates, deletion and reserved search capacity. Run `tests/e2e/rewards.spec.ts`, `academy.spec.ts` and `mobile-usability.spec.ts` with the main Playwright config for Chromium and `playwright.mobile.config.ts` for WebKit. Confirm the authenticated race in the configured CI job. Use a separate browser context per guest.

Test actual Android phones and tablets, iPhone and iPad separately. Check safe areas, a real keyboard, rotation and split view, TalkBack or VoiceOver, image picker failures, 360° consent, comparison return, sign-in and bid cancellation. Record browser emulation separately. Confirm Google and Apple callback readiness before enabling either provider. A simulation pass does not authorize rollout.
