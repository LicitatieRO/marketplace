import { describe, expect, it } from "vitest";
import { rewardAction, type Evidence } from "@/lib/server/reward-actions";
import type { Tx } from "@/lib/server/reward-store";
import type { Command } from "@/lib/reward-catalog";

type Actor = Parameters<typeof rewardAction>[1];
const now = "2026-03-07T10:00:00.000Z";
const guest: Actor = {
  guest: "a".repeat(64), label: "Practice", now, verified: false, admin: false, demo: true,
};
const alice = { ...guest, user: "00000000-0000-4000-8000-000000000001", verified: true, registered: now };
const bob = { ...alice, user: "00000000-0000-4000-8000-000000000002", guest: "b".repeat(64) };
const staff = { ...alice, user: "00000000-0000-4000-8000-000000000003", guest: "c".repeat(64), admin: true };
const property = "00000000-0000-4000-8000-000000000004";
const receipt = "00000000-0000-4000-8000-000000000005";
const checkin = { action: "earn", kind: "checkin", key: "daily" };
const listing = { action: "earn", kind: "listing", key: property };
const noEvidence: Evidence = {
  comparison: async () => false, property: async () => false, search: async () => false,
};

// One private in-memory store per test. Simulate read isolation and a conflicting
// commit, without Supabase, session cookies or access to configured environments.
function simulation() {
  let records = new Map<string, unknown>();
  function transaction(): Tx {
    const snapshot = records;
    const draft = structuredClone(snapshot);
    let dirty = false;
    return {
      async get<T>(key: string, fallback: T) { return (draft.get(key) ?? fallback) as T; },
      async put(key, value) { dirty = true; draft.set(key, value); },
      async commit() {
        if (!dirty) return true;
        if (snapshot !== records) return false;
        records = structuredClone(draft);
        return true;
      },
    };
  }
  async function send(actor: Actor, input: Command = { action: "sync" }, evidence: Partial<Evidence> = {}) {
    const tx = transaction();
    const { state } = await rewardAction(tx, actor, { action: "sync" }, noEvidence);
    const result = await rewardAction(tx, actor, { actor: state.actor, ...input }, { ...noEvidence, ...evidence });
    if (!await tx.commit()) throw new Error("stale");
    return result;
  }
  return send;
}

describe("reward activity eligibility", () => {
  it("uses verified ownership and server evidence, rejecting unsupported awards", async () => {
    const send = simulation();
    await expect(send(guest, listing, { property: async () => true })).rejects.toThrow("ineligible");
    await expect(send(alice, listing)).rejects.toThrow("ineligible");
    await expect(send(alice, { ...listing, kind: "referral" })).rejects.toThrow("ineligible");
    await expect(send(alice, { ...listing, kind: "lesson", key: "budget", proof: {} })).rejects.toThrow("ineligible");
    const comparison = { action: "earn", kind: "discovery", key: [alice.user, bob.user].join(",") };
    await expect(send(guest, comparison)).rejects.toThrow("ineligible");
    expect((await send(guest, comparison, {
      comparison: async ids => ids.join(",") === comparison.key,
    })).state.balance).toBe(10);
    expect((await send(alice)).state.history).toEqual([]);
  });

  it("deduplicates retries but permits a new check-in at Bucharest midnight", async () => {
    const send = simulation();
    const first = await send(guest, checkin);
    expect((await send(guest, checkin)).state.history).toEqual(first.state.history);
    const tomorrow = await send({ ...guest, now: "2026-03-07T22:00:00.000Z" }, checkin);
    expect(tomorrow.state).toMatchObject({ streak: 2, balance: 20 });
  });

  it("reserves listing rewards once and refuses self-approval or non-admin decisions", async () => {
    const send = simulation();
    const owned = { property: async (id: string) => id === property };
    await send(alice, listing, owned);
    const repeated = await send(alice, listing, owned);
    expect(repeated.state).toMatchObject({ pending: 100, balance: 0, reviews: [] });
    expect((await send(staff)).state.reviews).toHaveLength(1);
    const review = { ...listing, action: "review", owner: "u:" + alice.user, approve: true };
    await expect(send(bob, review)).rejects.toThrow("forbidden");
    await expect(send({ ...alice, admin: true }, review)).rejects.toThrow("forbidden");
    await send(staff, { ...review, approve: false });
    expect((await send(alice)).state).toMatchObject({ pending: 0, balance: 0, config: { audit: [] } });
    expect((await send(staff)).state.reviews).toEqual([]);
    await expect(send(staff, review)).rejects.toThrow("stale");
  });

  it("credits one sponsor only after a distinct verified person saves a search and review approves it", async () => {
    const send = simulation();
    const invitation = await send(alice, { action: "invite" });
    const accept = { action: "accept", token: invitation.state.referral };
    await expect(send(alice, accept)).rejects.toThrow("ineligible");
    await send(bob, accept);
    await expect(send(bob, accept)).rejects.toThrow("ineligible");
    expect((await send(alice)).state.pending).toBe(0);
    const search = { action: "earn", kind: "prepare", key: "search" };
    await expect(send(bob, search)).rejects.toThrow("ineligible");
    await send(bob, search, { search: async () => true });
    await send(bob, search, { search: async () => true });
    expect((await send(alice)).state).toMatchObject({ pending: 50, balance: 0 });
    const { reviews } = (await send(staff)).state;
    expect(reviews).toHaveLength(1);
    const [{ owner, event: { key, kind } }] = reviews;
    await send(staff, { action: "review", owner, key, kind, approve: true });
    expect((await send(alice)).state).toMatchObject({ pending: 0, balance: 50 });
  });
});

describe("guest continuity", () => {
  it("never imports on sign-in, binds previews to the account and grants only distinct rewards once", async () => {
    const send = simulation();
    await send(guest, checkin);
    await send(guest, { action: "earn", kind: "game", key: "quiz", proof: "stop" });
    await send(alice, checkin);
    const { state } = await send(alice);
    expect(state).toMatchObject({ balance: 10, merge: { addedCoins: 10, duplicates: 1 } });
    const merge = { action: "merge", token: state.merge?.token };
    await expect(send({ ...bob, guest: guest.guest }, merge)).rejects.toThrow("stale");
    await expect(send(bob, { ...checkin, actor: state.actor })).rejects.toThrow("stale");
    const results = await Promise.allSettled([send(alice, merge), send(alice, merge)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    await expect(send(alice, merge)).rejects.toThrow("stale");
    expect((await send(alice)).state).toMatchObject({ balance: 20, merge: null });
    expect((await send(guest)).state.balance).toBe(0);
  });

  it("requires a fresh preview if guest history changes before confirmation", async () => {
    const send = simulation();
    await send(guest, checkin);
    const { state } = await send(alice);
    await send(guest, { action: "earn", kind: "game", key: "quiz", proof: "stop" });
    await expect(send(alice, { action: "merge", token: state.merge?.token })).rejects.toThrow("stale");
    expect((await send(alice)).state.merge?.addedCoins).toBe(20);
  });

  it.each(["transfer", "recovery"])("rotates the guest and consumes each %s code once", async action => {
    const send = simulation();
    await send(guest, checkin);
    const receiver = { ...guest, guest: bob.guest };
    const previous = await send(guest, { action });
    const next = await send(guest, { action });
    await expect(send(receiver, { action: "restore", token: previous.code })).rejects.toThrow("expired");
    const restore = { action: "restore", token: next.code };
    const result = await send(receiver, restore);
    expect(result.cookie).toBe(receiver.guest);
    // Dropped restore response: the existing receiving cookie remains valid.
    expect((await send(receiver)).state.balance).toBe(10);
    expect(result.cookie).not.toBe(guest.guest);
    expect((await send({ ...guest, guest: result.cookie! })).state.balance).toBe(10);
    expect((await send(guest)).state.balance).toBe(0);
    await expect(send({...receiver, guest:staff.guest}, restore)).rejects.toThrow("expired");
  });

  it("preserves a separately saved recovery code after a transfer and drops inactive guest history", async () => {
    const send = simulation();
    await send(guest, checkin);
    const recovery = (await send(guest, { action: "recovery" })).code;
    const token = (await send(guest, { action: "transfer" })).code;
    const transferred = await send({ ...guest, guest: bob.guest }, { action: "restore", token });
    const recovered = await send({ ...guest, guest: staff.guest }, { action: "restore", token: recovery });
    expect(recovered.state.balance).toBe(10);
    expect((await send({ ...guest, guest: transferred.cookie! })).state.balance).toBe(0);
    const inactive = { ...guest, guest: recovered.cookie!, now: "2026-07-14T08:00:00.000Z" };
    expect((await send(inactive)).state.history).toEqual([]);
  });

  it("expires transfers after five minutes and protects occupied destinations", async () => {
    const send = simulation();
    const receiver = { ...guest, guest: bob.guest };
    const token = (await send(guest, { action: "transfer" })).code;
    const restore = { action: "restore", token };
    await expect(send({ ...receiver, now: "2026-03-07T10:05:00.000Z" }, restore)).rejects.toThrow("expired");
    await send(receiver, checkin);
    await expect(send(receiver, restore)).rejects.toThrow("occupied");
  });
});

describe("simulated reward claims", () => {
  const config = { action: "config", item: "frame", enabled: true, stock: 1, price: 5 };
  const claim = { action: "claim", item: "frame", id: receipt, price: 5 };
  it("checks verification, stock and price, then preserves the original receipt on retry", async () => {
    const send = simulation();
    await expect(send(alice, config)).rejects.toThrow("forbidden");
    await send(staff, config);
    await expect(send(guest, claim)).rejects.toThrow("verify");
    await expect(send({ ...alice, verified: false }, claim)).rejects.toThrow("verify");
    await expect(send(alice, claim)).rejects.toThrow("unavailable");
    await send(alice, checkin);
    await expect(send(alice, { ...claim, price: 1 })).rejects.toThrow("unavailable");
    const first = await send(alice, claim);
    expect(first.state).toMatchObject({ balance: 5, config: { catalog: { frame: { stock: 0 } } } });
    expect((await send(alice, claim)).state.receipts).toEqual(first.state.receipts);
    await expect(send(alice, { ...claim, item: "gift" })).rejects.toThrow("stale");
    await send(bob, checkin);
    await expect(send(bob, { ...claim, id: bob.user })).rejects.toThrow("unavailable");
    expect((await send(bob)).state.balance).toBe(10);
  });

  it("reserves the last item for one claimant even when both pass the initial read", async () => {
    const send = simulation();
    await send(staff, config);
    await send(alice, checkin);
    await send(bob, checkin);
    const requests = await Promise.allSettled([send(alice, claim), send(bob, { ...claim, id: bob.user })]);
    expect(requests.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const wallets = [(await send(alice)).state, (await send(bob)).state];
    expect(wallets.map(w => w.balance).sort((a, b) => a - b)).toEqual([5, 10]);
    expect(wallets.flatMap(w => w.receipts)).toHaveLength(1);
  });

  it("keeps claims and awards independently pausable without losing receipts", async () => {
    const send = simulation();
    await send(staff, config);
    await send(alice, checkin);
    await send(staff, { action: "config", key: "awards", enabled: false });
    await expect(send(bob, checkin)).rejects.toThrow("paused");
    const delivered = await send(alice, claim);
    await send(staff, { action: "config", key: "awards", enabled: true });
    await send(staff, { action: "config", key: "claims", enabled: false });
    expect((await send(bob, checkin)).state.balance).toBe(10);
    await expect(send(bob, { ...claim, id: bob.user })).rejects.toThrow("paused");
    expect((await send(alice, claim)).state.receipts).toEqual(delivered.state.receipts);
  });

  it("blocks unfunded commitments even with stock left, retaining existing obligations", async () => {
    const send = simulation();
    await send(staff, { ...config, stock: 3, budget: 5 });
    await send(alice, checkin);
    await send(bob, checkin);
    const result = await send(alice, claim);
    expect(result.state.config.catalog.frame).toMatchObject({ stock: 2, committed: 5 });
    await expect(send(bob, { ...claim, id: bob.user })).rejects.toThrow("unavailable");
    await expect(send(staff, { ...config, budget: 4 })).rejects.toThrow("unavailable");
    expect((await send(bob)).state.balance).toBe(10);
  });

  it("reconciles pilot support once without repeating fulfilment or debiting again", async () => {
    const send = simulation();
    await send(staff, { ...config, item: "voucher" });
    await send(alice, checkin);
    await send(alice, { ...claim, item: "voucher" });
    const owner = "u:" + alice.user;
    const use = { action: "useVoucher", id: receipt };
    await expect(send(alice, use)).rejects.toThrow("unavailable");
    await send(staff, { action: "resolve", owner, id: receipt, approve: true });
    await expect(send(bob, use)).rejects.toThrow("stale");
    await expect(send({ ...alice, now: "2026-04-06T10:00:00.000Z" }, use)).rejects.toThrow("expired");
    expect((await send(alice, use)).state.receipts[0].usedAt).toBe(now);
    expect((await send({ ...alice, now: "2026-03-08T10:00:00.000Z" }, use)).state.receipts[0].usedAt).toBe(now);
    const help = { action: "support", id: receipt };
    await send(alice, help);
    await send(alice, help);
    expect((await send(staff)).state.deliveries).toHaveLength(1);
    const review = { action: "acknowledge", owner, id: receipt };
    await expect(send(bob, review)).rejects.toThrow("forbidden");
    await send(staff, review);
    await expect(send(staff, review)).rejects.toThrow("stale");
    const state = (await send(alice)).state;
    expect(state.receipts[0]).toMatchObject({ support: "reviewed", status: "delivered" });
    expect(state.balance).toBe(5);
    expect((await send(staff)).state.deliveries).toHaveLength(0);
  });

  it("shows a visit even when the daily pool was exhausted before check-in", async () => {
    const send = simulation();
    await send(staff, { action:"config", rule: { day:"2026-03-08", dailyMax:10, xpRate:1, intermediateBonus:50, graduateBonus:100 } });
    const learner = { ...guest, now:"2026-03-08T10:00:00.000Z" };
    await send(learner, {action:"earn", kind:"prepare", key:"checklist", proof:[true,true,true]});
    const { state } = await send(learner, checkin);
    expect(state.used.checkin).toBe(0);
    expect(state.completed).toContain("daily");
    expect(state.streak).toBe(1);
    expect((await send({ ...learner, now:"2026-03-08T22:00:00.000Z" })).state.completed).not.toContain("daily");
  });

  it("preserves completion when the activity list rolls over", async () => {
    const send = simulation();
    await send(alice, {action:"earn", kind:"prepare", key:"checklist", proof:[true,true,true]});
    for (let day = 1; day <= 21; day++)
      await send({ ...alice, now: new Date(Date.parse(now) + day * 86400000).toISOString() }, checkin);
    const { state } = await send({ ...alice, now:"2026-04-01T10:00:00.000Z" });
    expect(state.history).toHaveLength(20);
    expect(state.completed).toContain("checklist");
  });

  it("releases a failed delivery exactly once and restores stock", async () => {
    const send = simulation();
    await send(staff, { ...config, item: "voucher" });
    await send(alice, checkin);
    const request = { ...claim, item: "voucher" };
    expect((await send(alice, request)).state.receipts[0].status).toBe("held");
    const resolve = { action: "resolve", owner: "u:" + alice.user, id: receipt, approve: false };
    await expect(send(bob, resolve)).rejects.toThrow("forbidden");
    await send(staff, resolve);
    await expect(send(staff, resolve)).rejects.toThrow("stale");
    const retry = (await send(alice, request)).state;
    expect(retry).toMatchObject({ balance: 10, config: { catalog: { voucher: { stock: 1, committed: 0 } } } });
    expect(retry.receipts).toHaveLength(1);
    expect(retry.receipts[0].status).toBe("refunded");
  });
});

it("requires fresh confirmation on shared tablets and preserves a wishlist-only guest", async () => {
  const send = simulation();
  await send(guest, { action: "wish", item: "frame" });
  const a = (await send(alice)).state;
  const switched = { ...bob, guest: guest.guest };
  const b = (await send(switched)).state;
  expect(a.userId).toBe(alice.user);
  expect(b.userId).toBe(bob.user);
  expect(a.merge?.token).not.toBe(b.merge?.token);
  await expect(send(switched, { action: "merge", actor: a.actor, token: a.merge!.token })).rejects.toThrow("stale");
  await expect(send(switched, { action: "merge", token: a.merge!.token })).rejects.toThrow("stale");
  expect((await send(switched, { action: "merge", token: b.merge!.token })).state.wishlist).toEqual(["frame"]);
  expect((await send(alice)).state.wishlist).toEqual([]);
});
