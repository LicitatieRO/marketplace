import { randomBytes, randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";
import type { Command, RewardState } from "@/lib/reward-catalog";
import { assertLocalMfaTargets, totpCode } from "./helpers/totp";

// Uses disposable users and changes shared simulation stock. Run serially on
// the isolated CI stack after the regular integration suite, never on a host.
test.skip(
  process.env.E2E_REWARDS_LIFECYCLE !== "1" || process.env.E2E_BACKEND !== "1",
  "separate disposable reward lifecycle job",
);
test.use({ trace: "off", screenshot: "off", video: "off" });

test("recover a guest, merge, approve, redeem, refund, deliver and reconcile", async ({
  baseURL,
  page,
  playwright,
}, info) => {
  test.setTimeout(100_000);
  const authUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
  const database = process.env.DATABASE_URL || "";
  assertLocalMfaTargets(baseURL!, authUrl, database);
  const admin = createClient(authUrl, process.env.SUPABASE_SECRET_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const sql = new pg.Client({ connectionString: database });
  const users: string[] = [];
  const contexts: APIRequestContext[] = [];
  async function fresh() {
    const client = await playwright.request.newContext({ baseURL });
    contexts.push(client);
    return client;
  }
  const post = (client: APIRequestContext, path: string, data: object) =>
    client.post(path, { headers: { Origin: baseURL! }, data, maxRedirects: 0 });
  async function signIn(client: APIRequestContext, staff = false) {
    const email = "rewards-" + randomUUID() + "@example.test";
    const password = randomBytes(24).toString("base64url");
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (error || !data.user)
      throw new Error("Isolated account creation failed");
    users.push(data.user.id);
    if (staff) {
      const row = await sql.query(
        "update app.profiles set is_staff = true where id=$1",
        [data.user.id],
      );
      expect(row.rowCount).toBe(1);
    }
    expect(
      (
        await post(client, "/api/auth", { action: "login", email, password })
      ).status(),
    ).toBe(200);
    return data.user.id;
  }
  async function send(
    client: APIRequestContext,
    command: Command = { action: "sync" },
  ) {
    const sync = await post(client, "/api/rewards", { action: "sync" });
    expect(sync.status()).toBe(200);
    const current: { state: RewardState; code?: string } = await sync.json();
    if (command.action === "sync") return current;
    const result = await post(client, "/api/rewards", {
      ...command,
      actor: current.state.actor,
    });
    expect(result.status(), command.action).toBe(200);
    return (await result.json()) as typeof current;
  }
  const buyer = page.request;
  try {
    await sql.connect();
    const transferFirst = info.project.name === "desktop";
    const guest = transferFirst ? await fresh() : buyer;
    const invitee = await fresh();
    const staff = await fresh();
    await send(guest, { action: "earn", kind: "checkin", key: "daily" });
    // The guest-transfer suite already exercises both sizes. Limit extra
    // credentials here to keep both runs within the ordinary attempt cap.
    if (transferFirst) {
      const relay = await fresh();
      const recovery = (await send(guest, { action: "recovery" })).code;
      const transfer = (await send(guest, { action: "transfer" })).code;
      expect(
        (await send(relay, { action: "restore", token: transfer })).state
          .balance,
      ).toBe(10);
      expect(
        (await send(buyer, { action: "restore", token: recovery })).state
          .balance,
      ).toBe(10);
      expect((await send(relay)).state.balance).toBe(0);
    }
    const user = await signIn(buyer);
    const preview = (await send(buyer)).state;
    expect(preview.merge?.addedCoins).toBe(10);
    const merged = (
      await send(buyer, { action: "merge", token: preview.merge?.token })
    ).state;
    expect(merged.balance).toBe(10);
    expect(merged.merge).toBeNull();

    const invitation = (await send(buyer, { action: "invite" })).state.referral;
    await signIn(invitee);
    await send(invitee, { action: "accept", token: invitation });
    expect(
      (
        await post(invitee, "/api/saved-searches", {
          name: "Practice",
          filters: { transaction_type: "rent", min_rooms: 2 },
        })
      ).status(),
    ).toBe(200);
    await send(invitee, { action: "earn", kind: "prepare", key: "search" });
    const pending = (await send(buyer)).state;
    expect(pending.pending).toBe(50);
    expect(pending.balance).toBe(10);

    await signIn(staff, true);
    const low = (await send(staff)).state;
    expect(low.admin).toBe(false);
    const committed = low.config.catalog.voucher.committed;
    const adjust = {
      action: "config",
      item: "voucher",
      enabled: true,
      price: 15,
      stock: 1,
      budget: committed + 15,
    };
    expect(
      (
        await post(staff, "/api/rewards", { ...adjust, actor: low.actor })
      ).status(),
    ).toBe(409);
    const enrollment = await post(staff, "/api/mfa", { action: "enroll" });
    expect(enrollment.status()).toBe(200);
    const factor = (await enrollment.json()).data;
    const verified = await post(staff, "/api/mfa", {
      action: "verify",
      factorId: factor.id,
      code: totpCode(factor.totp.secret),
    });
    expect(verified.status()).toBe(200);
    const high = (await send(staff)).state;
    expect(high.admin).toBe(true);
    const owner = "u:" + user;
    const review = high.reviews.find(
      (r) => r.owner === owner && r.event.kind === "referral",
    );
    expect(Boolean(review)).toBe(true);
    await send(staff, {
      action: "review",
      owner,
      kind: "referral",
      key: review!.event.key,
      approve: true,
    });
    const released = (await send(buyer)).state;
    expect(released.pending).toBe(0);
    expect(released.balance).toBe(60);
    await send(staff, adjust);
    const claim = {
      action: "claim",
      id: randomUUID(),
      item: "voucher",
      price: 15,
    };
    const held = (await send(buyer, claim)).state;
    expect(held.balance).toBe(45);
    expect(held.receipts[0].status).toBe("held");
    expect((await send(buyer, claim)).state.receipts.length).toBe(1);
    await send(staff, {
      action: "resolve",
      owner,
      id: claim.id,
      approve: false,
    });
    const refunded = (await send(buyer)).state;
    expect(refunded.balance).toBe(60);
    expect(refunded.receipts[0].status).toBe("refunded");
    expect(refunded.config.catalog.voucher.stock).toBe(1);
    expect(refunded.config.catalog.voucher.committed).toBe(committed);

    const id = randomUUID();
    await send(buyer, { ...claim, id });
    await send(staff, { action: "resolve", owner, id, approve: true });
    const use = { action: "useVoucher", id };
    const redeemed = (await send(buyer, use)).state;
    expect(redeemed.receipts[1].status).toBe("delivered");
    expect(Boolean(redeemed.receipts[1].usedAt)).toBe(true);
    expect((await send(buyer, use)).state.receipts[1].usedAt).toBe(
      redeemed.receipts[1].usedAt,
    );
    await send(buyer, { action: "support", id });
    await send(staff, { action: "acknowledge", owner, id });
    const final = (await send(buyer, { action: "export" })).state;
    expect(final.receipts[1].support).toBe("reviewed");
    expect(final.balance).toBe(45);
    expect(final.config.catalog.voucher.committed).toBe(committed + 15);
    expect(final.config.catalog.voucher.stock).toBe(0);
    await page.addInitScript(() => {
      localStorage.setItem("licitatiero-language", "en");
      localStorage.setItem("licitatiero-optional-content", "rejected");
    });
    await page.goto("/rewards?tour=0");
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    await expect(page.getByText(/Partner voucher.*Refunded/)).toBeVisible();
    await expect(page.getByText(/Partner voucher.*Delivered/)).toBeVisible();
  } finally {
    await Promise.all(contexts.map((c) => c.dispose()));
    await sql.end();
    for (const id of users) {
      const removed = await admin.auth.admin.deleteUser(id);
      if (removed.error)
        throw new Error("Disposable rewards test cleanup failed");
    }
  }
});
