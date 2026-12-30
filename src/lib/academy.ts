// All figures are fictional, whole euros. No auction identifiers, clocks or writes.
export const CORE_SKILLS = ["budget", "clock", "conditions"] as const;
export const ACADEMY_SKILLS = [...CORE_SKILLS, "costs", "assessment"] as const;
export type AcademySkill = (typeof ACADEMY_SKILLS)[number];
export type Scenario = { price: number; seed: number; budget: number };
export type LessonProof = Scenario & { answers: number[] };

export function isAcademySkill(id: string): id is AcademySkill {
  return ACADEMY_SKILLS.some(skill => skill === id);
}

export function academyStage(skills: readonly string[]): 0 | 1 | 2 {
  if (!CORE_SKILLS.every(skill => skills.includes(skill))) return 0;
  return skills.includes("assessment") ? 2 : 1;
}

export function increment(price: number, seed: number) {
  const scale = price < 2000 ? 10 : price < 20000 ? 50 : price < 100000 ? 250 : 500;
  return scale * (1 + seed % 3);
}

export function validScenario({ price, seed, budget }: Scenario) {
  return Number.isSafeInteger(seed) && seed >= 0 && seed <= 999999 &&
    Number.isSafeInteger(price) && price >= 1 && price <= 10_000_000_000 &&
    Number.isSafeInteger(budget) && budget >= price + 3 * increment(price, seed) &&
    budget <= price + 12 * increment(price, seed) &&
    (budget - price) % increment(price, seed) === 0;
}

type Task = "terms" | "firstBid" | "deadline" | "ceiling" | "stop";
export interface Turn {
  task: Task;
  current: number;
  seconds: number;
  correct: number;
}

export function lesson(skill: AcademySkill, { price, seed, budget }: Scenario) {
  const step = increment(price, seed);
  const fees = skill === "costs" || skill === "assessment" ? step : 0;
  const ceiling = budget - fees;
  const before = 25 + seed % 60;
  const turns: Turn[] = [];
  // The clock is turn-based. One simulated rival moves to the learner's
  // ceiling in the last two minutes, restarting a 120-second window.
  function add(task: Task, current: number, seconds: number, expected: number) {
    turns.push({ task, current, seconds, correct: expected });
  }
  if (skill === "conditions" || skill === "assessment")
    add("terms", price, 180, seed % 2);
  if (fees) add("ceiling", price, 180, 1);
  if (skill === "budget" || skill === "assessment")
    add("firstBid", price, 145, 0);
  if (skill === "clock" || skill === "assessment")
    add("deadline", ceiling, before, 1);
  add("stop", ceiling, 120, 1);
  return { turns, step, fees, ceiling, before };
}

// The answer index is based on the displayed order, which varies per case.
// Validate the whole decision trace before a simulated award. The rewards
// service separately enforces eligibility, caps, stage and replay rules.
export function optionIndex(seed: number, index: number, position: number) {
  return (position + seed + index) % 2;
}

export function validateLessonProof(id: string, proof: unknown): boolean {
  if (!isAcademySkill(id) || !proof || typeof proof !== "object") return false;
  const candidate = proof as LessonProof;
  if (!validScenario(candidate) || !Array.isArray(candidate.answers)) return false;
  const { turns } = lesson(id, candidate);
  return candidate.answers.length === turns.length && turns.every((turn, index) =>
    candidate.answers[index] === optionIndex(candidate.seed, index, turn.correct)
  );
}
