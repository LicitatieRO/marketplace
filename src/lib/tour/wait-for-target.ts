import { TOUR_TARGET_WAIT_MS } from "./constants";

const tourSelector = (target: string): string => `[data-tour="${target}"]`;

export function selectorForTourTarget(target: string): string {
  const trimmed = target.trim();
  if (
    trimmed.startsWith("[") ||
    trimmed.startsWith(".") ||
    trimmed.startsWith("#")
  ) {
    return trimmed;
  }
  if (trimmed.startsWith("data-tour=")) {
    return `[${trimmed}]`;
  }
  return tourSelector(trimmed);
}

export type WaitForTargetResult =
  | { ok: true; element: Element; selector: string }
  | { ok: false; reason: "timeout" | "missing" };

function isElementVisible(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function tryFind(
  selectors: string[],
): { element: Element; selector: string } | null {
  for (const raw of selectors) {
    const sel = selectorForTourTarget(raw);
    const el = document.querySelector(sel);
    if (el && isElementVisible(el)) return { element: el, selector: sel };
  }
  return null;
}

export function waitForTarget(
  selectors: string[],
  timeoutMs: number = TOUR_TARGET_WAIT_MS,
): Promise<WaitForTargetResult> {
  if (typeof document === "undefined") {
    return Promise.resolve({ ok: false, reason: "missing" });
  }
  if (selectors.length === 0) {
    return Promise.resolve({ ok: false, reason: "missing" });
  }

  const primary = selectors[0]!;
  const fallbacks = selectors.slice(1);
  const primaryOnlyMs = Math.min(
    timeoutMs,
    Math.max(2_500, Math.floor(timeoutMs * 0.75)),
  );

  const immediate = tryFind([primary]);
  if (immediate) {
    return Promise.resolve({ ok: true, ...immediate });
  }

  return new Promise((resolve) => {
    let settled = false;
    const started = Date.now();
    const finish = (result: WaitForTargetResult) => {
      if (settled) return;
      settled = true;
      observer?.disconnect();
      window.clearInterval(interval);
      window.clearTimeout(timeout);
      resolve(result);
    };

    const tick = () => {
      const elapsed = Date.now() - started;
      if (elapsed < primaryOnlyMs || fallbacks.length === 0) {
        const found = tryFind([primary]);
        if (found) finish({ ok: true, ...found });
        return;
      }
      const found = tryFind(selectors);
      if (found) finish({ ok: true, ...found });
    };

    const observer = new MutationObserver(tick);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
    });

    const interval = window.setInterval(tick, 120);
    const timeout = window.setTimeout(
      () => finish({ ok: false, reason: "timeout" }),
      timeoutMs,
    );
    tick();
  });
}