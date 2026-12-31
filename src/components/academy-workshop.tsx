"use client";

import { useState } from "react";
import { usePlatform } from "@/components/platform";
import { money } from "@/lib/format";
import css from "./academy.module.css";

// Extra case studies for the optional workshop. No wallet mutation or real valuation.
export function AcademyWorkshop() {
  const { t, language } = usePlatform();
  const [caseIndex, setCaseIndex] = useState(0);
  const [fees, setFees] = useState(3);
  const [reserve, setReserve] = useState(2);
  const cases = [
    { title: t("Studio cu renovare", "Studio renovation"), budget: 65000, ask: 59000, step: 500 },
    { title: t("Apartament de familie", "Family apartment"), budget: 112000, ask: 101500, step: 1000 },
    { title: t("Casă la periferie", "Outskirts house"), budget: 203000, ask: 193000, step: 1500 },
  ];
  const { budget, ask, step } = cases[caseIndex];
  const euros = (n: number) => money(n * 100, language);
  const cost = Math.round(budget * fees / 100);
  const buffer = Math.round(budget * reserve / 100);
  const available = budget - cost - buffer;
  const increments = Math.max(0, Math.floor((available - ask) / step));
  return (
    <details className={css.workshop}>
      <summary>{t("Atelier de strategie", "Strategy workshop")}</summary>
      <p>{t("Laborator virtual. Modifică rezervele și vezi câți pași simulați îți permiți. Toate sumele sunt fictive.", "Virtual lab. Adjust your reserves to see how many simulated increments fit. Every amount is fictional.")}</p>
      <label>{t("Studiu de caz", "Case study")}
        <select value={caseIndex} onChange={event => setCaseIndex(Number(event.target.value))}>
          {cases.map(({ title }, i) => <option key={i} value={i}>{title}</option>)}
        </select>
      </label>
      <p>{t("Buget", "Budget")} {euros(budget)} · {t("Preț", "Price")} {euros(ask)} · {t("Pas", "Increment")} {euros(step)}</p>
      <label>{t("Costuri fictive", "Fictional costs")} ({fees}%) · {euros(cost)}
        <input type="range" min="0" max="10" value={fees} onChange={e => setFees(Number(e.target.value))} />
      </label>
      <label>{t("Rezervă", "Buffer")} ({reserve}%) · {euros(buffer)}
        <input type="range" min="0" max="20" value={reserve} onChange={e => setReserve(Number(e.target.value))} />
      </label>
      <output>{t("Buget disponibil", "Available budget")} {euros(available)}. {increments
        ? t(`Îți permiți ${increments} pași întregi, până la ${euros(ask + step * increments)}.`, `You can afford ${increments} full increments, up to ${euros(ask + step * increments)}.`)
        : t("Următorul pas depășește bugetul disponibil.", "The next increment exceeds your available budget.")}</output>
    </details>
  );
}
