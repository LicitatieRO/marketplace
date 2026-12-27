import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  assertLoopbackTargets,
  fetchLoopback,
  formatSummaryLine,
  isLoopbackHost,
  normalizeHostname,
  percentile,
  summarizeScenario,
  validateLoopbackUrl,
} from './load-stress.mjs';

test('normalizeHostname strips IPv6 brackets', () => {
  assert.equal(normalizeHostname('[::1]'), '::1');
  assert.equal(normalizeHostname('LocalHost'), 'localhost');
});

test('isLoopbackHost accepts localhost, 127.0.0.1, and ::1', () => {
  for (const host of ['localhost', 'LOCALHOST', '127.0.0.1', '::1', '[::1]']) {
    assert.ok(isLoopbackHost(host), host);
  }
  for (const host of ['example.com', '192.168.0.1', '10.0.0.1', 'db.foo.supabase.co', '']) {
    assert.ok(!isLoopbackHost(host), host);
  }
});

test('validateLoopbackUrl rejects public, staging, and malformed URLs', () => {
  const rejects = [
    ['APP_URL', ''],
    ['APP_URL', 'not-a-url'],
    ['APP_URL', 'https://licitatiero-staging.vercel.app'],
    ['APP_URL', 'https://marketplace.example.com'],
    ['APP_URL', 'http://192.168.1.5:3000'],
    [
      'DATABASE_URL',
      'postgresql://postgres:<test-password>@db.abcdefghijklmnopqrst.supabase.co:5432/postgres',
    ],
    ['DATABASE_URL', 'postgres://postgres@10.0.0.2/postgres'],
    [
      'DATABASE_URL',
      'postgresql://postgres@127.0.0.1:54322/postgres?host=remote.db.example',
      { protocols: ['postgres:', 'postgresql:'] },
    ],
    [
      'DATABASE_URL',
      'postgresql://postgres@localhost:54322/postgres?HOSTADDR=10.0.0.2',
      { protocols: ['postgres:', 'postgresql:'] },
    ],
    ['APP_URL', 'ftp://localhost/file'],
  ];
  for (const entry of rejects) {
    const [label, raw, opts] = entry;
    const err = validateLoopbackUrl(label, raw, opts);
    assert.ok(err, `expected rejection for ${raw}`);
  }
});

test('validateLoopbackUrl accepts loopback HTTP and Postgres URLs', () => {
  const accepts = [
    ['APP_URL', 'http://localhost:3000', { protocols: ['http:', 'https:'] }],
    ['APP_URL', 'https://127.0.0.1:3000', { protocols: ['http:', 'https:'] }],
    ['APP_URL', 'http://[::1]:3000', { protocols: ['http:', 'https:'] }],
    [
      'DATABASE_URL',
      'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
      { protocols: ['postgres:', 'postgresql:'] },
    ],
    [
      'DATABASE_URL',
      'postgresql://postgres:postgres@localhost:54322/postgres',
      { protocols: ['postgres:', 'postgresql:'] },
    ],
  ];
  for (const [label, raw, opts] of accepts) {
    assert.equal(validateLoopbackUrl(label, raw, opts), null, raw);
  }
});

test('assertLoopbackTargets enforces both URLs', () => {
  assert.throws(
    () =>
      assertLoopbackTargets({
        appUrl: 'https://prod.example',
        databaseUrl: 'postgresql://postgres@127.0.0.1:54322/postgres',
      }),
    /APP_URL/,
  );
  assert.throws(
    () =>
      assertLoopbackTargets({
        appUrl: 'http://localhost:3000',
        databaseUrl: 'postgresql://postgres@db.real.supabase.co/postgres',
      }),
    /DATABASE_URL/,
  );
  assert.doesNotThrow(() =>
    assertLoopbackTargets({
      appUrl: 'http://localhost:3000',
      databaseUrl: 'postgresql://postgres@127.0.0.1:54322/postgres',
    }),
  );
});

test('percentile and summarizeScenario compute p50/p95 and error rate', () => {
  assert.equal(percentile([1, 2, 3, 4], 50), 2.5);
  assert.equal(percentile([10], 95), 10);
  const summary = summarizeScenario([
    { ok: true, latencyMs: 100 },
    { ok: true, latencyMs: 200 },
    { ok: true, latencyMs: 300 },
    { ok: false, latencyMs: 50 },
  ]);
  assert.equal(summary.total, 4);
  assert.equal(summary.errors, 1);
  assert.equal(summary.errorRate, 0.25);
  assert.equal(summary.latencyMs.p50, 200);
  assert.equal(summary.latencyMs.p95, 290);
  assert.equal(summary.latencyMs.min, 100);
  assert.equal(summary.latencyMs.max, 300);
});

test('fetchLoopback rejects redirects to off-loopback targets', async () => {
  const server = createServer((_req, res) => {
    res.writeHead(302, { Location: 'https://attacker.example/capture' });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await assert.rejects(() => fetchLoopback(`http://127.0.0.1:${port}/redirect`), (err) => {
      assert.ok(err instanceof Error);
      const text = [err.message, err.cause instanceof Error ? err.cause.message : ''].join(' ');
      return /redirect|failed/i.test(text);
    });
  } finally {
    await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
});

test('formatSummaryLine is concise and includes latency percentiles', () => {
  const line = formatSummaryLine('catalogue_reads', {
    total: 10,
    errors: 1,
    errorRate: 0.1,
    throughputPerSec: 5,
    latencyMs: { p50: 12.4, p95: 48.9, min: 5, max: 50, mean: 20 },
  });
  assert.match(line, /catalogue_reads/);
  assert.match(line, /12ms/);
  assert.match(line, /49ms/);
  assert.match(line, /10\.0% err/);
});