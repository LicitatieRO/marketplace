/**
 * Opt-in local-only synthetic load harness (ARD 500+ WAU planning).
 * Refuses non-loopback APP_URL / DATABASE_URL. Not for CI or hosted targets.
 */
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..');

export function normalizeHostname(hostname) {
  if (typeof hostname !== 'string' || !hostname) return '';
  const lower = hostname.toLowerCase();
  if (lower.startsWith('[') && lower.endsWith(']')) return lower.slice(1, -1);
  return lower;
}

/** @param {string} hostname */
export function isLoopbackHost(hostname) {
  const h = normalizeHostname(hostname);
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

/**
 * @param {string} label
 * @param {string} raw
 * @param {{ protocols?: string[] }} [opts]
 * @returns {string | null} error message, or null when allowed
 */
export function validateLoopbackUrl(label, raw, opts = {}) {
  const protocols = opts.protocols ?? ['http:', 'https:', 'postgres:', 'postgresql:'];
  if (raw == null || typeof raw !== 'string' || !raw.trim()) return `${label} is required`;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return `${label} is not a valid URL`;
  }
  if (!protocols.includes(url.protocol)) {
    return `${label} must use one of ${protocols.join(', ')} (got ${url.protocol})`;
  }
  if (!isLoopbackHost(url.hostname)) {
    return `${label} must target loopback localhost, 127.0.0.1, or ::1 (got ${url.hostname})`;
  }
  if (url.protocol === 'postgres:' || url.protocol === 'postgresql:') {
    for (const key of url.searchParams.keys()) {
      const lower = key.toLowerCase();
      if (lower === 'host' || lower === 'hostaddr') {
        return `${label} must not include ${key} query parameter (overrides connection host)`;
      }
    }
  }
  return null;
}

export function assertLoopbackTargets({ appUrl, databaseUrl }) {
  const appErr = validateLoopbackUrl('APP_URL', appUrl, { protocols: ['http:', 'https:'] });
  if (appErr) throw new Error(appErr);
  const dbErr = validateLoopbackUrl('DATABASE_URL', databaseUrl, {
    protocols: ['postgres:', 'postgresql:'],
  });
  if (dbErr) throw new Error(dbErr);
}

/**
 * @param {number[]} sortedAsc
 * @param {number} p 0–100
 */
export function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return null;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const rank = (p / 100) * (sortedAsc.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sortedAsc[low];
  const weight = rank - low;
  return sortedAsc[low] * (1 - weight) + sortedAsc[high] * weight;
}

/**
 * @param {{ ok: boolean, latencyMs: number }[]} samples
 */
export function summarizeScenario(samples) {
  const total = samples.length;
  const errors = samples.filter((s) => !s.ok).length;
  const latencies = samples.filter((s) => s.ok).map((s) => s.latencyMs).sort((a, b) => a - b);
  const durationMs = latencies.reduce((a, b) => a + b, 0);
  return {
    total,
    errors,
    errorRate: total ? errors / total : 0,
    throughputPerSec: null,
    latencyMs: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      min: latencies.length ? latencies[0] : null,
      max: latencies.length ? latencies[latencies.length - 1] : null,
      mean: latencies.length ? durationMs / latencies.length : null,
    },
  };
}

/** @param {Record<string, ReturnType<summarizeScenario>>} scenarios */
export function attachThroughput(scenarios, windowSeconds) {
  if (!windowSeconds || windowSeconds <= 0) return scenarios;
  const out = { ...scenarios };
  for (const [key, value] of Object.entries(out)) {
    out[key] = {
      ...value,
      throughputPerSec: value.total / windowSeconds,
    };
  }
  return out;
}

export function formatSummaryLine(name, scenario) {
  const p50 = scenario.latencyMs.p50;
  const p95 = scenario.latencyMs.p95;
  const p50s = p50 == null ? 'n/a' : `${Math.round(p50)}ms`;
  const p95s = p95 == null ? 'n/a' : `${Math.round(p95)}ms`;
  const tput =
    scenario.throughputPerSec == null ? '' : ` · ${scenario.throughputPerSec.toFixed(1)} req/s`;
  const errPct = (scenario.errorRate * 100).toFixed(1);
  return `${name}: ${scenario.total} reqs, ${errPct}% err, p50 ${p50s}, p95 ${p95s}${tput}`;
}

/** @param {string | URL} input @param {RequestInit} [init] */
export function fetchLoopback(input, init = {}) {
  return fetch(input, { ...init, redirect: 'error' });
}

async function loginSession(appUrl, email, password) {
  const started = performance.now();
  const response = await fetchLoopback(new URL('/api/auth', appUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: appUrl.replace(/\/$/, '') },
    body: JSON.stringify({ action: 'login', email, password }),
  });
  const latencyMs = performance.now() - started;
  if (!response.ok) {
    return { ok: false, latencyMs, cookie: null };
  }
  const cookies = response.headers.getSetCookie?.() ?? [];
  const cookie = cookies.map((c) => c.split(';')[0]).join('; ');
  return { ok: Boolean(cookie), latencyMs, cookie };
}

async function httpGet(appUrl, path, cookie) {
  const started = performance.now();
  try {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    const response = await fetchLoopback(new URL(path, appUrl), { headers });
    const latencyMs = performance.now() - started;
    return { ok: response.ok, latencyMs, status: response.status };
  } catch {
    return { ok: false, latencyMs: performance.now() - started, status: 0 };
  }
}

function parseArgs(argv) {
  const options = {
    durationSeconds: 30,
    httpConcurrency: 6,
    bidBurstSize: 10,
    bidBurstEverySeconds: 8,
    outputPath: join(repoRoot, '.load-stress', 'latest-metrics.json'),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--duration' && argv[i + 1]) {
      options.durationSeconds = Number(argv[++i]);
      continue;
    }
    if (arg === '--http-concurrency' && argv[i + 1]) {
      options.httpConcurrency = Number(argv[++i]);
      continue;
    }
    if (arg === '--bid-burst-size' && argv[i + 1]) {
      options.bidBurstSize = Number(argv[++i]);
      continue;
    }
    if (arg === '--output' && argv[i + 1]) {
      options.outputPath = argv[++i];
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    throw new Error(
      `Unknown argument: ${arg}. Usage: node scripts/load-stress.mjs [--duration SECONDS] [--http-concurrency N] [--bid-burst-size N] [--output PATH]`,
    );
  }
  if (!Number.isFinite(options.durationSeconds) || options.durationSeconds < 5) {
    throw new Error('--duration must be a number ≥ 5');
  }
  return options;
}

async function sampleLockWaits(pool) {
  const r = await pool.query(`
    SELECT
      count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS lock_wait_sessions,
      count(*) FILTER (WHERE wait_event_type = 'Lock' AND wait_event = 'transactionid')::int AS txn_lock_waits,
      coalesce(max(extract(epoch FROM (clock_timestamp() - state_change)) * 1000)
        FILTER (WHERE wait_event_type = 'Lock'), 0)::float AS max_lock_wait_ms
    FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid()
  `);
  return r.rows[0];
}

async function ensureBidFixture(pool) {
  const owner = '11111111-1111-4111-8111-111111111111';
  const buyer = '22222222-2222-4222-8222-222222222222';
  const marker = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ sub: owner, role: 'authenticated' }),
    ]);
    await client.query('SET LOCAL ROLE authenticated');
    const prop = await client.query(
      `SELECT public.create_property($1,'Load-stress fixture','Synthetic','Cotroceni',$2,'apartment',55,2,1,2010,5000000,40000,'{}') j`,
      [`Load stress ${marker}`, `private-load-stress-${marker}`],
    );
    const propertyId = prop.rows[0].j.id;
    const listings = await client.query(
      'SELECT id FROM app.listings WHERE property_id=$1 AND transaction_type=$2',
      [propertyId, 'sale'],
    );
    const listingId = listings.rows[0].id;
    const auction = await client.query(
      `SELECT public.start_auction($1,'ascending','public',clock_timestamp()-interval '1 second',clock_timestamp()+interval '2 hours',1000,100) j`,
      [listingId],
    );
    await client.query('COMMIT');
    return {
      propertyId,
      auctionId: auction.rows[0].j.id,
      buyer,
      marker,
    };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

async function cleanupBidFixture(pool, propertyId) {
  await pool.query('DELETE FROM app.bids WHERE auction_id IN (SELECT id FROM app.auctions WHERE property_id=$1)', [
    propertyId,
  ]);
  await pool.query('UPDATE app.listings SET auction_id=NULL WHERE property_id=$1', [propertyId]);
  await pool.query('DELETE FROM app.auctions WHERE property_id=$1', [propertyId]);
  await pool.query('DELETE FROM app.listings WHERE property_id=$1', [propertyId]);
  await pool.query('DELETE FROM app.properties WHERE id=$1', [propertyId]);
}

async function placeBidAs(pool, actor, auctionId, amountMinor, idempotencyKey) {
  const client = await pool.connect();
  const started = performance.now();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ sub: actor, role: 'authenticated' }),
    ]);
    await client.query('SET LOCAL ROLE authenticated');
    await client.query('SELECT public.place_bid($1,$2,$3)', [auctionId, amountMinor, idempotencyKey]);
    await client.query('COMMIT');
    return { ok: true, latencyMs: performance.now() - started };
  } catch {
    await client.query('ROLLBACK');
    return { ok: false, latencyMs: performance.now() - started };
  } finally {
    client.release();
  }
}

async function runBidBursts(pool, fixture, burstSize, deadline, samples, lockSnapshots) {
  let amount = 1000;
  while (Date.now() < deadline) {
    amount += 100;
    const burst = Array.from({ length: burstSize }, (_, i) =>
      placeBidAs(
        pool,
        fixture.buyer,
        fixture.auctionId,
        amount + i,
        randomUUID(),
      ),
    );
    const lockBefore = await sampleLockWaits(pool);
    const results = await Promise.all(burst);
    const lockAfter = await sampleLockWaits(pool);
    samples.push(...results);
    lockSnapshots.push({
      at: new Date().toISOString(),
      before: lockBefore,
      after: lockAfter,
    });
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function runHttpWorkers(worker, concurrency, deadline, samples) {
  async function loop() {
    while (Date.now() < deadline) {
      samples.push(await worker());
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => loop()));
}

export async function runLoadStress(env, options) {
  assertLoopbackTargets({ appUrl: env.appUrl, databaseUrl: env.databaseUrl });
  const startedAt = new Date();
  const deadline = startedAt.getTime() + options.durationSeconds * 1000;

  const catalogueSamples = [];
  const workspaceSamples = [];
  const bidSamples = [];
  const lockSnapshots = [];

  const password = env.e2ePassword;
  if (!password) throw new Error('E2E_PASSWORD is required for workspace reads (see npm run local:env)');

  const login = await loginSession(env.appUrl, env.workspaceEmail ?? 'buyer@licitatiero.local', password);
  if (!login.ok || !login.cookie) {
    throw new Error('Could not authenticate against local APP_URL; start the app and run local:env first');
  }

  const pool = new pg.Pool({ connectionString: env.databaseUrl, max: Math.min(24, options.httpConcurrency + 8) });
  let fixture;
  try {
    fixture = await ensureBidFixture(pool);
  } catch (e) {
    await pool.end();
    throw new Error(`Database fixture failed (is local Supabase up?): ${e instanceof Error ? e.message : e}`);
  }

  const httpDeadline = deadline;
  await Promise.all([
    runHttpWorkers(() => httpGet(env.appUrl, '/api/catalogue', null), options.httpConcurrency, httpDeadline, catalogueSamples),
    runHttpWorkers(
      () => httpGet(env.appUrl, '/api/workspace', login.cookie),
      Math.max(2, Math.floor(options.httpConcurrency * 0.6)),
      httpDeadline,
      workspaceSamples,
    ),
    runBidBursts(pool, fixture, options.bidBurstSize, httpDeadline, bidSamples, lockSnapshots),
  ]);

  await cleanupBidFixture(pool, fixture.propertyId);
  await pool.end();

  const endedAt = new Date();
  const windowSeconds = (endedAt.getTime() - startedAt.getTime()) / 1000;
  const scenarios = attachThroughput(
    {
      catalogue_reads: summarizeScenario(catalogueSamples),
      workspace_reads: summarizeScenario(workspaceSamples),
      place_bid_bursts: summarizeScenario(bidSamples),
    },
    windowSeconds,
  );

  const lockWaits = lockSnapshots.flatMap((s) => [
    Number(s.before?.lock_wait_sessions ?? 0),
    Number(s.after?.lock_wait_sessions ?? 0),
  ]);
  const maxLockWaitMs = Math.max(
    0,
    ...lockSnapshots.map((s) => Number(s.after?.max_lock_wait_ms ?? s.before?.max_lock_wait_ms ?? 0)),
  );

  return {
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    windowSeconds,
    targets: {
      appUrl: env.appUrl,
      databaseHost: normalizeHostname(new URL(env.databaseUrl).hostname),
    },
    config: {
      durationSeconds: options.durationSeconds,
      httpConcurrency: options.httpConcurrency,
      bidBurstSize: options.bidBurstSize,
    },
    scenarios,
    postgres: {
      lockWaitSamples: lockSnapshots.length,
      maxConcurrentLockWaitsObserved: lockWaits.length ? Math.max(...lockWaits) : 0,
      maxLockWaitMsObserved: maxLockWaitMs,
    },
    disclaimer:
      'Local synthetic measurements only; do not use to justify production capacity or paid upgrades.',
  };
}

function printHelp() {
  console.log(`Local-only load stress (loopback APP_URL and DATABASE_URL only).

Usage:
  node scripts/load-stress.mjs [--duration 30] [--http-concurrency 6] [--bid-burst-size 10] [--output .load-stress/latest-metrics.json]

Requires: local Next app, local Supabase, E2E_PASSWORD in the environment (.env.local via local:env).
`);
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    printHelp();
    return 0;
  }

  const appUrl = process.env.APP_URL ?? 'http://127.0.0.1:3000';
  const databaseUrl =
    process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

  try {
    assertLoopbackTargets({ appUrl, databaseUrl });
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    return 1;
  }

  const report = await runLoadStress(
    {
      appUrl,
      databaseUrl,
      e2ePassword: process.env.E2E_PASSWORD,
      workspaceEmail: process.env.E2E_BUYER_EMAIL,
    },
    options,
  );

  await mkdir(dirname(options.outputPath), { recursive: true });
  await writeFile(options.outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });

  console.log('Load-stress complete (local only).');
  console.log(formatSummaryLine('catalogue_reads', report.scenarios.catalogue_reads));
  console.log(formatSummaryLine('workspace_reads', report.scenarios.workspace_reads));
  console.log(formatSummaryLine('place_bid_bursts', report.scenarios.place_bid_bursts));
  console.log(
    `postgres locks: max concurrent lock waits ${report.postgres.maxConcurrentLockWaitsObserved}, max wait ~${Math.round(report.postgres.maxLockWaitMsObserved)}ms`,
  );
  console.log(`metrics: ${options.outputPath}`);
  console.log(report.disclaimer);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    },
  );
}