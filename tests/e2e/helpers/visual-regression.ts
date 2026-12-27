import type { Page } from "@playwright/test";

export type VisualLocale = "ro" | "en";
export type VisualTheme = "light" | "dark";

export type VisualMatrix = {
  language: VisualLocale;
  theme: VisualTheme;
};

export const VISUAL_MATRIX: VisualMatrix[] = [
  { language: "ro", theme: "light" },
  { language: "ro", theme: "dark" },
  { language: "en", theme: "light" },
  { language: "en", theme: "dark" },
];

export const DEMO_LISTING_ID = "20000000-0000-4000-8000-000000000001";

const ANIMATION_FREEZE_CSS = `
  *, *::before, *::after {
    animation-duration: 0s !important;
    animation-delay: 0s !important;
    transition-duration: 0s !important;
    transition-delay: 0s !important;
    scroll-behavior: auto !important;
  }
`;

/** Stable prefs, motion, and CSS freeze shared by visual screenshots. */
export async function applyVisualStability(
  page: Page,
  matrix: VisualMatrix,
) {
  await page.addInitScript(
    ({ language, theme, css }) => {
      localStorage.setItem("licitatiero-language", language);
      localStorage.setItem("licitatiero-theme", theme);
      localStorage.setItem("licitatiero-optional-content", "rejected");
      const style = document.createElement("style");
      style.setAttribute("data-visual-regression", "true");
      style.textContent = css;
      document.documentElement.appendChild(style);
    },
    { language: matrix.language, theme: matrix.theme, css: ANIMATION_FREEZE_CSS },
  );
}

export function visualSnapshotName(
  pageKey: string,
  matrix: VisualMatrix,
  projectName: string,
) {
  return `${pageKey}-${matrix.language}-${matrix.theme}-${projectName}.png`;
}

/** Dismiss cookie banner when present so layout matches steady state. */
export async function dismissCookieBannerIfPresent(page: Page) {
  const banner = page.getByTestId("cookie-consent-banner");
  if (await banner.isVisible().catch(() => false)) {
    await page.getByTestId("cookie-consent-reject").click();
    await banner.waitFor({ state: "hidden" });
  }
}

/** Pin listing auction clock via API mock so countdown text does not tick. */
export async function installStableListingClock(page: Page, listingId: string) {
  const serverMs = Date.parse("2026-11-16T06:00:00Z");
  const iso = (offsetMs: number) =>
    new Date(serverMs + offsetMs).toISOString();

  const source = await page.request.get(`/api/listings/${listingId}`);
  if (!source.ok()) {
    throw new Error(`Listing fixture unavailable: ${listingId}`);
  }
  const original = (await source.json()).data;

  await page.route(`**/api/listings/${listingId}`, async (route) => {
    await route.fulfill({
      json: {
        data: {
          ...original,
          server_now: iso(0),
          starts_at: iso(-60_000),
          ends_at: iso(120_000),
          soft_close_seconds: 120,
          initial_ends_at: iso(120_000),
          max_ends_at: iso(1_920_000),
        },
      },
    });
  });

  await page.clock.install({ time: new Date(serverMs) });
}

export async function prepareMainScreenshot(page: Page) {
  await dismissCookieBannerIfPresent(page);
  const main = page.locator("#main");
  await main.waitFor({ state: "visible" });
  await page.evaluate(() => window.scrollTo(0, 0));
  return main;
}