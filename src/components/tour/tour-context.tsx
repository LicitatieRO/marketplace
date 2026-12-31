"use client";

import {
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { usePlatform } from "@/components/platform";
import { tourUi, translate } from "@/lib/i18n";
import {
  TOUR_DEMO_LISTING_ID,
  TOUR_MOBILE_MAX_WIDTH,
} from "@/lib/tour/constants";
import {
  prefetchBuyerTourListingId,
  resolveTourStepRoute,
} from "@/lib/tour/pick-listing";
import {
  computeDesktopDialogStyle,
  cookieBannerInsetPx,
  measureElementRect,
  scrollTargetForTourStep,
  waitForVisibleRect,
  type SpotlightRect,
} from "@/lib/tour/tour-layout";
import { hasOwnerTourSession } from "@/lib/tour/owner-session";
import {
  initialTourState,
  tourReducer,
  type TourState,
} from "@/lib/tour/reducer";
import { bodyForStep, buildTargetSelectors } from "@/lib/tour/resolve-targets";
import {
  BUYER_TOUR_STEPS,
  OWNER_TOUR_STEPS,
  stepsForTour,
} from "@/lib/tour/steps";
import {
  clearTourResume,
  markTourCompleted,
  mergeTourStorage,
  readTourStorage,
  setTourResume,
} from "@/lib/tour/storage";
import type { TourKind, TourStepDefinition, TourStepPlacement } from "@/lib/tour/types";
import { handleTourDialogTabKey } from "@/lib/tour/focus-trap";
import { OPEN_COOKIE_PREFERENCES_EVENT, OPTIONAL_CONTENT_CHANGED_EVENT } from "@/lib/optional-content-events";
import { waitForTarget } from "@/lib/tour/wait-for-target";

type TourContextValue = {
  startTour: (tour: TourKind, stepIndex?: number) => void;
  resumeTour: () => void;
  forceOff: () => void;
  storage: ReturnType<typeof readTourStorage>;
  entryLabel: string;
  running: boolean;
};

const TourContext = createContext<TourContextValue | null>(null);

export function useProductTour() {
  const ctx = useContext(TourContext);
  if (!ctx) throw new Error("Tour provider missing");
  return ctx;
}

function currentLocationPath(): string {
  if (typeof window === "undefined") return "/";
  return `${window.location.pathname}${window.location.search}`;
}

function routeMatches(stepRoute: string | undefined, location: string): boolean {
  if (!stepRoute) return true;
  const [stepPath, stepQuery] = stepRoute.split("?");
  const [locPath, locQuery = ""] = location.split("?");
  if (stepPath !== locPath) return false;
  if (!stepQuery) return true;
  const want = new URLSearchParams(stepQuery);
  const have = new URLSearchParams(locQuery);
  for (const [key, value] of want.entries()) {
    if (have.get(key) !== value) return false;
  }
  return true;
}

function placementForStep(
  step: TourStepDefinition,
  mobile: boolean,
): TourStepPlacement | "sheet" {
  if (mobile && step.mobilePlacement) return step.mobilePlacement;
  if (!mobile && step.desktopPlacement) return step.desktopPlacement;
  return step.placement;
}

function clipPathForRect(rect: SpotlightRect | null, interactive: boolean): string | undefined {
  if (!rect) return undefined;
  const pad = 6;
  const t = Math.max(0, rect.top - pad);
  const l = Math.max(0, rect.left - pad);
  const r = l + rect.width + pad * 2;
  const b = t + rect.height + pad * 2;
  // Only B8 should pass pointer events through to the highlighted facts.
  const rule = interactive ? "evenodd" : "nonzero";
  return `polygon(${rule}, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, ${l}px ${t}px, ${r}px ${t}px, ${r}px ${b}px, ${l}px ${b}px, ${l}px ${t}px)`;
}

export function TourProvider({ children }: { children: ReactNode }) {
  const { language, t, viewer } = usePlatform();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const locationQuery = searchParams.toString();
  const mounted = typeof window !== "undefined";
  const [storage, setStorage] = useState(() => readTourStorage());
  const [state, dispatch] = useReducer(
    (prev: TourState, action: Parameters<typeof tourReducer>[1]) => {
      const tour =
        action.type === "START"
          ? action.tour
          : action.type === "RESUME"
            ? action.tour
            : prev.tour;
      return tourReducer(prev, action, stepsForTour(tour));
    },
    initialTourState,
  );
  const steps = useMemo(() => stepsForTour(state.tour), [state.tour]);
  const step = steps[state.stepIndex];
  const running = state.status === "running";
  const total = steps.length;
  const isFirst = state.stepIndex <= 0;
  const isLast = state.stepIndex >= total - 1;
  const [targetRect, setTargetRect] = useState<SpotlightRect | null>(null);
  const [tourLauncher, setTourLauncher] = useState<HTMLButtonElement | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const navKeyRef = useRef<string | null>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const stepInitialFocusRef = useRef<number | null>(null);
  const tourListingIdRef = useRef(TOUR_DEMO_LISTING_ID);
  const tourListingPromiseRef = useRef(Promise.resolve());
  const [buyerTourListingEpoch, setBuyerTourListingEpoch] = useState(0);
  const activeTargetRef = useRef<Element | null>(null);
  const resolvedStepIdRef = useRef<string | null>(null);
  const viewerRef = useRef(viewer);
  useEffect(() => {
    viewerRef.current = viewer;
  }, [viewer]);
  const [desktopDialogStyle, setDesktopDialogStyle] = useState<
    { top: number; left: number } | undefined
  >();
  const [cookieLayoutTick, setCookieLayoutTick] = useState(0);

  const refreshStorage = useCallback(() => {
    setStorage(readTourStorage());
  }, []);

  const stripTourQuery = useCallback(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("tour")) return;
    url.searchParams.delete("tour");
    const next = `${url.pathname}${url.search}${url.hash}`;
    router.replace(next);
  }, [router]);

  const persistSkip = useCallback(() => {
    if (state.status !== "running") return;
    const saved = setTourResume(state.tour, state.stepIndex);
    setStorage(saved);
    refreshStorage();
    if (state.dontShowAgain) {
      const dismissed = mergeTourStorage({ dismissed: true });
      setStorage(dismissed);
      refreshStorage();
    }
  }, [refreshStorage, state.dontShowAgain, state.status, state.stepIndex, state.tour]);

  const persistDone = useCallback(() => {
    const saved = markTourCompleted(state.tour);
    setStorage(saved);
    refreshStorage();
    if (state.tour === "owner") {
      setToast(translate(language, ...tourUi.ownerDoneToast));
      window.setTimeout(() => setToast(null), 2500);
    }
  }, [language, refreshStorage, state.tour]);

  useEffect(() => {
    if (state.status !== "running" || state.tour !== "buyer") return;
    tourListingPromiseRef.current = prefetchBuyerTourListingId((id) => {
      tourListingIdRef.current = id;
    });
  }, [state.status, state.tour]);

  const primeBuyerTourListing = useCallback(() => {
    tourListingIdRef.current = TOUR_DEMO_LISTING_ID;
    return prefetchBuyerTourListingId((id) => {
      tourListingIdRef.current = id;
    }).then(() => {
      setBuyerTourListingEpoch((n) => n + 1);
    });
  }, []);

  const startTour = useCallback(
    (tour: TourKind, stepIndex = 0) => {
      returnFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      clearTourResume();
      refreshStorage();
      const launch = () => dispatch({ type: "START", tour, stepIndex });
      if (tour === "buyer") {
        tourListingPromiseRef.current = primeBuyerTourListing().then(launch);
        return;
      }
      launch();
    },
    [primeBuyerTourListing, refreshStorage],
  );

  const resumeTour = useCallback(() => {
    const saved = readTourStorage();
    if (!saved.resume) return;
    if (saved.resume.tour === "buyer") {
      tourListingPromiseRef.current = primeBuyerTourListing();
    }
    dispatch({
      type: "RESUME",
      tour: saved.resume.tour,
      stepIndex: saved.resume.step,
    });
  }, [primeBuyerTourListing]);

  const endTour = useCallback(() => {
    persistSkip();
    dispatch({ type: "SKIP" });
    setTargetRect(null);
    returnFocusRef.current?.focus();
    stripTourQuery();
  }, [persistSkip, stripTourQuery]);

  const finishTour = useCallback(() => {
    persistDone();
    dispatch({ type: "DONE" });
    setTargetRect(null);
    returnFocusRef.current?.focus();
    stripTourQuery();
  }, [persistDone, stripTourQuery]);

  const entryLabel = useMemo(() => {
    const resume = storage.resume;
    if (resume) {
      const totalFor = resume.tour === "buyer" ? BUYER_TOUR_STEPS.length : OWNER_TOUR_STEPS.length;
      return translate(language, ...tourUi.resumeTour(resume.step + 1, totalFor));
    }
    return translate(language, ...tourUi.takeTour);
  }, [language, storage.resume]);

  useEffect(() => {
    const mqMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const mqMobile = window.matchMedia(`(max-width: ${TOUR_MOBILE_MAX_WIDTH}px)`);
    const apply = () => {
      setReducedMotion(mqMotion.matches);
      setMobile(mqMobile.matches);
    };
    apply();
    mqMotion.addEventListener("change", apply);
    mqMobile.addEventListener("change", apply);
    return () => {
      mqMotion.removeEventListener("change", apply);
      mqMobile.removeEventListener("change", apply);
    };
  }, []);

  const measureTarget = useCallback(
    async (
      element: Element,
      layout?: { mobileSheet: boolean; stepId?: string },
    ) => {
      await scrollTargetForTourStep(
        element,
        layout ?? { mobileSheet: false },
        reducedMotion,
      );
      if (activeTargetRef.current !== element) return;
      await waitForVisibleRect(element);
      if (activeTargetRef.current === element) setTargetRect(measureElementRect(element));
    },
    [reducedMotion],
  );

  const measureActiveTarget = useCallback(
    (element: Element) => {
      const useMobileSheet =
        mobile &&
        step &&
        placementForStep(step, true) === "sheet" &&
        !state.targetMissing;
      return measureTarget(
        element,
        useMobileSheet
          ? { mobileSheet: true, stepId: step.id }
          : { mobileSheet: false },
      );
    },
    [measureTarget, mobile, state.targetMissing, step],
  );

  useEffect(() => {
    const onCookieLayout = () => {
      setCookieLayoutTick((n) => n + 1);
      const el = activeTargetRef.current;
      if (el && document.documentElement.contains(el)) {
        void measureActiveTarget(el);
      }
    };
    window.addEventListener(OPTIONAL_CONTENT_CHANGED_EVENT, onCookieLayout);
    window.addEventListener("resize", onCookieLayout);
    return () => {
      window.removeEventListener(OPTIONAL_CONTENT_CHANGED_EVENT, onCookieLayout);
      window.removeEventListener("resize", onCookieLayout);
    };
  }, [measureActiveTarget]);

  const advanceStep = useCallback(() => {
    if (isLast) finishTour();
    else dispatch({ type: "NEXT" });
  }, [finishTour, isLast]);

  const [routeSatisfied, setRouteSatisfied] = useState(false);

  useEffect(() => {
    if (!running || !step) {
      startTransition(() => setRouteSatisfied(false));
      return;
    }
    const location = currentLocationPath();
    const onAdvanceRoute =
      Boolean(step.advanceRoute) && routeMatches(step.advanceRoute, location);
    const stepRoute = onAdvanceRoute
      ? undefined
      : state.tour === "buyer"
        ? resolveTourStepRoute(step, tourListingIdRef.current)
        : step.route;
    const satisfied = !stepRoute || routeMatches(stepRoute, location);
    startTransition(() => setRouteSatisfied(satisfied));
  }, [
    running,
    step,
    state.tour,
    state.stepIndex,
    pathname,
    locationQuery,
    buyerTourListingEpoch,
  ]);

  useEffect(() => {
    if (!running || !step || routeSatisfied) return;
    let cancelled = false;
    void (async () => {
      if (step.requiresOwnerSession && !hasOwnerTourSession(viewerRef.current)) {
        return;
      }
      if (state.tour === "buyer") {
        await tourListingPromiseRef.current;
      }
      if (cancelled) return;
      const location = currentLocationPath();
      const onAdvanceRoute =
        Boolean(step.advanceRoute) && routeMatches(step.advanceRoute, location);
      const stepRoute = onAdvanceRoute
        ? undefined
        : state.tour === "buyer"
          ? resolveTourStepRoute(step, tourListingIdRef.current)
          : step.route;
      if (!stepRoute || routeMatches(stepRoute, location)) {
        navKeyRef.current = null;
        return;
      }
      // The map can replace its query while a listing navigation is in flight.
      // Reissue the navigation after that URL change, but deduplicate the same origin.
      const navKey = `${state.stepIndex}:${location}->${stepRoute}`;
      if (navKeyRef.current !== navKey) {
        navKeyRef.current = navKey;
        router.push(stepRoute);
        if (step.id === "B8") {
          window.dispatchEvent(new Event("licitatiero:tour-listing-navigation"));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    routeSatisfied,
    running,
    router,
    state.stepIndex,
    state.tour,
    step,
    buyerTourListingEpoch,
    pathname,
    locationQuery,
  ]);

  useEffect(() => {
    if (!running || step?.id !== "B8" || routeSatisfied) return;
    // A map history update can cancel the listing transition and restore the
    // same URL. Retry once if the browser is still on the map after navigation.
    const retry = window.setTimeout(() => {
      if (!routeMatches("/map", currentLocationPath())) return;
      const listingRoute = resolveTourStepRoute(step, tourListingIdRef.current);
      if (listingRoute) router.push(listingRoute);
    }, 2_000);
    return () => window.clearTimeout(retry);
  }, [routeSatisfied, router, running, step]);

  useEffect(() => {
    if (!running || !step) {
      startTransition(() => {
        setTargetRect(null);
        setWaiting(false);
      });
      return;
    }
    if (!routeSatisfied) {
      activeTargetRef.current = null;
      resolvedStepIdRef.current = null;
      startTransition(() => {
        setTargetRect(null);
        setWaiting(true);
      });
      return;
    }
    if (resolvedStepIdRef.current === step.id && activeTargetRef.current) {
      startTransition(() => setWaiting(false));
      return;
    }
    let cancelled = false;
    let observer: ResizeObserver | undefined;
    if (resolvedStepIdRef.current !== step.id) {
      activeTargetRef.current = null;
      resolvedStepIdRef.current = null;
      startTransition(() => setTargetRect(null));
    }
    startTransition(() => setWaiting(true));

    void (async () => {
      if (
        step.requiresOwnerSession &&
        !hasOwnerTourSession(viewerRef.current)
      ) {
        if (state.stepIndex > 0) {
          dispatch({ type: "RESUME", tour: "owner", stepIndex: 0 });
          startTransition(() => setWaiting(false));
          return;
        }
      }

      navKeyRef.current = null;

      if (state.tour === "buyer") {
        await tourListingPromiseRef.current;
      }

      if (
        (step.id === "O1" || step.id === "B9") &&
        typeof window !== "undefined" &&
        window.innerWidth <= TOUR_MOBILE_MAX_WIDTH
      ) {
        const menuBtn = document.querySelector<HTMLButtonElement>(
          "button.mobile-menu",
        );
        if (menuBtn && menuBtn.getAttribute("aria-expanded") !== "true") {
          menuBtn.click();
          await new Promise((r) => window.setTimeout(r, 150));
        }
      }

      const selectors = buildTargetSelectors(step, pathname);
      const waitMs =
        step.id === "B7" || step.id === "B8" ? 20_000 : undefined;
      const result = await waitForTarget(selectors, waitMs);
      if (cancelled) return;
      if (!result.ok) {
        startTransition(() => setWaiting(false));
        activeTargetRef.current = null;
        dispatch({ type: "TARGET_MISSING" });
        setTargetRect(null);
        return;
      }
      activeTargetRef.current = result.element;
      setTourLauncher(step.id === "B8"
        ? result.element.querySelector<HTMLButtonElement>(".virtual-tour button")
        : null);
      dispatch({ type: "TARGET_FOUND" });
      setTargetRect(measureElementRect(result.element));
      resolvedStepIdRef.current = step.id;
      setWaiting(false);
      if (step.id === "B8") {
        // Listing content can shift the facts after navigation without a scroll event.
        observer = new ResizeObserver(() => {
          if (!cancelled && result.element.isConnected) {
            void measureActiveTarget(result.element);
          }
        });
        observer.observe(document.body);
        observer.observe(result.element);
      }
      await measureActiveTarget(result.element);
    })();

    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [running, step?.id, routeSatisfied, state.stepIndex, measureActiveTarget]);

  useEffect(() => {
    if (!running || !step || state.targetMissing) return;
    const onResize = () => {
      const el = activeTargetRef.current;
      if (el && document.documentElement.contains(el)) {
        void measureActiveTarget(el);
      }
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [running, step, pathname, state.targetMissing, measureActiveTarget]);

  useEffect(() => {
    if (!running || !step || step.action !== "required" || state.targetMissing) {
      return;
    }
    const selectors = buildTargetSelectors(step, pathname);
    let cleaned: (() => void) | null = null;
    void waitForTarget(selectors).then((result) => {
      if (!result.ok) return;
      const el = result.element;
      const onActivate = () => {
        window.setTimeout(() => advanceStep(), 80);
      };
      el.addEventListener("click", onActivate, { capture: true });
      cleaned = () => el.removeEventListener("click", onActivate, { capture: true });
    });
    return () => cleaned?.();
  }, [advanceStep, pathname, running, state.targetMissing, step]);

  useLayoutEffect(() => {
    if (!running) {
      stepInitialFocusRef.current = null;
      return;
    }
    if (stepInitialFocusRef.current === state.stepIndex) return;
    stepInitialFocusRef.current = state.stepIndex;
    const next = nextRef.current;
    if (next && !next.disabled) {
      next.focus();
      return;
    }
    dialogRef.current?.focus();
  }, [running, state.stepIndex]);

  const onPrimary = useCallback(() => {
    if (!step) return;
    if (state.targetMissing) {
      advanceStep();
      return;
    }
    if (step.action === "required" && step.advanceRoute) {
      if (!routeMatches(step.advanceRoute, currentLocationPath())) {
        router.push(step.advanceRoute);
        return;
      }
      advanceStep();
      return;
    }
    advanceStep();
  }, [advanceStep, router, state.targetMissing, step]);

  const launcher = running && step?.id === "B8" && routeSatisfied &&
    !state.targetMissing && !waiting && targetRect ? tourLauncher : null;

  useEffect(() => {
    if (!launcher) return;
    let frame = 0;
    let fromLauncher = false;
    const onOpen = () => {
      if (document.activeElement !== launcher) return;
      fromLauncher = true;
      frame = requestAnimationFrame(() => {
        setCookieLayoutTick((n) => n + 1);
        document.querySelector<HTMLButtonElement>('[data-testid="cookie-consent-reject"]')?.focus();
      });
    };
    const onChoice = () => {
      if (fromLauncher) launcher.focus({ preventScroll: true });
      fromLauncher = false;
    };
    window.addEventListener(OPEN_COOKIE_PREFERENCES_EVENT, onOpen);
    window.addEventListener(OPTIONAL_CONTENT_CHANGED_EVENT, onChoice);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener(OPEN_COOKIE_PREFERENCES_EVENT, onOpen);
      window.removeEventListener(OPTIONAL_CONTENT_CHANGED_EVENT, onChoice);
    };
  }, [launcher]);

  useEffect(() => {
    if (!running) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (dialog && event.target instanceof Node && (dialog.contains(event.target) || event.target === launcher)) {
        handleTourDialogTabKey(event, dialog, launcher);
      }
      const tag = (event.target as HTMLElement).tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT"
      ) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        endTour();
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        onPrimary();
        return;
      }
      if (event.key === "ArrowLeft" && !isFirst) {
        event.preventDefault();
        dispatch({ type: "BACK" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dispatch, endTour, isFirst, launcher, onPrimary, running]);

  useEffect(() => {
    if (!running || !step) return;
    const title = t(step.titleRo, step.titleEn);
    if (liveRef.current) {
      liveRef.current.textContent = translate(
        language,
        ...tourUi.progressLive(state.stepIndex + 1, total, title),
      );
    }
  }, [language, running, state.stepIndex, step, t, total]);

  const sheetMode =
    mobile && step && placementForStep(step, true) === "sheet" && !state.targetMissing;
  const centeredMissing = state.targetMissing;

  const cookieInsetPx =
    mounted && cookieLayoutTick >= 0 ? cookieBannerInsetPx() : 0;

  /* eslint-disable react-hooks/set-state-in-effect -- measure dialog in layout */
  useLayoutEffect(() => {
    if (!running || !step || sheetMode || centeredMissing || mobile) {
      setDesktopDialogStyle(undefined);
      return;
    }
    const dialog = dialogRef.current;
    if (!dialog || !targetRect) return;
    const deskPlacement = placementForStep(step, false);
    if (deskPlacement === "sheet") return;
    setDesktopDialogStyle(
      computeDesktopDialogStyle(
        deskPlacement as TourStepPlacement,
        targetRect,
        dialog.offsetHeight || 220,
      ),
    );
  }, [
    running,
    step,
    sheetMode,
    centeredMissing,
    mobile,
    targetRect,
    state.stepIndex,
    waiting,
    cookieLayoutTick,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const forceOff = useCallback(() => {
    dispatch({ type: "FORCE_IDLE" });
    setTargetRect(null);
  }, []);

  const contextValue: TourContextValue = {
    startTour,
    resumeTour,
    forceOff,
    storage,
    entryLabel,
    running,
  };

  const overlay =
    mounted && running && step ? (
      <div
        className={`tour-root${reducedMotion ? " tour-root--static" : ""}`}
        data-testid="product-tour-root"
      >
        <div
          className="tour-backdrop"
          style={{
            clipPath: centeredMissing
              ? undefined
              : clipPathForRect(targetRect, step.id === "B8" && !waiting && routeSatisfied),
          }}
          aria-hidden="true"
          onClick={endTour}
        />
        {targetRect && !centeredMissing ? (
          <div
            className="tour-spotlight"
            style={{
              top: targetRect.top - 6,
              left: targetRect.left - 6,
              width: targetRect.width + 12,
              height: targetRect.height + 12,
            }}
            aria-hidden="true"
          />
        ) : null}
        <div
          ref={dialogRef}
          className={`tour-dialog${sheetMode ? " tour-dialog--sheet" : ""}${centeredMissing ? " tour-dialog--center" : ""}`}
          role="dialog"
          aria-modal={launcher ? undefined : true}
          aria-labelledby="tour-dialog-title"
          aria-describedby="tour-dialog-body"
          tabIndex={-1}
          data-testid="tour-dialog"
          data-tour-step={step.id}
          style={
            sheetMode
              ? cookieInsetPx > 0
                ? { bottom: cookieInsetPx }
                : undefined
              : centeredMissing
                ? undefined
                : desktopDialogStyle
          }
        >
          {sheetMode ? <div className="tour-sheet-handle" aria-hidden="true" /> : null}
          <div className="tour-progress-row">
            <span className="tour-step-label" id="tour-dialog-step">
              {translate(language, ...tourUi.progress(state.stepIndex + 1, total))}
            </span>
            <div className="tour-dot-bar" aria-hidden="true">
              {steps.map((dot, index) => (
                <span
                  key={dot.id}
                  className={
                    index === state.stepIndex
                      ? "is-active"
                      : index < state.stepIndex
                        ? "is-done"
                        : ""
                  }
                />
              ))}
            </div>
          </div>
          <h2 id="tour-dialog-title" ref={titleRef} tabIndex={-1}>
            {centeredMissing
              ? translate(language, ...tourUi.targetMissing)
              : t(step.titleRo, step.titleEn)}
          </h2>
          <p id="tour-dialog-body" className="tour-dialog-body">
            {waiting
              ? translate(language, ...tourUi.loadingStep)
              : centeredMissing
                ? ""
                : bodyForStep(step, language)}
          </p>
          {isFirst && !centeredMissing ? (
            <label className="tour-dismiss-check">
              <input
                type="checkbox"
                checked={state.dontShowAgain}
                onChange={(event) =>
                  dispatch({ type: "SET_DONT_SHOW", value: event.target.checked })
                }
              />
              {translate(language, ...tourUi.dontShowAgain)}
            </label>
          ) : null}
          <div className="tour-dialog-actions">
            <button
              type="button"
              className="tour-link-button"
              data-testid="tour-skip"
              onClick={endTour}
            >
              {translate(language, ...tourUi.skipTour)}
            </button>
            <div className="tour-dialog-actions-main">
              {!isFirst ? (
                <button
                  type="button"
                  className="button"
                  data-testid="tour-back"
                  onClick={() => dispatch({ type: "BACK" })}
                >
                  {translate(language, ...tourUi.back)}
                </button>
              ) : null}
              {step.action === "required" && !centeredMissing ? (
                <span className="tour-required-hint" data-testid="tour-required-hint">
                  {translate(language, ...tourUi.requiredHint)}
                </span>
              ) : null}
              {(step.action !== "required" ||
                centeredMissing ||
                Boolean(step.advanceRoute)) && (
                <button
                  ref={nextRef}
                  type="button"
                  className="button primary"
                  data-testid="tour-next"
                  disabled={!centeredMissing && (waiting || !targetRect)}
                  onClick={onPrimary}
                >
                  {centeredMissing
                    ? translate(language, ...tourUi.skipStep)
                    : isLast
                      ? translate(language, ...tourUi.done)
                      : translate(language, ...tourUi.next)}
                </button>
              )}
            </div>
          </div>
          {isLast && step.handoffOwnerTour ? (
            <button
              type="button"
              className="button tour-owner-handoff"
              data-testid="tour-owner-handoff"
              onClick={() => startTour("owner", 0)}
            >
              {translate(language, ...tourUi.ownerHandoff)}
            </button>
          ) : null}
          <button
            type="button"
            className="tour-close"
            data-testid="tour-close"
            aria-label={translate(language, ...tourUi.closeTour)}
            onClick={endTour}
          >
            ×
          </button>
        </div>
        <div ref={liveRef} className="sr-only" aria-live="polite" />
      </div>
    ) : null;

  return (
    <TourContext.Provider value={contextValue}>
      {children}
      {mounted ? createPortal(overlay, document.body) : null}
      {toast ? (
        <div className="tour-toast" role="status">
          {toast}
        </div>
      ) : null}
      <TourAutoOfferChip />
    </TourContext.Provider>
  );
}

function TourAutoOfferChip() {
  const { language, viewer } = usePlatform();
  const { startTour, storage, running } = useProductTour();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (running || viewer || storage.dismissed || storage.resume) return;
    const onHome = window.location.pathname === "/";
    if (!onHome) return;
    const timer = window.setTimeout(() => setVisible(true), 4000);
    return () => window.clearTimeout(timer);
  }, [running, storage.dismissed, storage.resume, viewer]);
  if (!visible) return null;
  return (
    <div className="tour-auto-chip page-width" role="status">
      <span>{translate(language, ...tourUi.autoOffer)}</span>
      <button
        type="button"
        className="button primary"
        data-testid="tour-auto-offer"
        onClick={() => {
          setVisible(false);
          startTour("buyer", 0);
        }}
      >
        {translate(language, ...tourUi.takeTour)}
      </button>
      <button
        type="button"
        className="text-button"
        data-testid="tour-auto-dismiss"
        onClick={() => setVisible(false)}
      >
        {translate(language, ...tourUi.closeTour)}
      </button>
    </div>
  );
}
