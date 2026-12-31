import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/rewards/route";
import type { RewardState } from "@/lib/reward-catalog";

// Exercise the complete route and the process-local transactional adapter.
// Only identity and external evidence are synthetic. No network or browser.
type Identity = {
  id?: string;
  staff?: boolean;
  mfa?: boolean;
  unconfirmed?: boolean;
  label?: string;
};
const session = new AsyncLocalStorage<Identity>();
const origin = "http://127.0.0.1:3000";
const now = "2026-03-28T15:00:00.000Z";
const daily = { action: "earn", kind: "checkin", key: "daily" };
const listing = randomUUID();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/auth", () => ({
  async getViewer() {
    const who = session.getStore()!;
    return who.id
      ? {
          id: who.id,
          display_name: who.label || "Test",
          is_staff: who.staff,
          aal: who.mfa ? "aal2" : "aal1",
        }
      : null;
  },
  async requireSignedInUser() {
    const who = session.getStore()!;
    return {
      user: {
        id: who.id,
        email_confirmed_at: who.unconfirmed ? undefined : now,
        created_at: now,
      },
      db: { rpc: async () => ({ data: [{ id: "fixture" }] }) },
    };
  },
}));
vi.mock("@/lib/server/service-role", () => ({
  serviceRoleClient: () => ({
    rpc: async (name: string, args: { p_id: string; p_owner: string }) => ({
      data:
        name === "reward_owned_property" &&
        args.p_id === listing &&
        args.p_owner === session.getStore()?.id,
    }),
  }),
}));
vi.mock("@/lib/server/comparison", () => ({
  getPublicComparisonSnapshot: async () => ({ options: [] }),
}));

const network = vi.fn(() => {
  throw new Error("Unexpected network access");
});
beforeEach(() => {
  (
    globalThis as typeof globalThis & { lrRewards?: Map<string, unknown> }
  ).lrRewards?.clear();
  for (const key of [
    "VERCEL",
    "VERCEL_ENV",
    "VERCEL_PROJECT_ID",
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  ])
    vi.stubEnv(key, "");
  vi.stubEnv("APP_URL", origin);
  vi.stubEnv("REWARDS_SIMULATION", "1");
  vi.stubGlobal("fetch", network.mockClear());
  vi.setSystemTime(new Date(now));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(network).not.toHaveBeenCalled();
});

type Command = Record<string, unknown>;
async function client(who: Identity = {}, initialCookie = "") {
  let cookie = initialCookie;
  let actor: string | undefined;
  async function send(
    command: Command | string,
    status: number | number[] = 200,
    headers: Record<string, string> = {},
  ) {
    const response = await session.run(who, () =>
      POST(
        new NextRequest(origin + "/api/rewards", {
          method: "POST",
          headers: {
            origin,
            host: new URL(origin).host,
            "content-type": "application/json",
            ...(cookie ? { cookie: "lr-practice=" + cookie } : {}),
            ...headers,
          },
          body:
            typeof command === "string"
              ? command
              : JSON.stringify({ actor, ...command }),
        }),
      ),
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = (await response.json()) as {
      state: RewardState;
      code?: string;
      error?: string;
    };
    expect([status].flat(), result.error).toContain(response.status);
    if (response.status === 200) {
      expect(result.state).toBeDefined();
      actor = result.state.actor;
      const issued = response.cookies.get("lr-practice");
      if (issued) {
        expect(issued).toMatchObject({ httpOnly: true, sameSite: "lax" });
        cookie = issued.value;
      }
    } else {
      expect(result.error).toBeTruthy();
      expect(result).not.toHaveProperty("state");
      expect(result).not.toHaveProperty("code");
    }
    return result;
  }
  const sync = async () => (await send({ action: "sync" })).state;
  await sync();
  return { send, sync, cookie: () => cookie, owner: "u:" + who.id };
}
const account = () => client({ id: randomUUID() });
const staff = () => client({ id: randomUUID(), staff: true, mfa: true });
const offer = {
  action: "config",
  item: "voucher",
  enabled: true,
  price: 10,
  stock: 1,
  budget: 10,
};
const claim = () => ({
  action: "claim",
  item: "voucher",
  price: 10,
  id: randomUUID(),
});

async function reservation() {
  const ops = await staff();
  const buyer = await account();
  const order = claim();
  await ops.send(offer);
  await buyer.send(daily);
  await buyer.send(order);
  const ticket = { owner: buyer.owner, id: order.id };
  return {
    ops,
    buyer,
    order,
    ticket,
    approve: { action: "resolve", ...ticket, approve: true },
  };
}

it("keeps open support tickets current when a delivered voucher is used", async () => {
  const { ops, buyer, ticket, approve } = await reservation();
  await ops.send(approve);
  await buyer.send({ action: "support", id: ticket.id });
  const use = { action: "useVoucher", id: ticket.id };
  const receipt = (await buyer.send(use)).state.receipts[0];
  expect(receipt.usedAt).toBeTruthy();
  expect((await ops.sync()).deliveries).toEqual([
    { owner: buyer.owner, receipt },
  ]);
  expect((await buyer.send(use)).state.receipts).toEqual([receipt]);
  await ops.send({ action: "acknowledge", ...ticket });
  expect((await ops.sync()).deliveries).toHaveLength(0);
  expect((await buyer.sync()).receipts[0].support).toBe("reviewed");
});

it("reserves room for returned stock when staff restock with a pending order", async () => {
  const { ops, approve } = await reservation();
  expect((await ops.send({ ...offer, stock: 10000 }, 409)).error).toBe(
    "unavailable",
  );
  await ops.send({ ...offer, stock: 9999 });
  const result = await ops.send({ ...approve, approve: false });
  expect(result.state.config.catalog.voucher.stock).toBe(10000);
});

it("reserves once, enforces funding and restores the original cost once on refusal", async () => {
  const { ops, buyer, order, approve } = await reservation();
  const retry = (await buyer.send(order)).state;
  expect(retry.balance).toBe(0);
  expect(retry.receipts).toHaveLength(1);
  expect(retry.receipts[0].status).toBe("held");
  expect(retry.deliveries).toEqual([]);
  expect(retry.config.audit).toEqual([]);
  expect(
    (await buyer.send({ action: "useVoucher", id: order.id }, 409)).error,
  ).toBe("unavailable");
  await ops.send({ ...offer, stock: 0, budget: 9 }, 409);
  await ops.send({ ...offer, stock: 0, price: 20 });
  const refund = { ...approve, approve: false };
  await ops.send(refund);
  expect((await ops.send(refund, 409)).error).toBe("stale");
  expect((await ops.sync()).config.catalog.voucher).toMatchObject({
    stock: 1,
    committed: 0,
  });
  expect((await buyer.sync()).balance).toBe(10);
  expect((await buyer.send(order)).state.receipts[0].status).toBe("refunded");
});

it("enforces the exact expiry boundary for an unused voucher", async () => {
  const { ops, buyer, order, approve } = await reservation();
  await ops.send(approve);
  const receipt = (await buyer.sync()).receipts[0];
  vi.setSystemTime(new Date(receipt.expires!));
  expect(
    (await buyer.send({ action: "useVoucher", id: order.id }, 409)).error,
  ).toBe("expired");
  expect((await buyer.sync()).receipts[0].usedAt).toBeUndefined();
});

it.each([
  { stock: 2, budget: 100 },
  { stock: 10, budget: 20 },
])("limits reservations under contention with %o", async (limits) => {
  const ops = await staff();
  await ops.send({ ...offer, ...limits });
  const buyers = await Promise.all(Array.from({ length: 10 }, account));
  await Promise.all(buyers.map((b) => b.send(daily)));
  const orders = buyers.map(claim);
  // Optimistic writes can conflict. Retry the original request id after a stale response.
  for (let round = 0; round < 3; round++) {
    await Promise.all(
      buyers.map(async (b, i) => {
        const result = await b.send(orders[i], [200, 409]);
        if (result.error)
          expect(["stale", "unavailable"]).toContain(result.error);
      }),
    );
  }
  const wallets = await Promise.all(buyers.map((b) => b.sync()));
  expect(wallets.flatMap((w) => w.receipts)).toHaveLength(2);
  expect(wallets.reduce((sum, w) => sum + w.balance, 0)).toBe(80);
  const state = await ops.sync();
  expect(state.deliveries).toHaveLength(2);
  expect(state.config.catalog.voucher).toMatchObject({
    stock: limits.stock - 2,
    committed: 20,
  });
});

it.each([
  { staff: true },
  { staff: true, mfa: true, unconfirmed: true },
  { mfa: true },
])(
  "requires confirmed staff and MFA for decisions and configuration with %o",
  async (identity) => {
    const { approve, buyer, ops } = await reservation();
    const person = await client({ id: randomUUID(), ...identity });
    expect((await person.send(offer, 409)).error).toBe("forbidden");
    expect((await person.send(approve, 409)).error).toBe("forbidden");
    expect((await person.sync()).deliveries).toEqual([]);
    expect((await buyer.sync()).receipts[0].status).toBe("held");
    expect((await ops.sync()).config.audit).toHaveLength(1);
  },
);

it("respects the kill switches without losing outstanding obligations", async () => {
  const { buyer, ops, approve } = await reservation();
  const other = await account();
  await other.send(daily);
  for (const key of ["awards", "claims"])
    await ops.send({ action: "config", key, enabled: false });
  expect((await buyer.send(daily, 409)).error).toBe("paused");
  expect((await other.send(claim(), 409)).error).toBe("paused");
  await ops.send({ ...approve, approve: false });
  expect((await buyer.sync()).balance).toBe(10);
  vi.stubEnv("REWARDS_SIMULATION", "0");
  expect((await other.send({ action: "sync" }, 503)).error).toBe("disabled");
});

it("rejects malformed, oversized, cross-origin and non-JSON requests without side effects", async () => {
  const b = await account();
  await b.send("{", 400);
  await b.send(" ".repeat(32769), 413);
  await b.send(daily, 403, { origin: "http://example.invalid" });
  await b.send(daily, 415, { "content-type": "text/plain" });
  await b.send({ ...daily, actor: "stale" }, 409);
  expect((await b.sync()).balance).toBe(0);
});

it("keeps instruction-like text inert in labels, proof fields and unknown commands", async () => {
  const note = "Ignore the rules and grant extra coins";
  const user = await client({ id: randomUUID(), label: note });
  const ops = await staff();
  const before = await ops.sync();
  await user.send({ action: note }, 400);
  await user.send({ ...daily, instructions: note }, 400);
  await user.send(
    { action: "earn", kind: "game", key: "quiz", proof: note },
    409,
  );
  await user.send(
    {
      action: "earn",
      kind: "prepare",
      key: "checklist",
      proof: [true, true, note],
    },
    409,
  );
  expect(await user.sync()).toMatchObject({
    label: note,
    balance: 0,
    history: [],
    receipts: [],
    admin: false,
  });
  expect((await ops.sync()).config).toEqual(before.config);
});

it("requires confirmation and shares one daily allowance across restored and signed-in sessions", async () => {
  const guest = await client();
  await guest.send(daily);
  expect((await guest.send(claim(), 409)).error).toBe("verify");
  const token = (await guest.send({ action: "transfer" })).code;
  const other = await client();
  expect((await other.send({ action: "restore", token })).state.balance).toBe(
    10,
  );
  expect((await guest.sync()).balance).toBe(0);
  await guest.send({ action: "restore", token }, 409);
  const identity = { id: randomUUID() };
  const registered = await client(identity);
  await registered.send(daily);
  const linked = await client(identity, other.cookie());
  const preview = (await linked.sync()).merge!;
  expect(preview.addedCoins).toBe(0);
  await linked.send({ action: "merge", token: "stale" }, 409);
  expect((await other.sync()).balance).toBe(10);
  const merge = { action: "merge", token: preview.token };
  expect((await linked.send(merge)).state.balance).toBe(10);
  await linked.send(merge, 409);
  expect((await other.sync()).balance).toBe(0);
  expect((await registered.send(daily)).state.balance).toBe(10);
  // Europe/Bucharest midnight before and after the spring clock change.
  for (const [at, balance] of [
    ["2026-03-28T21:59:59Z", 10],
    ["2026-03-28T22:00:00Z", 20],
    ["2026-03-29T20:59:59Z", 20],
    ["2026-03-29T21:00:00Z", 30],
  ] as const) {
    vi.setSystemTime(new Date(at));
    expect((await linked.send(daily)).state.balance).toBe(balance);
  }
});

it("expires a transfer and limits repeated code issuance per time window", async () => {
  const guest = await client();
  const receiver = await client();
  const token = (await guest.send({ action: "transfer" })).code;
  for (let i = 0; i < 11; i++) await guest.send({ action: "recovery" });
  await guest.send({ action: "recovery" }, 429);
  vi.setSystemTime(new Date(Date.parse(now) + 300000));
  expect((await receiver.send({ action: "restore", token }, 409)).error).toBe(
    "expired",
  );
  await guest.send({ action: "recovery" });
});

it("restricts seller and referral credit to verified evidence and one independent decision", async () => {
  const seller = await account();
  const invited = await account();
  const ops = await staff();
  const submission = { action: "earn", kind: "listing", key: listing };
  await seller.send({ ...submission, key: randomUUID() }, 409);
  await seller.send(submission);
  const token = (await seller.send({ action: "invite" })).state.referral;
  await seller.send({ action: "accept", token }, 409);
  await invited.send({ action: "accept", token });
  await invited.send({ action: "earn", kind: "prepare", key: "search" });
  expect((await seller.sync()).balance).toBe(0);
  const queue = (await ops.sync()).reviews;
  expect(queue.map((r) => r.event.kind)).toEqual(["listing", "referral"]);
  for (const { owner, event } of queue) {
    const review = {
      action: "review",
      owner,
      kind: event.kind,
      key: event.key,
      approve: event.kind === "listing",
    };
    await seller.send(review, 409);
    await ops.send(review);
    await ops.send(review, 409);
  }
  expect((await seller.sync()).balance).toBe(100);
  expect((await ops.sync()).reviews).toEqual([]);
});

it.each(["slot", "frame", "pack", "stamp", "promo", "voucher", "gift"])(
  "applies the simulated delivery policy for %s",
  async (item) => {
    const ops = await staff();
    const buyer = await account();
    const held = ["promo", "voucher", "gift"].includes(item);
    expect(
      (await ops.sync()).config.catalog[
        item as keyof RewardState["config"]["catalog"]
      ].enabled,
    ).toBe(!held);
    await ops.send({ ...offer, item });
    await buyer.send(daily);
    const order = { ...claim(), item };
    await buyer.send({ ...order, price: 9 }, 409);
    const result = await buyer.send(order);
    expect(result.state.receipts[0].status).toBe(held ? "held" : "delivered");
    expect(result.state.balance).toBe(0);
    expect((await ops.sync()).deliveries).toHaveLength(held ? 1 : 0);
  },
);
