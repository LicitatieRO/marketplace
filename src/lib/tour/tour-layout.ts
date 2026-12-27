import type { TourStepPlacement } from "./types";

export type SpotlightRect = {
  top: number;
  left: number;
  width: number;
  height: number;
};

const DIALOG_WIDTH = 320;
const VIEWPORT_MARGIN = 12;

export function cookieBannerInsetPx(): number {
  if (typeof document === "undefined") return 0;
  const banner = document.querySelector(
    '[data-testid="cookie-consent-banner"]',
  );
  if (!banner) return 0;
  const rect = banner.getBoundingClientRect();
  if (rect.height <= 0 || rect.bottom < window.innerHeight - 4) return 0;
  return Math.ceil(rect.height);
}

export async function settleScroll(reducedMotion: boolean): Promise<void> {
  if (reducedMotion) {
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    return;
  }
  await new Promise((r) => window.setTimeout(r, 280));
}

const MOBILE_SHEET_MAX_HEIGHT_PX = () =>
  Math.min(window.innerHeight * 0.45, 420);

/** Step-specific anchors kept above the mobile bottom sheet when possible. */
const MOBILE_SHEET_FOCUS_SELECTORS: Record<string, string[]> = {
  B8: [
    '[data-testid="listing-document-qualification-row"]',
    ".virtual-tour",
    ".listing-tour-facts-bundle .muted.small",
  ],
};

export function mobileTourSheetTopPx(): number {
  if (typeof window === "undefined") return 0;
  const dialog = document.querySelector(
    '[data-testid="tour-dialog"].tour-dialog--sheet',
  );
  if (dialog) {
    const top = dialog.getBoundingClientRect().top;
    if (top > 0 && top < window.innerHeight) return top;
  }
  const bottomInset = cookieBannerInsetPx();
  return window.innerHeight - bottomInset - MOBILE_SHEET_MAX_HEIGHT_PX();
}

function scrollWindowBy(deltaY: number): void {
  if (deltaY <= 0) return;
  const root = document.scrollingElement ?? document.documentElement;
  root.scrollBy({ top: deltaY, left: 0, behavior: "auto" });
}

/** Pure scroll delta to keep anchor bottoms above the mobile sheet. */
export function mobileSheetScrollDeltaPx(
  anchorBottomsPx: number[],
  sheetTopPx: number,
  marginPx = 12,
): number {
  const maxBottom = sheetTopPx - marginPx;
  let delta = 0;
  for (const bottom of anchorBottomsPx) {
    if (bottom > maxBottom) {
      delta = Math.max(delta, bottom - maxBottom);
    }
  }
  return delta;
}

/**
 * Scroll the page so tour anchors in `root` sit above the mobile sheet
 * (documents / 360 block on B8).
 */
export function scrollTargetClearOfMobileSheet(
  root: Element,
  stepId?: string,
): void {
  if (typeof window === "undefined") return;
  const margin = 12;
  const selectors =
    (stepId && MOBILE_SHEET_FOCUS_SELECTORS[stepId]) ?? [];
  const anchors: Element[] = [];
  for (const selector of selectors) {
    const match = root.querySelector(selector);
    if (match) anchors.push(match);
  }
  if (!anchors.length) anchors.push(root);

  for (let pass = 0; pass < 2; pass += 1) {
    const bottoms = anchors.map((anchor) => anchor.getBoundingClientRect().bottom);
    const delta = mobileSheetScrollDeltaPx(
      bottoms,
      mobileTourSheetTopPx(),
      margin,
    );
    scrollWindowBy(delta);
    if (delta <= 0) break;
  }
}

export async function scrollTargetForTourStep(
  element: Element,
  options: { mobileSheet: boolean; stepId?: string },
  reducedMotion: boolean,
): Promise<void> {
  if (options.mobileSheet) {
    element.scrollIntoView({
      block: "start",
      inline: "nearest",
      behavior: "auto",
    });
    scrollTargetClearOfMobileSheet(element, options.stepId);
    await settleScroll(reducedMotion);
    return;
  }
  element.scrollIntoView({
    block: "center",
    inline: "nearest",
    behavior: "auto",
  });
  await settleScroll(reducedMotion);
}

export async function waitForVisibleRect(
  element: Element,
  timeoutMs = 4_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const vh = window.innerHeight;
      const vw = window.innerWidth;
      if (rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw) {
        return true;
      }
    }
    await new Promise((r) => window.setTimeout(r, 50));
  }
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function measureElementRect(element: Element): SpotlightRect {
  const box = element.getBoundingClientRect();
  return {
    top: box.top,
    left: box.left,
    width: box.width,
    height: box.height,
  };
}

export function computeDesktopDialogStyle(
  placement: TourStepPlacement,
  targetRect: SpotlightRect,
  dialogHeight: number,
): { top: number; left: number } {
  const margin = VIEWPORT_MARGIN;
  const dialogWidth = Math.min(DIALOG_WIDTH, window.innerWidth - margin * 2);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const bottomInset = cookieBannerInsetPx();
  const safeBottom = vh - bottomInset - margin;
  const maxTop = Math.max(margin, safeBottom - dialogHeight);

  let top = targetRect.top + targetRect.height + margin;
  let left = targetRect.left;

  if (placement === "top") {
    top = targetRect.top - dialogHeight - margin;
  } else if (placement === "left") {
    top = targetRect.top;
    left = targetRect.left - dialogWidth - margin;
  } else if (placement === "right") {
    top = targetRect.top;
    left = targetRect.left + targetRect.width + margin;
  } else if (placement === "center") {
    top = Math.min(maxTop, Math.max(margin, vh / 2 - dialogHeight / 2));
    left = vw / 2 - dialogWidth / 2;
    return { top, left };
  }

  left = Math.min(Math.max(margin, left), vw - dialogWidth - margin);
  top = Math.min(Math.max(margin, top), maxTop);

  if (top + dialogHeight > safeBottom) {
    const above = targetRect.top - dialogHeight - margin;
    if (above >= margin) {
      top = above;
    } else {
      top = Math.min(maxTop, Math.max(margin, safeBottom - dialogHeight));
      left = vw / 2 - dialogWidth / 2;
    }
  }

  if (top + dialogHeight > safeBottom) {
    top = maxTop;
  }

  return { top, left };
}