import { describe, expect, it } from "vitest";
import { calculate, previewMerge, rewardDay, type RewardEvent, type RewardRules } from "@/lib/rewards-engine";

const sunday = "2026-03-29T20:59:59Z";
const monday = "2026-03-29T21:00:00Z";
const tuesday = "2026-03-30T21:00:00Z";
const rules: RewardRules = {
  day: "2026-01-01", dailyMax: 100, xpRate: 1,
  intermediateBonus: 50, graduateBonus: 100, lessonCoins: 25,
};
function event(kind: string, key: string, at = sunday, status?: RewardEvent["status"]): RewardEvent {
  return { kind, key, at, status };
}
const core = ["budget", "clock", "conditions"].map(k => event("lesson", k));
const everyday = [
  event("discovery", "a,b"), event("discovery", "a,c"),
  event("prepare", "checklist"), event("prepare", "search"),
  event("checkin", "daily"), event("game", "quiz"), event("game", "compare"),
];

describe("Bucharest earning calendar", () => {
  it.each([
    ["2026-03-28T22:00:00Z", "2026-03-29T21:00:00Z", "2026-03-30"],
    ["2026-10-24T21:00:00Z", "2026-10-25T22:00:00Z", "2026-10-26"],
  ])("counts civil days on a DST weekend starting %s", (start, end, label) => {
    const justBefore = new Date(Date.parse(end) - 1).toISOString();
    const events = [start, justBefore, end].map(at => event("checkin", "daily", at));
    expect(rewardDay(start)).toBe(rewardDay(justBefore));
    expect(calculate(events, end)).toMatchObject({ day: label, coins: 20, streak: 2, everydayUsed: 10 });
    expect(calculate(events, "2026-11-01T10:00:00Z")).toMatchObject({ streak: 0, coins: 20 });
  });

  it("uses each day's policy, never reprices previous days", () => {
    const next = { ...rules, day: "2026-03-30", dailyMax: 50, intermediateBonus: 500 };
    expect(calculate(core, monday, [next])).toMatchObject({ coins: 80, academyLimit: 15, everydayLimit: 35 });
    expect(() => calculate([], monday, [{ ...rules, dailyMax: -1 }])).toThrow();
  });
});

describe("trusted eligible activity", () => {
  it("rejects malformed, future and unrelated receipts including live auction events", () => {
    const invalid = [
      event("bid", "1000"), event("discovery", "a,a"), event("discovery", "one"),
      event("checkin", "daily", "2026-03-29T16:00:00"), event("lesson", "unknown"),
      event("game", "bogus"), event("listing", " ", sunday, "approved"),
      event("prepare", "search", monday), event("game", "quiz", sunday, "rejected"),
    ];
    expect(calculate(invalid, sunday)).toEqual(calculate([], sunday));
  });

  it("preserves protected allowances, awards XP after daily exhaustion and ignores repeats", () => {
    const once = calculate(everyday, sunday);
    expect(once).toMatchObject({ coins: 60, xp: 70, everydayUsed: 60, academyLimit: 40 });
    expect(calculate([...everyday, ...everyday, event("discovery", "B,A")], sunday)).toEqual(once);
    expect(calculate([...everyday, event("lesson", "budget")], sunday).coins).toBe(70);
    expect(calculate([...everyday, ...everyday.map(e => ({ ...e, at: monday }))], monday))
      .toMatchObject({ coins: 90, used: { discovery: 0, prepare: 0, checkin: 10, game: 20 } });
  });

  it("holds the original period pending approval and frees rejected reservations", () => {
    const sales = ["a","b","c"].map(k => event("listing", k, sunday, "pending"));
    const next = event("listing", "d", monday, "approved");
    expect(calculate([...sales, next], monday)).toMatchObject({ coins: 100, pending: 200 });
    sales[0].status = "approved";
    sales[1].status = "rejected";
    expect(calculate([...sales, ...sales, next], monday)).toMatchObject({ coins: 200, pending: 100 });
    expect(calculate([...sales, next, event("listing", "B", monday, "approved")], monday).coins).toBe(200);
  });

  it("counts unique invitees monthly and properties weekly outside everyday limits", () => {
    const invites = ["a", "b", "c", "d", "e"].map(k => event("referral", k, sunday, "approved"));
    const listings = ["1", "2", "3"].map(k => event("listing", k, sunday, "approved"));
    expect(calculate([...everyday, ...invites, ...invites, ...listings], sunday)).toMatchObject({ coins: 460 });
    const first = "2026-03-31T21:00:00Z";
    expect(calculate([...invites, event("referral", "f", first, "approved")], first).coins).toBe(250);
  });
});

describe("Academy progression", () => {
  it("advances immediately, switches split at midnight and preserves distinct milestones", () => {
    expect(calculate([event("lesson", "assessment"), event("lesson", "costs")], sunday).coins).toBe(0);
    expect(calculate(core, sunday)).toMatchObject({ stage: 1, coins: 80, xp: 160, academyLimit: 40 });
    const advanced = [...core, event("lesson", "assessment", monday), event("lesson", "costs", monday)];
    expect(calculate(advanced, monday)).toMatchObject({ stage: 2, coins: 200, xp: 400, academyLimit: 30 });
    const repeat = event("lesson", "clock", tuesday);
    expect(calculate([...advanced, repeat, repeat], tuesday)).toMatchObject({
      coins: 200, xp: 402, stage: 2, academyLimit: 20, everydayLimit: 80,
    });
  });

  it("releases one day of carry once and converts only the displaced amount to XP", () => {
    const earned = calculate(core, sunday, [rules]);
    expect(earned).toMatchObject({ coins: 90, carry: 35, pending: 35, xp: 160 });
    const released = calculate(core, monday, [rules]);
    expect(released).toMatchObject({ coins: 120, academyUsed: 30, xp: 165, carry: 0, pending: 0 });
    expect(calculate(core, monday, [rules])).toEqual(released);
    expect(calculate(core, tuesday, [rules])).toMatchObject({ coins: 120, academyUsed: 0, xp: 165 });
  });

  it("caps a full queue and does not roll carry over twice", () => {
    const big = [{ ...rules, lessonCoins: 60 }];
    expect(calculate(core, sunday, big)).toMatchObject({ carry: 40, coins: 90 });
    expect(calculate(core, tuesday, big)).toMatchObject({ coins: 120, pending: 0, xp: 170 });
  });

  it("does not grant conversion XP for a policy change in isolation", () => {
    const events = core.slice(0, 2);
    const changed = { ...rules, dailyMax: 10, day: "2026-03-30" };
    expect(calculate(events, monday, [rules, changed])).toMatchObject({ coins: 44, xp: 40 });
  });
});

describe("confirmation preview", () => {
  it("shows duplicates separately from shared-cap adjustments and does not roll everyday excess", () => {
    const account = everyday.slice(0, 5);
    const guest = [everyday[0], ...everyday.slice(5)];
    const combined = previewMerge(account, guest, monday);
    expect(combined).toMatchObject({ addedCoins: 0, duplicates: 1, adjusted: 20, after: { everydayUsed: 0, coins: 60 } });
    expect(combined.after.xp).toBe(70);
    expect(previewMerge(combined.events, guest, monday).after).toEqual(combined.after);
    expect(account).toHaveLength(5);
  });

  it("preserves account history for guest awards earned after registration", () => {
    const account = everyday.map(e => ({ ...e, at: monday }));
    const preview = previewMerge(account, core, tuesday, sunday);
    expect(preview.after).toMatchObject({ coins: 140, stage: 1, academyLimit: 40 });
    expect(calculate(preview.events, "2026-04-01T14:00:00Z").academyLimit).toBe(30);
  });

  it("inherits historical guest levels for a new registration", () => {
    const guest = [...core, ...everyday.map(e => ({ ...e, at: monday }))];
    const preview = previewMerge([], guest, tuesday);
    expect(preview.after).toEqual(calculate(guest, tuesday));
  });

  it("does not reprice existing advancement bonuses after importing older practice", () => {
    const account = core.map(e => ({ ...e, at: monday }));
    const prices = [{ ...rules, day: "2026-03-30", intermediateBonus: 80, lessonCoins: 10 }];
    const preview = previewMerge(account, core, tuesday, sunday, prices);
    expect(preview.before.coins).toBe(110);
    expect(preview).toMatchObject({ duplicates: 3, adjusted: 0 });
    expect(preview.after).toMatchObject({ coins: 110, academyLimit: 30, xp: 166 });
    expect(previewMerge(preview.events, core, tuesday, sunday, prices).after).toEqual(preview.after);
  });

  it("does not let a guest overwrite an existing rejection or pending review", () => {
    const account = [event("listing", "prop", sunday, "rejected"), event("referral", "friend", sunday, "pending")];
    const guest = account.map(e => ({ ...e, status: "approved" as const }));
    expect(previewMerge(account, guest, monday)).toMatchObject({
      addedCoins: 0, duplicates: 2, after: { pending: 50, coins: 0 },
    });
  });
});
