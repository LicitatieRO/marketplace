"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import {
  ArrowUpRight,
  Bookmark,
  CheckCircle2,
  Compass,
  Gift,
  GraduationCap,
  History,
  Home,
  Medal,
  Palette,
  ScanLine,
  Ticket,
} from "lucide-react";
import { usePlatform } from "@/components/platform";
import { useRewards } from "@/components/use-rewards";
import { buildAccountSignInUrl } from "@/lib/security";
import {
  items,
  offers,
  type Item,
  type RewardState,
  type Command,
} from "@/lib/reward-catalog";
import { everyday } from "@/lib/rewards-engine";
import styles from "./rewards.module.css";

type Run = (command: Command) => Promise<boolean>;
type Props = { s: RewardState; run: Run };
const icons = {
  frame: Palette,
  slot: Compass,
  promo: Home,
  voucher: Ticket,
  gift: Gift,
  stamp: Medal,
  pack: GraduationCap,
};
const levels: readonly [string, string][] = [
  ["Începător", "Beginner"],
  ["Intermediar", "Intermediate"],
  ["Absolvent", "Graduate"],
] as const;
const labels: Record<string, [string, string]> = {
  checkin: ["Vizită", "Check-in"],
  prepare: ["Pregătire", "Preparation"],
  discovery: ["Descoperire", "Discovery"],
  game: ["Provocare", "Challenge"],
  listing: ["Anunț", "Listing"],
  referral: ["Invitație", "Referral"],
  lesson: ["Lecție", "Lesson"],
  pending: ["În evaluare", "In review"],
  approved: ["Aprobat", "Approved"],
  rejected: ["Respins", "Rejected"],
  held: ["Rezervat", "Held"],
  delivered: ["Livrat", "Delivered"],
  refunded: ["Restituit", "Refunded"],
};
const signIn = buildAccountSignInUrl("/rewards");
function Meter({
  label,
  value,
  max,
}: {
  label: string;
  value: number;
  max: number;
}) {
  return (
    <div>
      <label>
        {label}{" "}
        <strong>
          {value} / {max}
        </strong>
        <progress value={value} max={Math.max(max, 1)} />
      </label>
    </div>
  );
}
export default function Rewards() {
  const { t, language, viewer } = usePlatform();
  const { state: s, act, error, loading } = useRewards();
  const [tab, setTab] = useState(0);
  useEffect(() => {
    const showTransfer = () => {
      if (location.hash.startsWith("#transfer=")) setTab(3);
    };
    window.addEventListener("hashchange", showTransfer);
    const timer = window.setTimeout(showTransfer, 0);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("hashchange", showTransfer);
    };
  }, []);
  const [notice, setNotice] = useState("");
  const [dismissed, setDismissed] = useState("");
  const [code, setCode] = useState<{
    value: string;
    mode: string;
    actor: string;
  } | null>(null);
  useEffect(() => {
    const clear = () => {
      setCode(null);
      setNotice("");
    };
    document.addEventListener("visibilitychange", clear);
    return () => document.removeEventListener("visibilitychange", clear);
  }, []);
  const run: Run = async (command) => {
    setNotice("");
    const result = await act(command);
    if (!result) return false;
    if (result.code)
      setCode({
        value: result.code,
        mode: command.action,
        actor: result.state.actor,
      });
    if (command.action !== "sync") {
      const diff = result.state.balance - (s?.balance ?? 0);
      setNotice(
        t("Actualizat", "Updated") +
          (diff
            ? " · " + (diff > 0 ? "+" : "") + diff + " " + t("monede", "coins")
            : ""),
      );
    }
    return true;
  };
  const errors: Record<string, string> = {
    disabled: t(
      "Pilotul este oprit pe acest server.",
      "The pilot is disabled on this server.",
    ),
    stale: t(
      "Profilul sau oferta s-a schimbat. Verifică din nou.",
      "Profile or offer changed. Check again.",
    ),
    expired: t("Cod expirat sau folosit.", "Code expired or already used."),
    occupied: t(
      "Folosește un browser fără progres pentru restaurare.",
      "Restore in a browser with no progress.",
    ),
    overlay: t(
      "Ieși din modul demonstrativ de vizitator.",
      "Exit the simulated guest view.",
    ),
    verify: t("Verifică adresa de email.", "Verify your email address."),
    paused: t("Funcție suspendată.", "Feature paused."),
    slow: t(
      "Prea multe încercări. Așteaptă cinci minute.",
      "Too many attempts. Wait five minutes.",
    ),
    ineligible: t(
      "Verifică cerințele misiunii.",
      "Check the mission requirements.",
    ),
    unavailable: t(
      "Verifică soldul și stocul.",
      "Check your balance and availability.",
    ),
  };
  const tabs = [
    t("Misiuni", "Missions"),
    t("Magazin", "Store"),
    t("Activitate", "Activity"),
    t("Transfer", "Transfer"),
    ...(s?.admin ? [t("Administrare", "Manage")] : []),
  ];
  const owned = (i: Item) =>
    s?.receipts.some((r) => r.item === i && r.status === "delivered");
  return (
    <main className={styles.page} id="main">
      <div className={styles.intro}>
        <div>
          <small>LicitatieRO / {t("Simulare", "Simulation")}</small>
          <h1>{t("Recompense", "Rewards")}</h1>
        </div>
        <Link href="/academy">
          <GraduationCap /> {t("Academia", "Academy")}{" "}
          <ArrowUpRight size={16} />
        </Link>
      </div>
      <p>
        {t(
          "Pilot fără valoare reală. Poți explora fără cont. Revendicarea cere un cont verificat.",
          "Test rewards have no real value. Explore without an account. A verified account is required to redeem.",
        )}
      </p>
      {error && (
        <div role="alert">
          {errors[error] ??
            t(
              "Verifică activitatea înainte să reîncerci.",
              "Check your activity before retrying.",
            )}{" "}
          {error === "disabled" ? (
            <Link href="/academy">
              {t("Continuă practica liberă", "Continue free practice")}
            </Link>
          ) : (
            <button onClick={() => void run({ action: "sync" })}>
              {t("Actualizează", "Refresh")}
            </button>
          )}
        </div>
      )}
      {!s && !error && <p role="status">{t("Se încarcă…", "Loading…")}</p>}
      {s && (
        <div key={s.actor}>
          <section className={styles.hero}>
            <div>
              <small>{t("Monede disponibile", "Available coins")}</small>
              <div className={styles.amount}>
                <span>LR</span>
                {s.balance}
              </div>
              <div>
                {s.pending} {t("în așteptare", "pending")} · {s.xp} XP ·{" "}
                {s.streak} {t("zile consecutive", "day streak")}
              </div>
              <p className={owned("frame") ? styles.frame : undefined}>
                {s.label || t("Vizitator", "Guest")} ·{" "}
                {levels[s.stage][language === "ro" ? 0 : 1]}{" "}
                {s.stage >= 1 && " 🥈"} {s.stage >= 2 && " 🏆"}{" "}
                {owned("stamp") && " ◆ București"}
              </p>
            </div>
            <div>
              <Meter
                label={t("Astăzi", "Today")}
                value={s.everydayUsed}
                max={s.everydayLimit}
              />
              <Meter
                label={t("Academie", "Academy")}
                value={s.academyUsed}
                max={s.academyLimit}
              />
              <span>
                {t(
                  "Resetare la miezul nopții în București",
                  "Resets at midnight in Bucharest",
                )}{" "}
                · {s.carry} {t("reportate", "carried forward")}
              </span>
            </div>
          </section>
          {s.demo && (
            <p>
              {t(
                "Demonstrație locală. Progresul se pierde la repornirea serverului.",
                "Local demo. Progress resets when the server restarts.",
              )}
            </p>
          )}
          <div className={styles.notice} role="status" aria-live="polite">
            {loading ? t("Se verifică…", "Checking…") : notice}
          </div>
          <fieldset disabled={loading}>
            {s.merge && dismissed !== s.merge.token && (
              <section className={styles.box}>
                <h2>
                  {t("Adaugi progresul de vizitator?", "Add guest progress?")}
                </h2>
                <p>
                  {viewer?.email} · {s.balance} →{" "}
                  {s.balance + s.merge.addedCoins} {t("monede", "coins")} ·{" "}
                  {levels[s.merge.level][language === "ro" ? 0 : 1]}
                </p>
                <p>
                  {s.merge.duplicates}{" "}
                  {t("activități duplicate", "duplicate activities")} ·{" "}
                  {s.merge.adjusted}{" "}
                  {t("monede peste limite", "coins adjusted for limits")}
                </p>
                <button
                  onClick={() =>
                    void run({ action: "merge", token: s.merge?.token })
                  }
                >
                  {t("Confirmă combinarea", "Confirm merge")}
                </button>
                <button onClick={() => setDismissed(s.merge!.token)}>
                  {t("Păstrează separat", "Keep separate")}
                </button>
              </section>
            )}
            <nav aria-label={t("Recompense", "Rewards")}>
              {tabs.map((name, i) => (
                <button
                  key={i}
                  aria-pressed={tab === i}
                  onClick={() => {
                    setTab(i);
                    setCode(null);
                    setNotice("");
                  }}
                >
                  {name}
                </button>
              ))}
            </nav>
            {tab === 0 && <Missions s={s} run={run} />}
            {tab === 1 && <Shop s={s} run={run} />}
            {tab === 2 && (
              <section className={styles.box}>
                <h2>
                  <History /> {t("Activitate recentă", "Recent activity")}
                </h2>
                {[...s.receipts].reverse().map((r) => (
                  <details key={r.id}>
                    <summary>
                      {offers[r.item][language === "ro" ? 0 : 1]} · {r.cost} ·{" "}
                      {t(...labels[r.status])}
                    </summary>
                    <p>
                      {t("Referință", "Reference")} · {r.id}
                    </p>
                    {r.expires && (
                      <p>
                        {r.usedAt
                          ? t("Folosit", "Used")
                          : r.expires <= s.asOf
                            ? t("Expirat", "Expired")
                            : r.item === "promo"
                              ? t(
                                  "Promovat · simulare până la",
                                  "Promoted · simulated until",
                                )
                              : t("Valabil până la", "Valid until")}{" "}
                        {new Date(r.usedAt ?? r.expires).toLocaleString(
                          language === "ro" ? "ro-RO" : "en-GB",
                          { timeZone: "Europe/Bucharest" },
                        )}{" "}
                        · {t("București", "Bucharest")}
                      </p>
                    )}
                    {r.item === "voucher" &&
                      r.expires &&
                      r.expires > s.asOf &&
                      !r.usedAt && (
                        <button
                          onClick={() =>
                            void run({ action: "useVoucher", id: r.id })
                          }
                        >
                          {t(
                            "Simulează folosirea o singură dată",
                            "Simulate single use",
                          )}
                        </button>
                      )}
                    {r.support ? (
                      <p>
                        {r.support === "open"
                          ? t("În verificare", "Under review")
                          : t("Verificat", "Reviewed")}
                      </p>
                    ) : (
                      <button
                        onClick={() =>
                          void run({ action: "support", id: r.id })
                        }
                      >
                        {t(
                          "Solicită verificarea în pilot",
                          "Request pilot support",
                        )}
                      </button>
                    )}
                  </details>
                ))}
                {s.history.map((e, i) => (
                  <p key={i}>
                    {t(...labels[e.kind])} ·{" "}
                    {new Date(e.at).toLocaleString(
                      language === "ro" ? "ro-RO" : "en-GB",
                      { timeZone: "Europe/Bucharest" },
                    )}{" "}
                    {e.status && t(...labels[e.status])}
                  </p>
                ))}
                {!s.history.length && (
                  <p>{t("Începe cu o misiune.", "Try your first mission.")}</p>
                )}
                <button onClick={() => void run({ action: "hide" })}>
                  {s.hidden
                    ? t("Arată sugestii", "Show prompts")
                    : t("Ascunde sugestii", "Hide prompts")}
                </button>
                <button
                  onClick={async () => {
                    const r = await act({ action: "export" });
                    if (!r) return;
                    const a = document.createElement("a");
                    a.href = URL.createObjectURL(
                      new Blob(
                        [
                          JSON.stringify(
                            {
                              events: r.state.history,
                              receipts: r.state.receipts,
                              wishlist: r.state.wishlist,
                              hidden: r.state.hidden,
                            },
                            null,
                            2,
                          ),
                        ],
                        { type: "application/json" },
                      ),
                    );
                    a.download = "rewards.json";
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
                  }}
                >
                  {t("Descarcă datele", "Export my data")}
                </button>
              </section>
            )}
            {tab === 3 && (
              <Transfer
                s={s}
                run={run}
                code={code?.actor === s.actor ? code : null}
              />
            )}
            {tab === 4 && s.admin && <Admin s={s} run={run} />}
          </fieldset>
        </div>
      )}
    </main>
  );
}

function Missions({ s, run }: Props) {
  const { t } = usePlatform();
  const [answers, setAnswers] = useState([false, false, false]);
  const [wrong, setWrong] = useState("");
  const [properties, setProperties] = useState<{ id: string; title: string }[]>(
    [],
  );
  const [invite, setInvite] = useState("");
  const earn = (kind: string, key: string, proof?: unknown) =>
    run({ action: "earn", kind, key, proof });
  const has = (key: string) => s.completed.includes(key);
  const allowance = (kind: keyof typeof everyday) => {
    const { limit, award } = everyday[kind];
    const left = Math.min(
      limit - s.used[kind],
      s.everydayLimit - s.everydayUsed,
    );
    return (
      <p>
        {!s.config.awards
          ? t("Recompense suspendate", "Awards paused")
          : t(
              `Până la ${award} monede · ${left} disponibile azi`,
              `Up to ${award} coins · ${left} available today`,
            )}
      </p>
    );
  };
  useEffect(() => {
    if (!s.verified) return;
    const controller = new AbortController();
    fetch("/api/workspace", { signal: controller.signal, cache: "no-store" })
      .then((r) => r.json())
      .then((b) => setProperties(b.data?.properties ?? []))
      .catch(() => {});
    return () => controller.abort();
  }, [s.verified]);
  return (
    <div className={styles.grid}>
      <section>
        <small>{t("Ritmul tău", "Your pace")}</small>
        <h2>{t("Misiunea zilei", "Daily mission")}</h2>
        <p>
          {t(
            "Revino zilnic. O pauză nu îți ia monedele.",
            "Come back each day. Taking a break never costs coins.",
          )}
        </p>
        {allowance("checkin")}
        <button
          disabled={!!s.used.checkin || !s.config.awards}
          onClick={() => void earn("checkin", "daily")}
        >
          {s.used.checkin
            ? t("Înregistrat", "Checked in")
            : t("Înregistrează vizita", "Check in")}
        </button>
      </section>
      <section>
        <small>{t("Descoperire", "Discovery")}</small>
        <h2>{t("Compară două locuințe", "Compare two homes")}</h2>
        <p>
          {t(
            "Alege două anunțuri diferite și examinează condițiile.",
            "Choose two different listings and review the conditions.",
          )}
        </p>
        {allowance("discovery")}
        <Link href="/compare">
          {t("Compară", "Compare")} <ArrowUpRight size={16} />
        </Link>
        <Link href="/academy">
          {t("Exersează", "Practise")} <GraduationCap size={18} />
        </Link>
      </section>
      <section>
        <small>{t("Pregătire", "Preparation")}</small>
        <h2>{t("Înainte de ofertă", "Before bidding")}</h2>
        {allowance("prepare")}
        {[
          t("Am stabilit un buget", "I set a budget"),
          t("Am verificat documentele", "I checked the documents"),
          t("Am citit condițiile", "I read the conditions"),
        ].map((x, i) => (
          <label key={i}>
            <input
              type="checkbox"
              checked={answers[i]}
              onChange={() =>
                setAnswers(answers.map((a, j) => (j === i ? !a : a)))
              }
            />
            {x}
          </label>
        ))}
        <button
          disabled={
            !s.config.awards || !answers.every(Boolean) || has("checklist")
          }
          onClick={() => void earn("prepare", "checklist", answers)}
        >
          {has("checklist")
            ? t("Completat", "Done")
            : t("Am terminat", "Finish checklist")}
        </button>
        <Link href="/saved-searches">{t("Căutări", "Searches")}</Link>
        {s.verified && (
          <button
            disabled={!s.config.awards || has("search")}
            onClick={() => void earn("prepare", "search")}
          >
            {t("Verifică prima căutare salvată", "Check my first saved search")}
          </button>
        )}
      </section>
      {(["quiz", "compare"] as const).map((id, i) => (
        <section key={id}>
          <small>
            {t("Provocare", "Challenge")} 0{i + 1}
          </small>
          <h2>
            {i
              ? t(
                  "Care ofertă costă mai puțin în total?",
                  "Which offer costs less overall?",
                )
              : t(
                  "Buget 50.000 €. Următoarea ofertă 51.000 €.",
                  "€50,000 budget. Next bid €51,000.",
                )}
          </h2>
          {!has(id) && allowance("game")}
          {has(id) ? (
            <p>
              <CheckCircle2 />
              {t("Rezolvat azi", "Solved today")}
            </p>
          ) : (
            (i
              ? ["€40,000 + €2,500", "€41,000 + €500"]
              : [t("Mă opresc", "Stop"), t("Licitez", "Bid")]
            ).map((a, j) => (
              <button
                key={a}
                disabled={!s.config.awards}
                onClick={() => {
                  if (i !== j) return setWrong(id);
                  setWrong("");
                  void earn("game", id, i ? "total" : "stop");
                }}
              >
                {a}
              </button>
            ))
          )}
          {wrong === id && (
            <p role="status">
              {i
                ? t("Adună costurile suplimentare.", "Add the extra costs.")
                : t("Respectă limita aleasă.", "Stay within your budget.")}
            </p>
          )}
        </section>
      ))}
      <section>
        <small>{t("Proprietar", "Seller")}</small>
        <h2>{t("Anunț complet", "Complete listing")}</h2>
        <p>
          {t(
            "Trimite pentru evaluare o proprietate publicată. O singură recompensă pe proprietate.",
            "Submit a published property for review. One award per property.",
          )}
        </p>
        <p>
          {t(
            "100 de monede după aprobare · maximum două pe săptămână",
            "100 coins after approval · up to two per week",
          )}
        </p>
        {properties.map((p) => (
          <button
            key={p.id}
            disabled={!s.config.awards || has(p.id)}
            onClick={() => void earn("listing", p.id)}
          >
            {p.title}
          </button>
        ))}
        <Link href="/workspace">{t("Anunțurile mele", "My listings")}</Link>
      </section>
      <section>
        <small>{t("Comunitate", "Community")}</small>
        <h2>{t("Invită un prieten", "Invite a friend")}</h2>
        <p>
          {t(
            "50 de monede după aprobare · maximum patru pe lună",
            "50 coins after approval · up to four per month",
          )}
        </p>
        <p>
          {t(
            "Conturile noi pot introduce un cod în primele 7 zile, înaintea misiunii de căutare salvată. Recompensa necesită evaluare.",
            "New accounts can enter a code in the first 7 days before completing the saved search mission. Awards require review.",
          )}
        </p>
        {s.verified ? (
          <>
            {s.referral ? (
              <code>{s.referral}</code>
            ) : (
              <button onClick={() => void run({ action: "invite" })}>
                {t("Generează codul meu", "Generate my code")}
              </button>
            )}
            <label>
              {t("Cod primit", "Received code")}
              <input
                maxLength={12}
                value={invite}
                onChange={(e) => setInvite(e.target.value)}
              />
            </label>
            <button
              disabled={!invite}
              onClick={() => void run({ action: "accept", token: invite })}
            >
              {t("Acceptă invitația", "Accept invitation")}
            </button>
          </>
        ) : (
          <Link href={signIn}>{t("Intră în cont", "Sign in")}</Link>
        )}
      </section>
    </div>
  );
}

function Transfer({
  s,
  run,
  code,
}: Props & { code: { value: string; mode: string } | null }) {
  const { t } = usePlatform();
  const [token, setToken] = useState(() =>
    /^#transfer=[0-9A-F]{12}$/.test(window.location.hash)
      ? window.location.hash.slice(10)
      : "",
  );
  const origin = window.location.origin;
  useEffect(() => {
    const hash = window.location.hash;
    if (/^#transfer=[0-9A-F]{12}$/.test(hash)) {
      history.replaceState(null, "", "/rewards");
    }
  }, []);
  return (
    <section className={styles.box}>
      <h2>
        <ScanLine />
        {t("Continuă pe alt dispozitiv", "Continue on another device")}
      </h2>
      {s.signed ? (
        <p>
          {t(
            "Progresul este sincronizat cu contul tău.",
            "Progress syncs with your account.",
          )}
        </p>
      ) : (
        <>
          <p>
            {t(
              "Codurile sunt private. Transferul mută progresul pe noul dispozitiv. Codul de recuperare este de unică folosință. Salvează unul nou după restaurare.",
              "Keep your codes private. Transfer moves progress to the new device. Save a new single-use recovery code after restoring.",
            )}
          </p>
          <p>
            {t(
              "Progresul de vizitator expiră după 90 de zile de inactivitate.",
              "Guest progress expires after 90 days of inactivity.",
            )}
          </p>
          <button onClick={() => void run({ action: "transfer" })}>
            {t("Transfer prin QR", "QR transfer")}
          </button>
          <button onClick={() => void run({ action: "recovery" })}>
            {t("Cod de recuperare", "Recovery code")}
          </button>
          {code && (
            <div>
              {code.mode === "transfer" && origin && (
                <QRCodeSVG
                  value={origin + "/rewards#transfer=" + code.value}
                  size={160}
                  marginSize={3}
                />
              )}
              <code>{code.value}</code>
              {code.mode === "transfer"
                ? t("Valabil 5 minute", "Valid for 5 minutes")
                : t("Valabil 90 de zile", "Valid for 90 days")}
            </div>
          )}
          <label>
            {t(
              "Restaurează într-un browser fără progres",
              "Restore in a browser with no progress",
            )}
            <input
              value={token}
              maxLength={32}
              autoComplete="off"
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
          <button
            disabled={!token}
            onClick={async () => {
              if (await run({ action: "restore", token })) setToken("");
            }}
          >
            {t("Restaurează", "Restore")}
          </button>
          <Link href={signIn}>
            {t("Sincronizare cu un cont", "Sync with an account")}
          </Link>
        </>
      )}
    </section>
  );
}

function Shop({ s, run }: Props) {
  const { t, language } = usePlatform();
  const [chosen, setChosen] = useState<{
    item: Item;
    id: string;
    price: number;
  } | null>(null);
  const [filter, setFilter] = useState(false);
  const [family, setFamily] = useState("");
  const names: Record<Item, string> = {
    slot: t("Instrumente pentru cumpărători", "Buyer tools"),
    frame: t("Personalizare", "Profile"),
    pack: t("Academie", "Academy"),
    stamp: t("Colecții", "Collections"),
    promo: t("Proprietari", "Sellers"),
    voucher: t("Vouchere", "Vouchers"),
    gift: t("Cadouri", "Gifts"),
  };
  const visible = items.filter(
    (i) => (!family || i === family) && (!filter || s.wishlist.includes(i)),
  );
  const details: Record<Item, string> = {
    slot: t(
      "Cu cinci căutări salvate poți adăuga o a șasea. Aceleași limite de alerte.",
      "Available with five saved searches. Adds a sixth slot with the same alert limits.",
    ),
    frame: t(
      "Contur special pentru profilul din portofel.",
      "Custom border for your wallet profile.",
    ),
    stamp: t(
      "Simbol București pentru profil.",
      "A Bucharest emblem on your profile.",
    ),
    pack: t(
      "Exerciții suplimentare de strategie.",
      "Extra strategy exercises.",
    ),
    promo: t(
      "Etichetă simulată în istoricul tău timp de 7 zile, fără schimbarea ordinii.",
      "Simulated label in your history for 7 days, with no ranking changes.",
    ),
    voucher: t(
      "Voucher de test de unică folosință timp de 30 de zile, fără valoare comercială.",
      "Single-use test voucher valid for 30 days, with no commercial value.",
    ),
    gift: t(
      "Doar simulare. Nu se expediază produse.",
      "Test only. No goods shipped.",
    ),
  };
  return (
    <>
      <label>
        {t("Categorie", "Category")}
        <select value={family} onChange={(e) => setFamily(e.target.value)}>
          <option value="">{t("Toate categoriile", "All categories")}</option>
          {items.map((i) => (
            <option key={i} value={i}>
              {names[i]}
            </option>
          ))}
        </select>
      </label>
      <button aria-pressed={filter} onClick={() => setFilter(!filter)}>
        {t("Favorite", "Wishlist")} · {s.wishlist.length}
      </button>
      {!visible.length && (
        <p role="status">
          {t(
            "Nicio recompensă salvată în această selecție.",
            "No saved rewards in this selection.",
          )}
        </p>
      )}
      <div className={styles.grid}>
        {visible.map((item) => {
          const { price, stock, enabled, budget, committed } =
            s.config.catalog[item];
          const Icon = icons[item];
          const title = offers[item][language === "ro" ? 0 : 1];
          const r = s.receipts.find(
            (r) => r.item === item && r.status !== "refunded",
          );
          const available =
            enabled &&
            stock > 0 &&
            budget - committed >= price &&
            s.config.claims;
          return (
            <section key={item}>
              <div className={styles.line}>
                <Icon size={28} />
                <button
                  aria-label={t("Favorite", "Wishlist") + " " + title}
                  aria-pressed={s.wishlist.includes(item)}
                  onClick={() => void run({ action: "wish", item })}
                >
                  <Bookmark size={18} />
                </button>
              </div>
              <h2>{title}</h2>
              <p>{details[item]}</p>
              {r ? (
                <strong>
                  {t(...labels[r.status])}{" "}
                  {item === "slot" && (
                    <Link href="/saved-searches">
                      {t("Căutări", "Searches")}
                    </Link>
                  )}
                  {item === "pack" && (
                    <Link href="/academy">{t("Atelier", "Workshop")}</Link>
                  )}
                </strong>
              ) : !available ? (
                <span>
                  {t("Indisponibil în pilot", "Unavailable in pilot")}
                </span>
              ) : (
                <>
                  <Meter
                    label={t("Monede", "Coins")}
                    value={Math.min(s.balance, price)}
                    max={price}
                  />
                  {!s.verified ? (
                    <Link href={signIn}>
                      {t("Cont verificat necesar", "Verified account required")}
                    </Link>
                  ) : chosen?.item === item && chosen.price === price ? (
                    <>
                      <p>
                        {t("După revendicare", "After claiming")}:{" "}
                        {s.balance - price} LR
                      </p>
                      <button
                        onClick={async () => {
                          if (await run({ action: "claim", ...chosen }))
                            setChosen(null);
                        }}
                      >
                        {t("Confirmă", "Confirm")} · {price} LR
                      </button>
                      <button onClick={() => setChosen(null)}>
                        {t("Anulează", "Cancel")}
                      </button>
                    </>
                  ) : (
                    <button
                      disabled={s.balance < price}
                      onClick={() =>
                        setChosen({ item, id: crypto.randomUUID(), price })
                      }
                    >
                      {s.balance < price
                        ? t("Necesar", "Still needed") +
                          " " +
                          (price - s.balance)
                        : t("Revendică", "Redeem")}
                    </button>
                  )}
                </>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}

function Admin({ s, run }: Props) {
  const { t, language } = usePlatform();
  const { config } = s;
  return (
    <section className={styles.box}>
      <h2>{t("Administrare pilot", "Pilot management")}</h2>
      <p>
        {t(
          "Exclusiv simulare. Nu se trimit premii reale.",
          "Simulation only. No real goods are sent.",
        )}
      </p>
      {(["awards", "claims"] as const).map((key) => (
        <button
          key={key}
          aria-pressed={config[key]}
          onClick={() =>
            void run({ action: "config", key, enabled: !config[key] })
          }
        >
          {key} · {config[key] ? t("Oprește", "Pause") : t("Reia", "Resume")}
        </button>
      ))}
      <h3>{t("Cereri", "Requests")}</h3>
      {s.reviews.map(({ owner, event }) => (
        <p key={event.key}>
          {t(...labels[event.kind])} · {event.key} · {event.at}
          {[true, false].map((approve) => (
            <button
              key={String(approve)}
              onClick={() =>
                void run({
                  action: "review",
                  owner,
                  kind: event.kind,
                  key: event.key,
                  approve,
                })
              }
            >
              {approve ? t("Aprobă", "Approve") : t("Respinge", "Reject")}
            </button>
          ))}
        </p>
      ))}
      {s.deliveries.map(({ owner, receipt: r }) => (
        <p key={r.id}>
          {r.id} · {r.item}{" "}
          {r.support === "open" &&
            t("Solicitare de verificare", "Support requested")}
          {r.status !== "held" ? (
            <button
              onClick={() =>
                void run({ action: "acknowledge", owner, id: r.id })
              }
            >
              {t("Marchează verificat", "Mark reviewed")}
            </button>
          ) : (
            [true, false].map((approve) => (
              <button
                key={String(approve)}
                onClick={() =>
                  void run({ action: "resolve", id: r.id, owner, approve })
                }
              >
                {approve ? t("Livrat", "Delivered") : t("Restituie", "Refund")}
              </button>
            ))
          )}
        </p>
      ))}
      <details>
        <summary>{t("Catalog și stoc", "Inventory and pricing")}</summary>
        {items.map((item) => (
          <form
            key={item + JSON.stringify(config.catalog[item])}
            onSubmit={(e) => {
              e.preventDefault();
              const d = new FormData(e.currentTarget);
              void run({
                action: "config",
                item,
                stock: Number(d.get("stock")),
                budget: Number(d.get("budget")),
                price: Number(d.get("price")),
                enabled: d.has("enabled"),
              });
            }}
          >
            <h3>{offers[item][language === "ro" ? 0 : 1]}</h3>
            <label>
              {t("Monede", "Coins")}
              <input
                name="price"
                type="number"
                required
                min={1}
                max={100000}
                defaultValue={config.catalog[item].price}
              />
            </label>
            <label>
              {t("Buget simulat (monede)", "Simulation budget (coins)")} ·{" "}
              {config.catalog[item].committed} {t("angajate", "committed")}
              <input
                name="budget"
                type="number"
                required
                min={config.catalog[item].committed}
                max={1000000000}
                defaultValue={config.catalog[item].budget}
              />
            </label>
            <label>
              {t("Stoc", "Stock")}
              <input
                name="stock"
                type="number"
                required
                min={0}
                max={10000}
                defaultValue={config.catalog[item].stock}
              />
            </label>
            <label>
              <input
                name="enabled"
                type="checkbox"
                defaultChecked={config.catalog[item].enabled}
              />
              {t("Activ", "Enabled")}
            </label>
            <button>{t("Salvează", "Save")}</button>
          </form>
        ))}
      </details>
      <details>
        <summary>{t("Reguli viitoare", "Future rules")}</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const rule = Object.fromEntries(
              Array.from(new FormData(e.currentTarget), ([k, v]) => [
                k,
                k === "day" ? v : Number(v),
              ]),
            );
            void run({ action: "config", rule });
          }}
        >
          <label>
            {t("Valabil din", "Effective from")}
            <input type="date" name="day" required />
          </label>
          {Object.entries({
            dailyMax: 100,
            xpRate: 1,
            intermediateBonus: 50,
            graduateBonus: 100,
          }).map(([key, v]) => (
            <label key={key}>
              {key}
              <input
                name={key}
                type="number"
                min={1}
                required
                defaultValue={v}
              />
            </label>
          ))}
          <button>{t("Programează", "Schedule")}</button>
        </form>
      </details>
      <details>
        <summary>{t("Istoric modificări", "Change history")}</summary>
        {config.audit.map((a, i) => (
          <p key={i}>
            {a.at} · {a.actor.slice(0, 8)} · {a.change}
          </p>
        ))}
      </details>
    </section>
  );
}
