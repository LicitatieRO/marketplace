/**
 * Simulation ledger. Input receipts are private, server-approved records. The
 * caller verifies the actor, action, campaign and entitlement before appending.
 * Replace a review's status on its original record. Never accept event history
 * from the browser. Redemption holds and debits live in a separate ledger.
 */
export type RewardEvent = {
  kind: string;
  key: string;
  at: string;
  status?: "pending" | "approved" | "rejected";
  /** Imports keep their earning date but cannot backdate an account promotion. */
  mergedAt?: string;
  accountFrom?: string;
};

export type RewardRules = {
  day: string;
  dailyMax: number;
  xpRate: number;
  intermediateBonus: number;
  graduateBonus: number;
  lessonCoins?: number;
};

const pilot: RewardRules = {
  day: "0001-01-01", dailyMax: 100, xpRate: 1,
  intermediateBonus: 50, graduateBonus: 100, lessonCoins: 10,
};
const dayFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Bucharest", year: "numeric", month: "2-digit", day: "2-digit",
});

function instant(iso: string) {
  // A local timestamp with no offset gives different answers on different hosts.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(iso)) return NaN;
  return Date.parse(iso);
}

export function rewardDay(iso: string): string {
  return dayFormat.format(instant(iso));
}

// Day labels are civil dates. Never add 24 hours to a Bucharest timestamp.
function shift(day: string, delta: number) {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function policy(versions: RewardRules[]) {
  const sorted = [pilot, ...versions].sort((a, b) => b.day.localeCompare(a.day));
  for (const v of sorted) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.day) || shift(v.day, 0) !== v.day ||
        ![v.dailyMax, v.xpRate, v.intermediateBonus, v.graduateBonus, v.lessonCoins ?? 10]
          .every(n => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000)) {
      throw new RangeError("Invalid reward policy");
    }
  }
  return (day: string) => sorted.find(v => v.day <= day) ?? pilot;
}

const core = ["budget", "clock", "conditions"];
const lessons = new Set([...core, "assessment", "costs"]);
export const everyday = {
  discovery: { award: 10, limit: 20 },
  prepare: { award: 15, limit: 30 },
  checkin: { award: 10, limit: 10 },
  game: { award: 10, limit: 20 },
};

function identity({ kind, key }: RewardEvent, day: string) {
  if (typeof key !== "string" || !key.trim() || key.length > 200) return null;
  switch (kind) {
    case "checkin": return key === "daily" ? "daily:" + day : null;
    case "game": return ["quiz", "compare"].includes(key) ? day + ":game:" + key : null;
    case "lesson": return lessons.has(key) ? day + ":lesson:" + key : null;
    case "prepare": return ["checklist", "search"].includes(key) ? "prepare:" + key : null;
    case "discovery": {
      const ids = key.toLowerCase().split(",").map(id => id.trim()).sort();
      return ids.length >= 2 && ids.length <= 3 && ids.every(Boolean) && new Set(ids).size === ids.length
        ? "discovery:" + ids.join(",") : null;
    }
    // Require canonical property or invited-account IDs, not listing/share IDs.
    case "listing":
    case "referral": return kind + ":" + key.trim().toLowerCase();
    default: return null;
  }
}

function receipts(events: RewardEvent[], now: string, seen = new Set<string>()) {
  const cutoff = instant(now);
  let duplicates = 0;
  const rows = [];
  for (const event of events) {
    const time = instant(event.at);
    if (!Number.isFinite(time) || time > cutoff) continue;
    if (event.mergedAt && !(instant(event.mergedAt) <= cutoff && instant(event.mergedAt) >= time)) continue;
    const day = dayFormat.format(time);
    const id = identity(event, day);
    if (!id) continue;
    if (seen.has(id)) { duplicates++; continue; }
    seen.add(id);
    rows.push({ event, day, time });
  }
  return { rows, duplicates, seen };
}

function contributions(events: RewardEvent[]) {
  const reserved = new Map<string, number>();
  let coins = 0, pending = 0, xp = 0;
  // Account reservations precede guest imports even if a guest acted earlier.
  for (const { kind, status, at } of events) {
    if ((kind !== "listing" && kind !== "referral") || status === "rejected") continue;
    const day = rewardDay(at);
    const weekday = new Date(day + "T00:00:00Z").getUTCDay();
    const listing = kind === "listing";
    const period = listing ? shift(day, -((weekday + 6) % 7)) : day.slice(0, 7);
    const count = reserved.get(period) ?? 0;
    if (count >= (listing ? 2 : 4)) continue;
    const amount = listing ? 100 : 50;
    reserved.set(period, count + 1);
    if (status === "approved") { coins += amount; xp += amount; }
    else pending += amount;
  }
  return { coins, pending, xp };
}

function level(skills: Set<string>) {
  if (!core.every(id => skills.has(id))) return 0;
  return skills.has("assessment") ? 2 : 1;
}

function allowance(day: string, stage: number, version: RewardRules) {
  const academyLimit = Math.floor(version.dailyMax * (4 - stage) / 10);
  return {
    day, academyLimit, everydayLimit: version.dailyMax - academyLimit,
    academyUsed: 0, everydayUsed: 0,
    used: { discovery: 0, prepare: 0, checkin: 0, game: 0 },
  };
}

// Mastery follows confirmation order. A pre-existing account bonus must
// never be repriced when an older guest lesson arrives after confirmation.
function mastery(events: RewardEvent[], version: (day: string) => RewardRules) {
  const skills = new Set<string>();
  const learned = new Map<string, { event: RewardEvent; earned: string; recognized: string }>();
  const valid = new Set<RewardEvent>();
  let coins = 0, xp = 0;
  const lessons = events.filter(e => e.kind === "lesson")
    .sort((a, b) => instant(a.mergedAt ?? a.at) - instant(b.mergedAt ?? b.at));
  for (const event of lessons) {
    const { key } = event;
    const prior = level(skills);
    if ((key === "costs" || key === "assessment") && !prior) continue;
    valid.add(event);
    if (skills.has(key)) continue;
    skills.add(key);
    const earned = rewardDay(event.at);
    const recognized = rewardDay(event.mergedAt ?? event.at);
    learned.set(key, { event, earned, recognized });
    const stage = level(skills);
    if (stage > prior) {
      const config = version(earned);
      coins += stage === 1 ? config.intermediateBonus : config.graduateBonus;
      xp += stage === 1 ? 100 : 200;
    }
  }
  function stageAtStart(day: string) {
    const active = new Set<string>();
    for (const [skill, { event, earned, recognized }] of learned) {
      // Earlier guest history applies before registration. During the account's
      // lifetime a newly imported skill takes effect after the merge-day reset.
      if (recognized < day || (event.accountFrom && earned < day && day < event.accountFrom)) {
        active.add(skill);
      }
    }
    return level(active);
  }
  return { skills, learned, valid, coins, xp, stageAtStart };
}

/** Pure replay, including elapsed midnights. Gross coins exclude pending reviews and carry. */
export function calculate(events: RewardEvent[], now: string, rules: RewardRules[] = []) {
  const today = rewardDay(now);
  const version = policy(rules);
  const { rows } = receipts(events, now);
  const reviewed = contributions(rows.map(row => row.event));
  const history = rows.filter(({ event }) =>
    event.kind !== "listing" && event.kind !== "referral" && (!event.status || event.status === "approved"));
  history.sort((a, b) => a.time - b.time);

  const study = mastery(history.map(row => row.event), version);
  const { skills, stageAtStart } = study;
  let coins = reviewed.coins + study.coins, xp = reviewed.xp + study.xp, carry = 0;
  let streak = 0, lastCheckin = "";
  let current = allowance(history[0]?.day ?? today, 0, version(history[0]?.day ?? today));

  function advance(day: string) {
    if (day === current.day) return;
    if (carry > 0) {
      const next = shift(current.day, 1);
      const nextRules = version(next);
      const stage = stageAtStart(next);
      const nextLimit = allowance(next, stage, nextRules).academyLimit;
      const credit = Math.min(nextLimit, carry);
      coins += credit;
      // Only a promotion converts overflow to XP. A smaller policy budget
      // alone is not an educational achievement.
      const unchanged = allowance(next, stageAtStart(current.day), nextRules).academyLimit;
      xp += Math.max(0, Math.min(unchanged, carry) - credit) * nextRules.xpRate;
      current = allowance(day, stageAtStart(day), version(day));
      if (next === day) current.academyUsed = credit;
      carry = 0;
    } else {
      current = allowance(day, stageAtStart(day), version(day));
    }
  }

  for (const { day, event } of history) {
    advance(day);
    const { kind, key } = event;
    if (kind === "lesson") {
      if (!study.valid.has(event)) continue;
      if (study.learned.get(key)?.event !== event) {
        xp += 2; // at most one practice receipt per day and skill
        continue;
      }
      const config = version(day);
      const award = config.lessonCoins ?? 10;
      const granted = Math.min(award, current.academyLimit - current.academyUsed);
      current.academyUsed += granted;
      coins += granted;
      carry = Math.min(current.academyLimit, carry + award - granted);
      xp += 20;
      continue;
    }
    const category = kind as keyof typeof everyday;
    const { award, limit } = everyday[category];
    const granted = Math.min(award, limit - current.used[category], current.everydayLimit - current.everydayUsed);
    current.used[category] += granted;
    current.everydayUsed += granted;
    coins += granted;
    xp += 10;
    if (category === "checkin") {
      streak = lastCheckin === shift(day, -1) ? streak + 1 : 1;
      lastCheckin = day;
    }
  }
  advance(today);
  if (lastCheckin && lastCheckin < shift(today, -1)) streak = 0;
  return {
    ...current, coins, xp, streak, skills: [...skills], stage: level(skills),
    carry, pending: reviewed.pending + carry,
  };
}

export function previewMerge(
  account: RewardEvent[], guest: RewardEvent[], now: string, registeredAt?: string, rules: RewardRules[] = [],
) {
  const existing = receipts(account, now);
  const incoming = receipts(guest, now, existing.seen);
  const first = existing.rows.reduce((day, row) => row.day < day ? row.day : day, rewardDay(now));
  const accountFrom = registeredAt ? rewardDay(registeredAt) : first;
  const inherit = !existing.rows.length && (!registeredAt || accountFrom === rewardDay(now));
  const imports = incoming.rows.map(({ event }) => inherit ? { ...event } : { ...event, mergedAt: now, accountFrom });
  const events = [...account, ...imports];
  const before = calculate(account, now, rules);
  const after = calculate(events, now, rules);
  const addedCoins = after.coins - before.coins;
  // Practice on separate days still earns XP. The first-mastery coin award,
  // however, is a duplicate, not a reduction caused by the daily allowance.
  const overlap = new Set<string>();
  const unique = imports.filter(e => {
    if (e.kind !== "lesson" || !before.skills.includes(e.key)) return true;
    overlap.add(e.key);
    return false;
  });
  const duplicates = incoming.duplicates + overlap.size;
  const adjusted = Math.max(0, calculate(unique, now, rules).coins - addedCoins);
  return { events, before, after, addedCoins, duplicates, adjusted };
}
