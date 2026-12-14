import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

type RpcPayload = {
  p_user_id: string;
  p_factor_id: string;
  p_client_ip: string;
  p_operation: string;
};

const rpcCalls: RpcPayload[] = [];
let attemptCount = 0;

vi.mock('@/lib/config', () => ({
  supabaseConfig: () => ({ url: 'http://127.0.0.1:54321', key: 'service' }),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: (_name: string, params: RpcPayload) => {
      rpcCalls.push(params);
      if (params.p_operation === 'attempt') {
        if (attemptCount >= 5) {
          return Promise.resolve({ data: { allowed: false }, error: null });
        }
        attemptCount += 1;
        return Promise.resolve({ data: { allowed: true }, error: null });
      }
      if (params.p_operation === 'reset') {
        attemptCount = 0;
        return Promise.resolve({ data: { allowed: true }, error: null });
      }
      return Promise.resolve({ data: { allowed: true }, error: null });
    },
  }),
}));

const baseEnv = { ...process.env };

beforeEach(() => {
  process.env.SUPABASE_SECRET_KEY = 'test-service-key';
});

afterEach(() => {
  process.env = { ...baseEnv };
  rpcCalls.length = 0;
  attemptCount = 0;
  vi.resetModules();
});

describe('mfa verify rate limit helpers', () => {
  it('reserves attempts via attempt RPC using auth user id', async () => {
    const { mfaVerifyReserveAttempt } = await import('@/lib/server/mfa-verify-rate-limit');
    const uid = '10000000-0000-4000-8000-000000000001';
    const fid = '20000000-0000-4000-8000-000000000002';
    await expect(mfaVerifyReserveAttempt(uid, fid, '203.0.113.1')).resolves.toBe('allowed');
    for (let i = 0; i < 4; i += 1) {
      await expect(mfaVerifyReserveAttempt(uid, fid, '203.0.113.1')).resolves.toBe('allowed');
    }
    await expect(mfaVerifyReserveAttempt(uid, fid, '203.0.113.1')).resolves.toBe('denied');
    expect(rpcCalls.every((c) => c.p_operation === 'attempt')).toBe(true);
    expect(rpcCalls[0]?.p_user_id).toBe(uid);
  });

  it('does not fail closed when client IP is unparseable (RPC still allowed)', async () => {
    const { mfaVerifyReserveAttempt } = await import('@/lib/server/mfa-verify-rate-limit');
    await expect(
      mfaVerifyReserveAttempt(
        '10000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000002',
        'not-a-valid-ip',
      ),
    ).resolves.toBe('allowed');
    expect(rpcCalls.at(-1)?.p_client_ip).toBe('');
  });

  it('buckets rotating IPv6 addresses in the same /64 into one MFA IP argument', async () => {
    const { mfaVerifyReserveAttempt } = await import('@/lib/server/mfa-verify-rate-limit');
    const uid = '10000000-0000-4000-8000-000000000003';
    const fid = '20000000-0000-4000-8000-000000000004';
    await mfaVerifyReserveAttempt(uid, fid, '2001:db8:85a3:0:8a2e:1111:2222:3333');
    await mfaVerifyReserveAttempt(uid, fid, '2001:db8:85a3:0:8a2e:4444:5555:6666');
    const ips = rpcCalls.map((c) => c.p_client_ip).filter(Boolean);
    expect(new Set(ips).size).toBe(1);
    expect(ips[0]).toBe('2001:db8:85a3::');
  });

  it('sends distinct MFA IP buckets for different IPv6 /64 prefixes', async () => {
    const { mfaVerifyReserveAttempt } = await import('@/lib/server/mfa-verify-rate-limit');
    await mfaVerifyReserveAttempt(
      '10000000-0000-4000-8000-000000000005',
      '20000000-0000-4000-8000-000000000006',
      '2001:db8:85a3:0::1',
    );
    await mfaVerifyReserveAttempt(
      '10000000-0000-4000-8000-000000000005',
      '20000000-0000-4000-8000-000000000006',
      '2001:db8:85a3:1::1',
    );
    const ips = rpcCalls.map((c) => c.p_client_ip);
    expect(new Set(ips)).toEqual(new Set(['2001:db8:85a3::', '2001:db8:85a3:1::']));
  });

  it('still applies factor limit when client IP is absent', async () => {
    const { mfaVerifyReserveAttempt } = await import('@/lib/server/mfa-verify-rate-limit');
    await expect(
      mfaVerifyReserveAttempt(
        '10000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000002',
        null,
      ),
    ).resolves.toBe('allowed');
    expect(rpcCalls.at(-1)?.p_client_ip).toBe('');
  });

  it('passes bucketed client IP on reset after successful verify', async () => {
    const { mfaVerifyResetOnSuccess } = await import('@/lib/server/mfa-verify-rate-limit');
    const uid = '10000000-0000-4000-8000-000000000007';
    const fid = '20000000-0000-4000-8000-000000000008';
    await mfaVerifyResetOnSuccess(uid, fid, '203.0.113.10');
    const resetCall = rpcCalls.find((c) => c.p_operation === 'reset');
    expect(resetCall?.p_user_id).toBe(uid);
    expect(resetCall?.p_factor_id).toBe(fid);
    expect(resetCall?.p_client_ip).toBe('203.0.113.10');
  });

  it('sends empty client IP on reset when IP was not tracked', async () => {
    const { mfaVerifyResetOnSuccess } = await import('@/lib/server/mfa-verify-rate-limit');
    await mfaVerifyResetOnSuccess(
      '10000000-0000-4000-8000-000000000009',
      '20000000-0000-4000-8000-00000000000a',
      null,
    );
    const resetCall = rpcCalls.find((c) => c.p_operation === 'reset');
    expect(resetCall?.p_client_ip).toBe('');
  });

  it('fails closed when SUPABASE_SECRET_KEY is missing', async () => {
    delete process.env.SUPABASE_SECRET_KEY;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { mfaVerifyReserveAttempt } = await import('@/lib/server/mfa-verify-rate-limit');
    await expect(
      mfaVerifyReserveAttempt(
        '10000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000002',
        '203.0.113.1',
      ),
    ).resolves.toBe('unavailable');
    expect(errorSpy).toHaveBeenCalledOnce();
    expect(errorSpy).toHaveBeenCalledWith(
      'MFA verify rate limit unavailable: SUPABASE_SECRET_KEY is not configured.',
    );
    errorSpy.mockRestore();
  });
});
