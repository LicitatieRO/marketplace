# Local synthetic load and concurrency stress

Opt-in harness for the **500+ WAU** planning scenarios in [ARD](../ard.md). It exercises concurrent `place_bid` bursts (directly against local Postgres RPCs), public catalogue reads, and authenticated workspace reads against a **loopback-only** app and database.

This tool is **not** part of default CI. It must never be pointed at staging, production, or hosted Supabase URLs.

## Prerequisites

1. Local Supabase (`npm run db:start` or `npm run local:stack`).
2. Local Next.js app (`npm run dev` or `npm start` with `.env.local`).
3. Test accounts and `E2E_PASSWORD` via `npm run local:env`.

Set loopback targets only, for example:

```sh
export APP_URL=http://127.0.0.1:3000
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres
# E2E_PASSWORD is written to .env.local by local:env
set -a && source .env.local && set +a
```

The script **exits non-zero** if `APP_URL` or `DATABASE_URL` is missing or is not `localhost`, `127.0.0.1`, or `::1`.

## Run

```sh
node --test scripts/load-stress.test.mjs
node scripts/load-stress.mjs --duration 30
```

Optional flags:

| Flag | Default | Meaning |
| --- | ---: | --- |
| `--duration` | 30 | Wall-clock seconds per run (minimum 5) |
| `--http-concurrency` | 6 | Parallel catalogue/workspace HTTP workers |
| `--bid-burst-size` | 10 | Concurrent `place_bid` calls per burst |
| `--output` | `.load-stress/latest-metrics.json` | Metrics file (gitignored) |

## Reading the output

The script prints a short summary:

- **p50 / p95** — latency percentiles per scenario (milliseconds).
- **error %** — failed HTTP responses or rejected bid RPCs in that scenario.
- **req/s** — total requests divided by measured window (approximate throughput).
- **postgres locks** — snapshots from `pg_stat_activity` during bid bursts (`wait_event_type = 'Lock'`). Useful as a *local* contention signal, not a hosted SLA.

The JSON file under `.load-stress/` repeats the same fields with timestamps, configuration, and the disclaimer below.

### What this does **not** prove

Local measurements on a single machine, seed-sized inventory, and loopback networking **do not** represent production capacity, Vercel/Supabase limits, CDN hit ratios, or hot-property behaviour at scale. **Do not** use this output to auto-justify paid plan upgrades or to skip measured SLO work described in ARD. Treat results as regression signals and input to further profiling, not as allowance numbers.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Refused URL / exit 1 at start | Non-loopback `APP_URL` or `DATABASE_URL` |
| Login / workspace failures | App down or `E2E_PASSWORD` not loaded |
| Database fixture failed | Supabase not running or migrations not applied |
| Very high bid error rate | Expected for equal ascending bids in a burst; check p95 and lock waits instead of success count |

## Related

- [`scripts/test-concurrency.mjs`](../../scripts/test-concurrency.mjs) — correctness-focused concurrency checks (also loopback-only).
- [ARD capacity assumptions](../ard.md) — explicit 500+ / 10k WAU planning table.