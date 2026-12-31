import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Tx } from "./reward-store";
import {
  calculate,
  previewMerge,
  rewardDay,
  type RewardEvent,
  type RewardRules,
} from "@/lib/rewards-engine";
import {
  defaultConfig,
  items,
  type Config,
  type Receipt,
  type RewardState,
  type Item,
} from "@/lib/reward-catalog";
import { isAcademySkill, validateLessonProof } from "@/lib/academy";

export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
export const secret = () => randomBytes(32).toString("hex");
const short = () => randomBytes(6).toString("hex").toUpperCase();
const guestKey = (token: string) => "g:" + digest(token);
type Wallet = {
  events: RewardEvent[];
  receipts: Receipt[];
  wishlist: Item[];
  hidden: boolean;
  invite?: string;
  invitedBy?: string;
  issued?: boolean;
  transfer?: string;
  recovery?: string;
  expires?: string;
};
type Queue = Pick<RewardState, "reviews" | "deliveries">;
type Link = { owner: string; expires: string; mode: "transfer" | "recovery" };
type Actor = {
  user?: string;
  verified: boolean;
  label: string;
  admin: boolean;
  registered?: string;
  demo: boolean;
  guest: string;
  now: string;
};
export class RewardProblem extends Error {}
function check(ok: unknown, reason = "invalid"): asserts ok {
  if (!ok) throw new RewardProblem(reason);
}
const empty = (): Wallet => ({
  events: [],
  receipts: [],
  wishlist: [],
  hidden: false,
});
const rules = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dailyMax: z.number().int().min(10).max(500),
  xpRate: z.number().int().min(1).max(100),
  intermediateBonus: z.number().int().min(0).max(1000),
  graduateBonus: z.number().int().min(1).max(2000),
});
const maxStock = 10000;
const command = z
  .object({
    action: z.enum([
      "sync",
      "earn",
      "transfer",
      "recovery",
      "restore",
      "merge",
      "wish",
      "hide",
      "claim",
      "invite",
      "accept",
      "review",
      "resolve",
      "support",
      "acknowledge",
      "useVoucher",
      "config",
      "export",
    ]),
    actor: z.string().optional(),
    kind: z.string().max(20).optional(),
    key: z.string().max(160).optional(),
    proof: z.unknown().optional(),
    token: z.string().max(128).optional(),
    item: z.enum(items as [Item, ...Item[]]).optional(),
    price: z.number().int().positive().max(100000).optional(),
    id: z.uuid().optional(),
    owner: z.string().max(64).optional(),
    approve: z.boolean().optional(),
    enabled: z.boolean().optional(),
    budget: z.number().int().min(0).max(1000000000).optional(),
    stock: z.number().int().min(0).max(maxStock).optional(),
    rule: rules.optional(),
  })
  .strict();
export type Evidence = {
  comparison: (ids: string[]) => Promise<boolean>;
  property: (id: string) => Promise<boolean>;
  search: () => Promise<boolean>;
};
async function validateEarn(
  kind: string,
  key: string,
  proof: unknown,
  evidence: Evidence,
  stage: number,
  verified: boolean,
) {
  switch (kind) {
    case "lesson":
      return (
        isAcademySkill(key) &&
        (!["assessment", "costs"].includes(key) || stage >= 1) &&
        validateLessonProof(key, proof)
      );
    case "checkin":
      return key === "daily";
    case "discovery": {
      const ids = key.split(",");
      return (
        ids.length === 2 &&
        ids[0] < ids[1] &&
        ids.every((s) => z.uuid().safeParse(s).success) &&
        (await evidence.comparison(ids))
      );
    }
    case "prepare":
      return key === "checklist"
        ? JSON.stringify(proof) === "[true,true,true]"
        : key === "search" && verified && (await evidence.search());
    case "game":
      return (
        (key === "quiz" && proof === "stop") ||
        (key === "compare" && proof === "total")
      );
    case "listing":
      return (
        verified &&
        z.uuid().safeParse(key).success &&
        (await evidence.property(key))
      );
    default:
      return false;
  }
}
export async function rewardAction(
  tx: Tx,
  actor: Actor,
  input: unknown,
  evidence: Evidence,
) {
  const { action, kind, key, item, token, ...cmd } = command.parse(input);
  const { now, user, verified, admin } = actor;
  const config = await tx.get<Config>("config", defaultConfig());
  const guest = guestKey(actor.guest);
  const principal = user ? "u:" + user : guest;
  const ownerHash = digest(principal);
  if (action !== "sync") check(cmd.actor === ownerHash, "stale");
  let w = await tx.get<Wallet>(principal, empty());
  if (!user && w.expires && w.expires <= now) w = empty();
  let cookie: string | undefined, code: string | undefined;
  const totals = (events: RewardEvent[]) =>
    calculate(events, now, config.rules);
  const net = () =>
    totals(w.events).coins -
    w.receipts.reduce((s, r) => s + (r.status === "refunded" ? 0 : r.cost), 0);
  const queue = await tx.get<Queue>("queue", { reviews: [], deliveries: [] });
  const account = () => check(user && verified, "verify");
  const until = (ms: number) => new Date(Date.parse(now) + ms).toISOString();
  async function save() {
    if (!user) w.expires = until(90 * 86400000);
    await tx.put(principal, w);
  }
  async function review(owner: string, event: RewardEvent) {
    queue.reviews.push({ owner, event });
    await tx.put("queue", queue);
  }
  let other = user ? await tx.get<Wallet | null>(guest, null) : null;
  if (other?.expires && other.expires <= now) other = null;
  const preview = () => {
    if (!user || !other || !(other.events.length || other.wishlist.length))
      return null;
    const p = previewMerge(
      w.events,
      other.events,
      now,
      actor.registered,
      config.rules,
    );
    const token = digest(
      JSON.stringify([
        principal,
        guest,
        other.events,
        other.wishlist,
        w.wishlist,
        w.receipts,
        w.events,
        p.before.coins,
        p.after.coins,
        rewardDay(now),
        config.rules,
      ]),
    );
    return { ...p, token };
  };
  if (action === "merge") {
    const p = preview();
    check(user && other && p && token === p.token, "stale");
    w.events = p.events;
    w.wishlist = Array.from(new Set([...w.wishlist, ...other.wishlist]));
    await save();
    for (const id of [other.transfer, other.recovery])
      if (id) await tx.put(id, null);
    await tx.put(guest, null);
    other = null;
    cookie = secret();
  }
  if (action === "transfer" || action === "recovery") {
    check(!user);
    code =
      action === "transfer"
        ? short()
        : randomBytes(16).toString("hex").toUpperCase();
    if (w[action]) await tx.put(w[action]!, null);
    const id = "code:" + digest(code);
    check(!(await tx.get(id, null)), "stale");
    w[action] = id;
    await tx.put(id, {
      owner: principal,
      mode: action,
      expires: until(action === "transfer" ? 300000 : 90 * 86400000),
    });
    await save();
  }
  if (action === "restore") {
    check(!user && token && !w.events.length && !w.wishlist.length, "occupied");
    const id = "code:" + digest(token.trim().toUpperCase());
    const link = await tx.get<Link | null>(id, null);
    check(link && link.expires > now && link.owner !== principal, "expired");
    const source = await tx.get<Wallet | null>(link.owner, null);
    check(
      source &&
        source[link.mode] === id &&
        (!source.expires || source.expires > now),
      "expired",
    );
    // A response lost after commit must still leave the wallet reachable.
    for (const old of [w.transfer, w.recovery])
      if (old) await tx.put(old, null);
    w = source;
    cookie = actor.guest;
    await tx.put(link.owner, null);
    await tx.put(id, null);
    delete w[link.mode];
    if (w.transfer) {
      await tx.put(w.transfer, null);
      delete w.transfer;
    }
    if (w.recovery) {
      const keep = await tx.get<Link | null>(w.recovery, null);
      if (keep) await tx.put(w.recovery, { ...keep, owner: principal });
    }
    await save();
  }
  if (action === "earn") {
    check(config.awards, "paused");
    check(
      kind &&
        key &&
        (await validateEarn(
          kind,
          key,
          cmd.proof,
          evidence,
          totals(w.events).stage,
          verified,
        )),
      "ineligible",
    );
    const daily = ["checkin", "game", "lesson"].includes(kind);
    if (
      !w.events.some(
        (e) =>
          e.kind === kind &&
          e.key === key &&
          (!daily || rewardDay(e.at) === rewardDay(now)),
      )
    ) {
      const event: RewardEvent = {
        kind,
        key,
        at: now,
        ...(kind === "listing" ? { status: "pending" as const } : {}),
      };
      w.events.push(event);
      if (kind === "listing") await review(principal, event);
      if (
        w.invitedBy &&
        verified &&
        !w.issued &&
        kind === "prepare" &&
        key === "search"
      ) {
        const sponsor = await tx.get<Wallet | null>(w.invitedBy, null);
        if (sponsor) {
          const ref: RewardEvent = {
            kind: "referral",
            key: digest(principal),
            at: now,
            status: "pending",
          };
          sponsor.events.push(ref);
          await review(w.invitedBy, ref);
          await tx.put(w.invitedBy, sponsor);
          w.issued = true;
        }
      }
      await save();
    }
  }
  if (action === "invite") {
    account();
    if (!w.invite) {
      const id = short();
      check(!(await tx.get("invite:" + id, null)), "stale");
      w.invite = id;
      await tx.put("invite:" + id, { owner: principal });
      await save();
    }
  }
  if (action === "accept") {
    account();
    const ref = await tx.get<{ owner: string } | null>(
      "invite:" + token?.trim().toUpperCase(),
      null,
    );
    check(
      ref &&
        ref.owner !== principal &&
        !w.invitedBy &&
        !w.events.some((e) => e.kind === "prepare" && e.key === "search") &&
        actor.registered &&
        Date.parse(now) - Date.parse(actor.registered) < 7 * 86400000,
      "ineligible",
    );
    w.invitedBy = ref.owner;
    await save();
  }
  if (action === "hide") {
    w.hidden = !w.hidden;
    await save();
  }
  if (action === "wish") {
    check(item);
    w.wishlist = w.wishlist.includes(item)
      ? w.wishlist.filter((i) => i !== item)
      : [...w.wishlist, item];
    await save();
  }
  if (action === "claim") {
    account();
    check(item && cmd.id);
    const offer = config.catalog[item];
    const prior = w.receipts.find((r) => r.id === cmd.id);
    check(!prior || prior.item === item, "stale");
    if (!prior) {
      check(config.claims && offer.enabled, "paused");
      check(
        offer.price === cmd.price &&
          offer.stock > 0 &&
          offer.committed + offer.price <= offer.budget &&
          net() >= offer.price,
        "unavailable",
      );
      check(
        !w.receipts.some((r) => r.item === item && r.status !== "refunded"),
        "owned",
      );
      const receipt: Receipt = {
        id: cmd.id,
        item,
        cost: offer.price,
        at: now,
        status: ["promo", "gift", "voucher"].includes(item)
          ? "held"
          : "delivered",
      };
      w.receipts.push(receipt);
      w.wishlist = w.wishlist.filter((i) => i !== item);
      if (receipt.status === "held") {
        queue.deliveries.push({ owner: principal, receipt });
        await tx.put("queue", queue);
      }
      offer.stock--;
      offer.committed += offer.price;
      await tx.put("config", config);
      await save();
    }
  }

  if (action === "support" || action === "useVoucher") {
    account();
    const receipt = w.receipts.find((r) => r.id === cmd.id);
    check(receipt, "stale");
    const saveReceipt = async () => {
      // Keep the open support ticket and the wallet in the same transaction.
      if (receipt.support === "open") {
        const current = queue.deliveries.find(
          (x) => x.owner === principal && x.receipt.id === receipt.id,
        );
        if (current) current.receipt = receipt;
        else queue.deliveries.push({ owner: principal, receipt });
        await tx.put("queue", queue);
      }
      await save();
    };
    if (action === "support") {
      if (!receipt.support) {
        receipt.support = "open";
        await saveReceipt();
      }
    } else {
      check(
        receipt.item === "voucher" && receipt.status === "delivered",
        "unavailable",
      );
      if (!receipt.usedAt) {
        check(receipt.expires && now < receipt.expires, "expired");
        receipt.usedAt = now;
        await saveReceipt();
      }
    }
  }

  if (
    action === "review" ||
    action === "resolve" ||
    action === "acknowledge" ||
    action === "config"
  ) {
    check(admin && verified, "forbidden");
    if (action === "config") {
      if (cmd.rule) {
        const rule: RewardRules = cmd.rule;
        check(
          rule.day > rewardDay(now) &&
            z.iso.date().safeParse(rule.day).success &&
            rule.graduateBonus > rule.intermediateBonus &&
            !config.rules.some((x) => x.day === rule.day),
        );
        config.rules.push(rule);
      } else if (item) {
        check(
          cmd.stock !== undefined && cmd.price && cmd.enabled !== undefined,
        );
        const { committed, budget } = config.catalog[item];
        // Each pending order can still return one unit on refund.
        const held = queue.deliveries.filter(
          (x) => x.receipt.item === item && x.receipt.status === "held",
        ).length;
        check(
          (cmd.budget ?? budget) >= committed && cmd.stock + held <= maxStock,
          "unavailable",
        );
        config.catalog[item] = {
          committed,
          budget: cmd.budget ?? budget,
          stock: cmd.stock,
          price: cmd.price,
          enabled: cmd.enabled,
        };
      } else {
        check(
          (key === "awards" || key === "claims") && cmd.enabled !== undefined,
        );
        config[key] = cmd.enabled;
      }
    } else {
      const owner = cmd.owner;
      check(
        owner &&
          /^u:[a-f0-9-]{36}$/.test(owner) &&
          owner !== principal &&
          (action === "acknowledge" || cmd.approve !== undefined),
        "forbidden",
      );
      const wallet = await tx.get<Wallet | null>(owner, null);
      check(wallet, "stale");
      if (action === "review") {
        const event = wallet.events.find(
          (e) => e.kind === kind && e.key === key && e.status === "pending",
        );
        check(
          event &&
            queue.reviews.some(
              (x) =>
                x.owner === owner &&
                x.event.key === key &&
                x.event.kind === kind,
            ),
          "stale",
        );
        event.status = cmd.approve ? "approved" : "rejected";
        queue.reviews = queue.reviews.filter(
          (x) =>
            x.owner !== owner || x.event.kind !== kind || x.event.key !== key,
        );
      } else if (action === "acknowledge") {
        const receipt = wallet.receipts.find((r) => r.id === cmd.id);
        check(
          receipt && receipt.support === "open" && receipt.status !== "held",
          "stale",
        );
        receipt.support = "reviewed";
        queue.deliveries = queue.deliveries.filter(
          (x) => x.owner !== owner || x.receipt.id !== cmd.id,
        );
      } else {
        const receipt = wallet.receipts.find(
          (r) => r.id === cmd.id && r.status === "held",
        );
        check(receipt, "stale");
        receipt.status = cmd.approve ? "delivered" : "refunded";
        if (receipt.support === "open") receipt.support = "reviewed";
        if (
          cmd.approve &&
          (receipt.item === "promo" || receipt.item === "voucher")
        ) {
          receipt.expires = until(
            (receipt.item === "promo" ? 7 : 30) * 86400000,
          );
        }
        if (!cmd.approve) {
          config.catalog[receipt.item].stock++;
          config.catalog[receipt.item].committed -= receipt.cost;
        }
        queue.deliveries = queue.deliveries.filter(
          (x) => x.owner !== owner || x.receipt.id !== cmd.id,
        );
      }
      await tx.put("queue", queue);
      await tx.put(owner, wallet);
    }
    config.audit.unshift({
      at: now,
      actor: ownerHash,
      change: JSON.stringify({
        action,
        item,
        key: action === "config" ? key : undefined,
        kind,
        rule: cmd.rule,
        enabled: cmd.enabled,
        stock: cmd.stock,
        budget: cmd.budget,
        price: cmd.price,
        approve: cmd.approve,
      }),
    });
    await tx.put("config", config);
  }
  const p = preview();
  const state: RewardState = {
    ...totals(w.events),
    actor: digest(principal),
    userId: user ?? null,
    signed: !!user,
    verified,
    demo: actor.demo,
    label: actor.label,
    admin,
    balance: net(),
    history: w.events.slice(-20).reverse(),
    asOf: now,
    completed: w.events
      .filter(
        (e) =>
          ["discovery", "listing", "prepare"].includes(e.kind) ||
          (["game", "checkin"].includes(e.kind) &&
            rewardDay(e.at) === rewardDay(now)),
      )
      .map((e) => e.key),
    receipts: w.receipts,
    wishlist: w.wishlist,
    hidden: w.hidden,
    config: admin ? config : { ...config, audit: [] },
    referral: w.invite ?? null,
    merge: p
      ? {
          addedCoins: p.addedCoins,
          duplicates: p.duplicates,
          adjusted: p.adjusted,
          token: p.token,
          level: p.after.stage,
        }
      : null,
    reviews: admin ? queue.reviews : [],
    deliveries: admin ? queue.deliveries : [],
  };
  if (action === "export") state.history = w.events;
  return { state, code, cookie };
}
