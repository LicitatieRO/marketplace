import { describe, expect, it } from "vitest";
import {
  ACADEMY_SKILLS, CORE_SKILLS, academyStage, increment, isAcademySkill, lesson,
  optionIndex, validateLessonProof, validScenario, type AcademySkill,
} from "@/lib/academy";
import { turnCopy } from "@/components/academy-copy";

function solve(skill: AcademySkill, seed = 0, price = 83000) {
  const scenario = { seed, price, budget: price + 4 * increment(price, seed) };
  const { turns } = lesson(skill, scenario);
  return { ...scenario, answers: turns.map((turn, index) => optionIndex(seed, index, turn.correct)) };
}

describe("Academy practice", () => {
  it("uses the complete set of core lessons before graduation", () => {
    expect(academyStage(["assessment", "budget", "budget", "conditions"])).toBe(0);
    expect(academyStage([...CORE_SKILLS, "costs"])).toBe(1);
    expect(academyStage([...CORE_SKILLS, "assessment"])).toBe(2);
    expect(isAcademySkill("auction")).toBe(false);
  });

  it.each(ACADEMY_SKILLS)("checks every answer for %s", skill => {
    for (const price of [500, 3000, 83000, 104500, 10000000000]) {
      for (const seed of [0, 1, 2, 17, 999999]) {
        const proof = solve(skill, seed, price);
        expect(validateLessonProof(skill, proof)).toBe(true);
        expect(validateLessonProof(skill, { ...proof, answers: proof.answers.slice(1) })).toBe(false);
        for (const index of proof.answers.keys()) {
          const answers = [...proof.answers];
          answers[index] = Number(!answers[index]);
          expect(validateLessonProof(skill, { ...proof, answers })).toBe(false);
        }
      }
    }
  });

  it("rejects malformed or out-of-range proofs", () => {
    const valid = solve("clock");
    for (const patch of [{ price: NaN }, { price: 0 }, { seed: -1 }, { seed: 1.5 },
      { budget: valid.price }, { budget: valid.budget + 1 }, { budget: Number.MAX_SAFE_INTEGER }]) {
      expect(validScenario({ ...valid, ...patch })).toBe(false);
    }
    for (const proof of [null, 1, [], {}, "ok", { ...valid, answers: [true, false] }])
      expect(validateLessonProof("clock", proof)).toBe(false);
    expect(validateLessonProof("wrong", valid)).toBe(false);
  });

  it("uses a turn-based 120s practice clock and rewards stopping at the budget", () => {
    const proof = solve("assessment");
    const { turns, fees, ceiling, step } = lesson("assessment", proof);
    expect(turns.map(turn => turn.task)).toEqual(["terms", "ceiling", "firstBid", "deadline", "stop"]);
    expect(turns.at(-2)?.seconds).toBeLessThan(120);
    expect(turns.at(-1)?.seconds).toBe(120);
    expect(ceiling + fees).toBe(proof.budget);
    expect(ceiling + step + fees).toBeGreaterThan(proof.budget);
    const stop = turnCopy((_, en) => en, String, "assessment", proof, 4);
    expect(stop.options[turns[4].correct]).toBe("Walk away");
    expect(stop.why).toContain(String(ceiling + step + fees));
  });

  it("uses bilingual prompts and distinct options at each step", () => {
    for (const seed of [1, 2]) {
      const proof = solve("assessment", seed);
      const { turns } = lesson("assessment", proof);
      turns.forEach((_, i) => {
        const ro = turnCopy(ro => ro, String, "assessment", proof, i);
        const en = turnCopy((_, en) => en, String, "assessment", proof, i);
        expect(ro.prompt).not.toEqual(en.prompt);
        expect(ro.why).not.toEqual(en.why);
        expect(en.options[0]).not.toEqual(en.options[1]);
      });
    }
  });
});
