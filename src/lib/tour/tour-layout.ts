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