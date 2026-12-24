import { describe, expect, it, vi } from 'vitest';
import { createPromoCheckoutSession, retrievePromoCheckoutSession } from '@/lib/payments/checkout';
import { PROMO_CHECKOUT_SESSION_MINUTES, promoCheckoutExpiresAtUnix } from '@/lib/payments/constants';

const { create, retrieve } = vi.hoisted(() => ({ create: vi.fn(), retrieve: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/server/stripe', () => ({
  getStripeClient: () => ({ checkout: { sessions: { create, retrieve } } }),
  paymentsCheckoutMode: () => 'stripe_test',
}));

describe('promoCheckoutExpiresAtUnix', () => {
  it('sets Checkout expiry to now plus 31 minutes', () => {
    const now = 1_700_000_000_000;
    expect(promoCheckoutExpiresAtUnix(now)).toBe(
      Math.floor(now / 1000) + PROMO_CHECKOUT_SESSION_MINUTES * 60,
    );
  });
});

it('keeps the previous Stripe request version for new and reused promo sessions', async () => {
  const session = { id: 'cs_test_fixture', livemode: false, url: 'https://checkout.example.invalid/session' };
  create.mockResolvedValue(session);
  retrieve.mockResolvedValue(session);

  await expect(createPromoCheckoutSession({
    requestHost: 'marketplace.example.invalid',
    origin: 'https://marketplace.example.invalid',
    propertyId: 'fixture-property',
    promoId: 'fixture-promo',
  })).resolves.toEqual({ url: session.url, sessionId: session.id });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ mode: 'payment', allowed_payment_method_types: ['card'] }),
    { apiVersion: '2026-11-18.endive', idempotencyKey: 'fixture-promo' },
  );
  await expect(retrievePromoCheckoutSession(session.id)).resolves.toEqual(session);
  expect(retrieve).toHaveBeenCalledWith(session.id, {}, { apiVersion: '2026-11-18.endive' });
});
