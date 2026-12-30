import type { AcademySkill, Scenario } from "@/lib/academy";
import { lesson } from "@/lib/academy";

type Translate = (ro: string, en: string) => string;

export function skillsCopy(t: Translate) {
  return {
    budget: t("Respectă bugetul", "Stay on budget"),
    clock: t("Citește cronometrul", "Read the clock"),
    conditions: t("Verifică regulile", "Check the rules"),
    costs: t("Include costurile", "Allow for costs"),
    assessment: t("Proba finală", "Final assessment"),
  };
}

export function turnCopy(
  t: Translate,
  euros: (amount: number) => string,
  skill: AcademySkill,
  scenario: Scenario,
  index: number,
) {
  const { seed, budget } = scenario;
  const { turns, step, fees, ceiling, before } = lesson(skill, scenario);
  const { current, task } = turns[index];
  const next = euros(current + step);
  const rival = ["Mara", "Alex", "Dani"][seed % 3];
  const late = t(
    `${rival}, participant virtual, a oferit ${euros(ceiling)} cu ${before} s înainte de final.`,
    `${rival}, a virtual bidder, offered ${euros(ceiling)} with ${before}s left.`,
  );
  switch (task) {
    case "terms":
      return {
        label: t("Reguli de acces", "Entry rules"),
        prompt: seed % 2
          ? t("Într-o licitație cu acces pe bază de invitație, poți participa doar pentru că vezi anunțul?", "An auction is invite-only. Can you enter just because you can see the listing?")
          : t("La o licitație cu oferte confidențiale, poți vedea sumele celorlalți?", "In a sealed auction, can you see other bidders’ amounts?"),
        options: seed % 2
          ? [t("Da, anunțul e public", "Yes, the listing is public"), t("Nu, verific invitația", "No, I need an invitation")]
          : [t("Nu, ofertele sunt private", "No, the amounts are private"), t("Da, înainte de închidere", "Yes, before closing")],
        why: t("Accesul și vizibilitatea ofertelor sunt reguli diferite. Exercițiul continuă cu o licitație ascendentă publică.", "Entry rules and bid visibility are separate. Continue with a public ascending practice auction."),
      };
    case "firstBid":
      return {
        label: t("Prima ofertă", "Opening move"),
        prompt: t("Alege cea mai mică ofertă virtuală permisă de pasul licitației.", "Choose the smallest virtual bid allowed by the bid increment."),
        options: [next, euros(current + 2 * step)],
        why: t(`Adaugi un pas, adică ${euros(step)}. Oferta minimă este ${next}.`, `Add one increment of ${euros(step)}. The minimum bid is ${next}.`),
      };
    case "deadline":
      return {
        label: t("Ofertă târzie", "Late bid"),
        prompt: late + " " + t("Prima prelungire folosește o fereastră de 120 s. Cât timp mai ai după ofertă?", "The first extension uses a 120s window. How much time remains after the bid?"),
        options: [`${before} s`, "120 s"],
        why: t("Cronometrul revine la 120 s după oferta târzie. Plafonul total de prelungire este de 30 de minute.", "The late bid resets the clock to 120s. Extensions are capped at 30 minutes in total."),
      };
    case "ceiling":
      return {
        label: t("Buget total", "All-in budget"),
        prompt: t(`Rezervă ${euros(fees)} pentru costuri fictive. Cât poți oferi cel mult?`, `Keep ${euros(fees)} for fictional costs. What is your highest affordable bid?`),
        options: [euros(budget), euros(ceiling)],
        why: t(`Scazi costurile din buget. Poți oferi cel mult ${euros(ceiling)}.`, `Subtract costs from your budget. Your ceiling is ${euros(ceiling)}.`),
      };
    case "stop":
      return {
        label: t("Decizia ta", "Your decision"),
        prompt: late + " " + t("Cronometrul a revenit la 120 s. Care este alegerea potrivită pentru bugetul tău?", "The clock has reset to 120s. Which choice respects your budget?"),
        options: [t(`Ofer virtual ${next}`, `Bid ${next} in practice`), t("Mă opresc", "Walk away")],
        why: t(`Următoarea ofertă ar costa în total ${euros(current + step + fees)}, peste bugetul de ${euros(budget)}. E prudent să te oprești.`, `The next bid would cost ${euros(current + step + fees)} in total, over your ${euros(budget)} budget. Walking away protects your limit.`),
      };
  }
}
