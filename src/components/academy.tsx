"use client";

import Link from "next/link";
import { Award, BookOpen, CheckCircle, Clock3, Dices, GraduationCap, House, ShieldCheck } from "lucide-react";
import { useRef, useState } from "react";
import { useRewards } from "@/components/use-rewards";
import { usePlatform } from "@/components/platform";
import { money } from "@/lib/format";
import {
  ACADEMY_SKILLS, CORE_SKILLS, increment, isAcademySkill, lesson, optionIndex, validScenario,
  type AcademySkill, type LessonProof,
} from "@/lib/academy";
import { AcademyWorkshop } from "./academy-workshop";
import { skillsCopy, turnCopy } from "./academy-copy";
import css from "./academy.module.css";

type Mode = "guided" | "dynamic" | "listing";
type Snapshot = { id: string; title: string; price: number; monthly: boolean };
type Props = { listings: Snapshot[]; initialId: string; missing: boolean };
type Draft = LessonProof & { mode: Mode; skill: AcademySkill; listing: string };

export function Academy(props: Props) {
  const { viewer } = usePlatform();
  return <Practice key={viewer?.id ?? "guest"} {...props} />;
}

function Practice({ listings, initialId, missing }: Props) {
  const { t, language, viewer } = usePlatform();
  const { state, earn, loading, error } = useRewards();
  const [mode, setMode] = useState<Mode>(initialId ? "listing" : "guided");
  const [listing, setListing] = useState(initialId || listings[0]?.id || "");
  const [skill, setSkill] = useState<AcademySkill>("budget");
  const [seed, setSeed] = useState(0);
  const [units, setUnits] = useState(4);
  const [answers, setAnswers] = useState<number[] | null>(null);
  const [review, setReview] = useState(false);
  const [saved, setSaved] = useState<"idle" | "pending" | "ok" | "fail">("idle");
  const [notice, setNotice] = useState("");
  const focus = useRef<HTMLHeadingElement>(null);

  const snapshot = listings.find(row => row.id === listing);
  const price = mode === "listing" ? snapshot?.price ?? 0 : mode === "dynamic" ? 55000 + (seed % 85) * 1000 : 83000;
  const step = increment(price, seed);
  const budget = price + step * units;
  const scenario = { seed, price, budget };
  const simulation = lesson(skill, scenario);
  const skills = state?.skills ?? [];
  const ready = CORE_SKILLS.every(id => skills.includes(id));
  const mastered = CORE_SKILLS.filter(id => skills.includes(id)).length;
  const stage = state?.stage ?? 0;
  const advanced = skill === "assessment" || skill === "costs";
  const canRecord = error !== "disabled" && (!advanced || ready);
  const hasWorkshop = state?.receipts.some(entry => entry.item === "pack" && entry.status === "delivered");
  const index = answers ? answers.length - Number(review) : 0;
  const turn = simulation.turns[index];
  const euros = (amount: number) => money(amount * 100, language);
  const question = turnCopy(t, euros, skill, scenario, index);
  const correct = optionIndex(seed, index, turn.correct);
  const passed = review && answers?.[index] === correct;
  const last = index === simulation.turns.length - 1;
  const copy = skillsCopy(t);
  const storage = "lr-academy-v1:" + (viewer?.id ?? "guest");
  const title = mode === "listing" ? snapshot?.title : mode === "guided"
    ? t("Apartament la parc", "Park apartment")
    : [t("Studio în centru", "City studio"), t("Casă cu grădină", "Garden house"), t("Loft la mansardă", "Attic loft")][seed % 3];

  function moveFocus() {
    requestAnimationFrame(() => focus.current?.focus());
  }

  function store(next: number[] | null) {
    try {
      if (next === null) sessionStorage.removeItem(storage);
      else sessionStorage.setItem(storage, JSON.stringify({
        ...scenario, answers: next, mode, listing: mode === "listing" ? listing : "", skill,
      } satisfies Draft));
    } catch {
      setNotice(t("Browserul nu poate păstra această încercare.", "This browser cannot save this attempt."));
    }
  }

  function resume() {
    try {
      const draft: Draft = JSON.parse(sessionStorage.getItem(storage) || "null");
      if (!draft || !validScenario(draft) || !isAcademySkill(draft.skill) ||
        !["guided", "dynamic", "listing"].includes(draft.mode) ||
        (draft.mode === "listing" && !listings.some(item => item.id === draft.listing && item.price === draft.price)) ||
        (draft.mode === "guided" && draft.price !== 83000) ||
        (draft.mode === "dynamic" && draft.price !== 55000 + (draft.seed % 85) * 1000) ||
        !Array.isArray(draft.answers)) throw new Error();
      const { turns } = lesson(draft.skill, draft);
      if (draft.answers.length >= turns.length ||
        !turns.slice(0, draft.answers.length).every((item, i) => draft.answers[i] === optionIndex(draft.seed, i, item.correct))) throw new Error();
      setMode(draft.mode);
      setSkill(draft.skill);
      if (draft.mode === "listing") setListing(draft.listing);
      setSeed(draft.seed);
      setUnits((draft.budget - draft.price) / increment(draft.price, draft.seed));
      setAnswers(draft.answers);
      setNotice("");
      moveFocus();
    } catch {
      setNotice(t("Nu există o încercare de reluat în această filă sau anunțul s-a schimbat.", "No attempt to resume in this tab, or the listing has changed."));
    }
  }

  async function record(trace: number[]) {
    if (!state || loading) { setSaved("fail"); return; }
    setSaved("pending");
    try {
      const ok = await earn("lesson", skill, { ...scenario, answers: trace });
      setSaved(ok ? "ok" : "fail");
      if (ok) store(null);
    } catch {
      setSaved("fail");
    }
  }

  function choose(position: number) {
    if (!answers || review) return;
    const updated = [...answers, position];
    setAnswers(updated);
    setReview(true);
    if (position === correct && last && canRecord) void record(updated);
    moveFocus();
  }

  function leave() {
    setReview(false);
    setAnswers(null);
    setSaved("idle");
    setNotice("");
    store(null);
    moveFocus();
  }

  const modes = [
    { id: "guided", icon: BookOpen, text: t("Lecție ghidată", "Guided lesson") },
    { id: "dynamic", icon: Dices, text: t("Provocare nouă", "Fresh challenge") },
    { id: "listing", icon: House, text: t("După un anunț", "From a listing") },
  ] as const;

  return (
    <main id="main" className={`page-width ${css.page}`}>
      <header className={css.hero}>
        <div>
          <span className={css.tag}><GraduationCap size={19} aria-hidden />{t("Academia LicitatieRO", "LicitatieRO Academy")}</span>
          <h1>{t("Învață când să te oprești", "Know when to walk away")}</h1>
          <p>{t("Alege un buget și ia decizii fără bani reali. Primești puncte pentru ce înveți, chiar și când renunți.", "Choose a budget and practise without real money. Learn by making decisions, even when you walk away.")}</p>
        </div>
        <div className={css.progress}>
          <strong><Award aria-hidden size={18}/>{[t("Începător", "Beginner"), t("Intermediar", "Intermediate"), t("Absolvent", "Graduate")][stage]}</strong>
          <progress value={mastered} max={3} aria-label={t("Lecții de bază", "Core lessons")} />
          <span>{mastered}/3 {t("lecții de bază", "core lessons")}</span>
          <Link href="/rewards">{t("Vezi recompensele", "View rewards")} →</Link>
        </div>
      </header>

      <section className={css.panel}>
        <span className={css.flag}><ShieldCheck aria-hidden size={17}/>{t("Simulare • Nicio ofertă reală", "Practice • No real bids")}</span>
        {answers === null ? <>
          <h2 tabIndex={-1} ref={focus}>{t("Alege cum exersezi", "Choose how to practise")}</h2>
          <div className={css.options}>
            {modes.map(({ id, text, icon: Icon }) => (
              <button key={id} type="button" aria-pressed={mode === id} onClick={() => {
                setMode(id);
                setSeed(id === "dynamic" ? Math.floor(Math.random() * 999998) + 1 : 0);
                setUnits(id === "dynamic" ? Math.floor(Math.random() * 10) + 3 : 4);
                setNotice("");
              }}><Icon size={20} aria-hidden/>{text}</button>
            ))}
          </div>
          {missing && <p role="status">{t("Anunț indisponibil pentru exercițiu. Alege alt scenariu.", "This listing is unavailable for practice. Choose another scenario.")}</p>}
          {mode === "dynamic" && <button type="button" onClick={() => {
            setSeed(value => (value + 1) % 999999);
            setUnits(n => n === 12 ? 3 : n + 1);
          }}>{t("Schimbă scenariul", "Shuffle scenario")}</button>}
          {mode === "listing" && (listings.length ? <label>
            {t("Anunț public • Preț rotunjit în euro", "Public listing • Price rounded to whole euros")}
            <select value={listing} onChange={event => setListing(event.target.value)}>
              {listings.map(item => <option key={item.id} value={item.id}>{item.title} · {euros(item.price)}{item.monthly && t("/lună", "/month")}</option>)}
            </select>
          </label> : <p role="status">{t("Nu sunt anunțuri disponibile. Încearcă lecția ghidată.", "No listings available. Try a guided lesson.")}</p>)}
          <div className={css.options}>
            <label>{t("Abilitate", "Skill")}
              <select value={skill} onChange={event => { if (isAcademySkill(event.target.value)) setSkill(event.target.value); }}>
                {ACADEMY_SKILLS.map(id => <option key={id} value={id}>{skills.includes(id) ? "✓ " : ""}{copy[id]}</option>)}
              </select>
            </label>
            {price > 0 && <label>{t("Buget virtual", "Virtual budget")}
              <select value={units} onChange={event => setUnits(Number(event.target.value))}>
                {Array.from({ length: 10 }, (_, i) => i + 3).map(n => <option key={n} value={n}>{euros(price + step * n)}</option>)}
              </select>
            </label>}
          </div>
          {price > 0 && <p><b>{title}</b> · {euros(price)} {mode === "listing" && snapshot?.monthly ? t("pe lună", "per month") : t("total", "total")} · {t("Pas", "Increment")} {euros(step)}</p>}
          <p>{t("Licitație ascendentă fictivă, pe rânduri. Doar titlul și prețul de pornire pot proveni din catalog. Rezultatul nu este o estimare de preț.", "Fictional, turn-based ascending auction. Only the title and starting price may come from the catalogue. The result is not a forecast.")}</p>
          <p role="status">{error === "disabled" ? t("Doar exercițiu. Recompensele sunt dezactivate.", "Practice only. Rewards are disabled.")
            : state ? t(`Disponibile azi în Academie: ${Math.max(0, state.academyLimit - state.academyUsed)} monede. Reportarea este estimativă. La avansare, surplusul devine XP.`, `Academy coins available today: ${Math.max(0, state.academyLimit - state.academyUsed)}. Carryover is an estimate. On promotion, any overflow converts to XP.`)
            : t("Poți exersa și fără un sold disponibil.", "You can practise without an available balance.")}</p>
          {!ready && advanced && <p>{t("Pentru credit avansat, termină întâi lecțiile despre buget, timp și reguli.", "For advanced credit, finish budget, clock and rules first.")}</p>}
          {skills.includes(skill) && <p>{t("Ai dobândit deja această abilitate. Repetă pentru feedback și XP eligibil.", "You already mastered this skill. Repeat for feedback and eligible XP.")}</p>}
          <div className={css.options}>
            <button type="button" className={css.primary} disabled={!price} onClick={() => {
              setAnswers([]);
              setNotice("");
              store([]);
              moveFocus();
            }}>{t("Începe simularea", "Start practice")}</button>
            <button type="button" onClick={resume}>{t("Reia în această filă", "Resume in this tab")}</button>
          </div>
          {hasWorkshop && <AcademyWorkshop />}
        </> : <>
          <h2 ref={focus} tabIndex={-1}>{copy[skill]} · {index + 1}/{simulation.turns.length}</h2>
          <p><strong>{title}</strong> · {mode === "listing" && snapshot?.monthly ? t("Chirie lunară", "Monthly rent") : t("Preț total", "Total price")}</p>
          <dl className={css.figures}>
            <div><dt>{t("Buget virtual", "Virtual budget")}</dt><dd>{euros(budget)}</dd></div>
            <div><dt>{t("Preț virtual", "Practice price")}</dt><dd>{euros(turn.current)}</dd></div>
            <div><dt>{t("Pas", "Increment")}</dt><dd>{euros(step)}</dd></div>
            <div><dt><Clock3 size={15} aria-hidden/> {t("Timp simulat", "Practice clock")}</dt><dd>{turn.seconds} s</dd></div>
          </dl>
          {simulation.fees > 0 && <p>{t("Cost suplimentar fictiv", "Fictional extra cost")} · {euros(simulation.fees)}</p>}
          {review ? <>
            <h3>{passed ? t("Corect", "Correct") : t("Mai încearcă", "Try again")}</h3>
            <p>{question.why}</p>
            {passed && last && <p role="status">
              {saved === "pending" ? t("Se verifică rezultatul…", "Checking result…")
                : saved === "ok" ? t("Exercițiu înregistrat. Verifică progresul în recompense.", "Practice recorded. See your progress in Rewards.")
                : saved === "fail" ? t("Înregistrarea nu a fost confirmată. Verifică progresul înainte de a reîncerca.", "Result unconfirmed. Check your progress before retrying.")
                : t("Exercițiu terminat.", "Practice complete.")}
            </p>}
            {passed && last && saved === "fail" && <button type="button" disabled={loading} onClick={() => void record(answers)}>{t("Reîncearcă salvarea", "Retry saving")}</button>}
            {(!passed || !last) && <button className={css.primary} type="button" onClick={() => {
              const next = passed ? answers : answers.slice(0, -1);
              setAnswers(next);
              setReview(false);
              store(next);
              moveFocus();
            }}>{passed ? t("Continuă", "Continue") : t("Încearcă din nou", "Try again")}</button>}
          </> : <>
            <h3>{question.label}</h3>
            {mode === "guided" && <p className={css.tip}>{t("Indiciu", "Hint")} · {{
              firstBid: t("Adaugă un singur pas la preț.", "Add just one increment to the price."),
              terms: t("Anunțurile publice pot avea condiții de acces și oferte private.", "A public listing may have entry conditions and private offers."),
              deadline: t("O ofertă târzie repornește fereastra de 120 s.", "A late bid restarts the 120s window."),
              ceiling: t("Pune deoparte costurile înainte de a calcula suma.", "Set costs aside before calculating the amount."),
              stop: t("Compară oferta următoare plus costurile cu bugetul.", "Compare the next bid plus costs with your budget."),
            }[turn.task]}</p>}
            <p>{question.prompt}</p>
            <div className={css.options}>
              {[0, 1].map(position => <button key={position} type="button" onClick={() => choose(position)}>
                {question.options[optionIndex(seed, index, position)]}
              </button>)}
            </div>
          </>}
          <button type="button" disabled={saved === "pending"} onClick={leave}>
            {last && passed && <CheckCircle aria-hidden size={17}/>}
            {last && passed ? t("Alege alt exercițiu", "Choose another lesson") : t("Încheie exercițiul", "Exit practice")}
          </button>
        </>}
        {answers !== null && <Link className={css.wallet} href="/rewards">{t("Vezi recompensele", "View rewards")} →</Link>}
        {notice && <p role="status">{notice}</p>}
      </section>
    </main>
  );
}
