"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePlatform } from "./platform";
import { readDualGuestView } from "./account-switcher";
import type { Command, RewardState } from "@/lib/reward-catalog";

type Reply = { state: RewardState; code?: string };
const starts = new Map<string, Promise<Reply>>();
async function send(input: Command): Promise<Reply> {
  const res = await fetch("/api/rewards", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}
// Share the first response so StrictMode mounts cannot mint competing cookies.
function sync(identity: string) {
  const request =
    starts.get(identity) ??
    send({ action: "sync" }).finally(() => {
      starts.delete(identity);
    });
  starts.set(identity, request);
  return request;
}
export function useRewards() {
  const { viewer, configured } = usePlatform();
  const identity = viewer?.id ?? "";
  const [snapshot, setSnapshot] = useState<{
    identity: string;
    state: RewardState;
  } | null>(null);
  const state = snapshot?.identity === identity ? snapshot.state : null;
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const busy = useRef(false);
  const run = useCallback(
    async (input: Command): Promise<Reply | null> => {
      if (busy.current && input.action !== "sync") return null;
      const ticket = ++seq.current;
      busy.current = true;
      setLoading(true);
      setError(null);
      try {
        if (configured && readDualGuestView()) throw Error("overlay");
        const result =
          input.action === "sync" ? await sync(identity) : await send(input);
        if (seq.current !== ticket) return null;
        if (configured && (result.state.userId ?? "") !== identity)
          throw Error("stale");
        setSnapshot({ identity, state: result.state });
        return result;
      } catch (e) {
        if (ticket === seq.current) {
          const reason = e instanceof Error ? e.message : "offline";
          if (
            input.action === "sync" ||
            reason === "stale" ||
            reason === "overlay" ||
            reason === "disabled"
          )
            setSnapshot(null);
          setError(reason);
        }
        return null;
      } finally {
        if (ticket === seq.current) {
          setLoading(false);
          busy.current = false;
        }
      }
    },
    [identity, configured],
  );
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) void run({ action: "sync" });
    };
    const visibility = () => {
      if (document.hidden) {
        seq.current++;
        setSnapshot(null);
      } else refresh();
    };
    refresh();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pageshow", refresh);
    const timer = setInterval(() => {
      if (!busy.current) refresh();
    }, 120000);
    const invalidate = () => {
      seq.current++;
    };
    return () => {
      invalidate();
      clearInterval(timer);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [run]);
  const act = useCallback(
    (input: Command) => run({ ...input, actor: state?.actor }),
    [state?.actor, run],
  );
  const earn = useCallback(
    async (kind: string, key: string, proof?: unknown) =>
      !!(await act({ action: "earn", kind, key, proof })),
    [act],
  );
  return { state, earn, loading, error, act };
}

export function CompareReward({ ids }: { ids: string[] }) {
  const { t } = usePlatform();
  const { state, earn, loading, error } = useRewards();
  if (!state || state.hidden || ids.length < 2 || !state.config.awards)
    return null;
  const key = ids.slice(0, 2).sort().join(",");
  const done = state.completed.includes(key);
  return (
    <aside>
      <button
        type="button"
        className="button secondary"
        disabled={loading || done}
        onClick={() => void earn("discovery", key)}
      >
        {done
          ? t("Comparație înregistrată", "Comparison recorded")
          : t(
              "Finalizează misiunea de comparare",
              "Complete comparison mission",
            )}
      </button>{" "}
      <a href="/rewards">{t("Recompense", "Rewards")}</a>
      {error && <span role="alert">{t("Reîncearcă", "Retry")}</span>}
    </aside>
  );
}
