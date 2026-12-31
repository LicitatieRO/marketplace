import { expect, test } from "@playwright/test";
import { BUYER_TOUR_STEPS } from "../../src/lib/tour/steps";
import { OWNER_TOUR_STEPS } from "../../src/lib/tour/steps";
import { TOUR_DEMO_LISTING_ID } from "../../src/lib/tour/constants";

const tourStorageInit = {
  language: "ro",
  theme: "light",
  /** Map steps need optional embeds; cookie-banner cases override per test. */
  optional: "accepted" as const,
};

test.beforeEach(async ({ page }, testInfo) => {
  if (testInfo.tags.includes("@fresh")) return;
  await page.addInitScript((init) => {
    localStorage.setItem("licitatiero-language", init.language);
    localStorage.setItem("licitatiero-theme", init.theme);
    localStorage.setItem("licitatiero-optional-content", init.optional);
    localStorage.removeItem("licitatiero-tour");
  }, tourStorageInit);
});

async function expectStepReady(page: import("@playwright/test").Page) {
  const dialog = page.getByTestId("tour-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("tour-next")).toBeEnabled({ timeout: 30_000 });
  await expect(dialog.getByRole("heading", { level: 2 })).not.toContainText(
    /nu e disponibil|isn't available/i,
  );
}

function boxesIntersect(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

async function advanceBuyerTourTo(
  page: import("@playwright/test").Page,
  stepId: string,
  url = "/?tour=buyer",
) {
  await page.goto(url);
  for (const step of BUYER_TOUR_STEPS) {
    const dialog = page.getByTestId("tour-dialog");
    await expect(dialog).toHaveAttribute("data-tour-step", step.id, {
      timeout: 20_000,
    });
    if (step.id === stepId) {
      await expectStepReady(page);
      return;
    }
    if (step.id === "B5") {
      await expectStepReady(page);
      await page.getByTestId("tour-next").click();
      await page.waitForURL(/\/map/, { timeout: 15_000 });
      await page.getByTestId("tour-next").click();
      await expect(dialog).toHaveAttribute("data-tour-step", "B6", {
        timeout: 15_000,
      });
      continue;
    }
    await expectStepReady(page);
    await page.getByTestId("tour-next").click();
  }
  throw new Error(`buyer tour did not reach step ${stepId}`);
}

async function walkBuyerSteps(page: import("@playwright/test").Page) {
  await page.goto("/?tour=buyer");
  for (const step of BUYER_TOUR_STEPS) {
    const dialog = page.getByTestId("tour-dialog");
    await expect(dialog).toHaveAttribute("data-tour-step", step.id);
    await expectStepReady(page);
    if (step.id === "B9") break;
    if (step.id === "B5") {
      await page.getByTestId("tour-next").click();
      await page.waitForURL(/\/map/, { timeout: 15_000 });
      await expect(page.getByTestId("tour-dialog")).toHaveAttribute(
        "data-tour-step",
        "B5",
      );
      await page.getByTestId("tour-next").click();
      await expect(page.getByTestId("tour-dialog")).toHaveAttribute(
        "data-tour-step",
        "B6",
        { timeout: 15_000 },
      );
      continue;
    }
    await page.getByTestId("tour-next").click();
  }
}

test.describe("buyer product tour", () => {
  test("desktop ?tour=1 walks B1→B2 then closes and saves progress", async ({ page }) => {
    await page.goto("/?tour=1");
    const dialog = page.getByTestId("tour-dialog");
    await expect(dialog).toBeVisible();
    await expect(page).not.toHaveURL(/tour=/);
    await expect(dialog.getByRole("heading", { level: 2 })).toContainText(
      "Bun venit",
    );
    await dialog.focus();
    await page.keyboard.press("ArrowRight");
    await expect(dialog.getByRole("heading", { level: 2 })).toContainText(
      "simulare",
    );
    await page.getByTestId("tour-close").click();
    await expect(dialog).toHaveCount(0);
    const stored = await page.evaluate(() =>
      localStorage.getItem("licitatiero-tour"),
    );
    expect(stored).toContain('"resume"');
  });

  test("Close keeps focus as the target resolves and Enter saves the tour", async ({
    page,
  }) => {
    await page.goto("/?tour=1");
    const dialog = page.getByTestId("tour-dialog");
    await expect(dialog).toBeVisible();
    await page.getByTestId("tour-close").focus();
    await expect(page.getByTestId("tour-next")).toBeEnabled({ timeout: 15_000 });
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            document.activeElement?.getAttribute("data-testid") === "tour-close",
        ),
      )
      .toBe(true);
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
  });

  test("Tab stays inside dialog", async ({ page }) => {
    await page.goto("/?tour=1");
    const dialog = page.getByTestId("tour-dialog");
    await expect(dialog).toBeVisible();
    await page.getByTestId("tour-next").focus();
    await page.keyboard.press("Tab");
    const trapped = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="tour-dialog"]');
      return Boolean(root?.contains(document.activeElement));
    });
    expect(trapped).toBe(true);
  });

  test("mobile 375px uses bottom sheet", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/?tour=buyer");
    const dialog = page.getByTestId("tour-dialog");
    await expect(dialog).toHaveClass(/tour-dialog--sheet/);
    await page.getByTestId("tour-next").click();
    await expect(dialog).toBeVisible();
    await page.getByTestId("tour-close").click();
    await expect(dialog).toHaveCount(0);
  });

  test("desktop buyer B1–B9 targets resolve", async ({ page }) => {
    await walkBuyerSteps(page);
  });

  test("mobile 375px buyer B1–B9 targets resolve", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await walkBuyerSteps(page);
  });

  test("English buyer tour resolves listing auction anchor", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.addInitScript(() => {
      localStorage.setItem("licitatiero-language", "en");
    });
    await page.goto("/?tour=buyer");
    await expect(page.getByTestId("tour-dialog")).toHaveAttribute(
      "data-tour-step",
      "B1",
    );
    for (let i = 0; i < 3; i++) {
      await expectStepReady(page);
      await page.getByTestId("tour-next").click();
    }
    await expect(page.getByTestId("tour-dialog")).toHaveAttribute(
      "data-tour-step",
      "B4",
    );
    await expectStepReady(page);
    await expect(
      page.locator(`[data-tour="listing-card-auction"]`).first(),
    ).toBeVisible();
    await expect(
      page.locator(`[data-testid="catalogue-card-time-left"]`).first(),
    ).toBeVisible();
  });

  test("listing detail bundles EUR/m², documents and 360 control", async ({
    page,
    request,
  }) => {
    const listingRes = await request.get(`/api/listings/${TOUR_DEMO_LISTING_ID}`);
    expect(listingRes.ok()).toBeTruthy();
    const listing = (await listingRes.json()).data as { tour_url?: string | null };
    await page.goto(`/listings/${TOUR_DEMO_LISTING_ID}`);
    const bundle = page.locator('[data-tour="listing-detail-facts"]');
    await expect(bundle).toBeVisible();
    await expect(bundle.getByTestId("listing-price-per-sqm")).toBeVisible();
    await expect(bundle.getByTestId("listing-document-qualification-row")).toBeVisible();
    if (listing.tour_url) {
      await expect(bundle.getByRole("button", { name: /360|turul/i })).toBeVisible();
    }
  });

  test("B8 reaches the listing when the map URL changes during navigation", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Desktop map viewport update");
    // A prefetched listing may not make a Flight request. Inject both history
    // changes synchronously after the listing push, before the route commits.
    await advanceBuyerTourTo(page, "B7");
    await page.evaluate(() => {
      window.addEventListener("licitatiero:tour-listing-navigation", () => {
        if (location.pathname !== "/map" ||
            !document.querySelector('[data-testid="tour-dialog"][data-tour-step="B8"]')) return;
        const mapUrl = location.href;
        const url = new URL(mapUrl);
        url.searchParams.set("bbox", "25.90,44.20,26.10,44.45");
        window.history.replaceState(null, "", url);
        window.history.replaceState(null, "", mapUrl);
        performance.mark("map-history-changed-at-b8");
      }, { once: true });
    });
    await page.getByTestId("tour-next").click();
    await expect(page.getByTestId("tour-dialog")).toHaveAttribute("data-tour-step", "B8");
    await expectStepReady(page);
    await expect(page).toHaveURL(/\/listings\/[^/?]+$/, { timeout: 15_000 });
    expect(await page.evaluate(() => performance.getEntriesByName("map-history-changed-at-b8").length)).toBe(1);
    await expect(page.locator('[data-tour="listing-detail-facts"]')).toBeVisible();
  });

  test("B8 facts remain visible and reachable for a fresh visitor", { tag: "@fresh" }, async ({ page, request }, info) => {
    test.setTimeout(90_000);
    const mobile = info.project.name === "mobile";
    const viewport = mobile ? { width: 375, height: 812 } : { width: 1280, height: 800 };
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await advanceBuyerTourTo(page, "B8", "/?tour=1");
    const sheet = page.getByTestId("tour-dialog");
    await expect(sheet.getByTestId("tour-skip")).toHaveCount(0);
    const heading = sheet.getByRole("heading", { level: 2 });
    await expect(heading).toHaveCSS("letter-spacing", "normal");
    expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const exit = sheet.getByTestId("tour-close");
    await expect(exit).toHaveAccessibleName(/Close tour and save progress|Închide turul și salvează progresul/);
    await expect(async () => {
      const [dots, button] = await Promise.all([
        sheet.locator(".tour-dot-bar").boundingBox(),
        exit.boundingBox(),
      ]);
      expect(dots && button && dots.x + dots.width + 8 <= button.x).toBe(true);
      expect(button!.width).toBeGreaterThanOrEqual(44);
      expect(button!.height).toBeGreaterThanOrEqual(44);
    }).toPass({ timeout: 5000 });
    const banner = page.getByTestId("cookie-consent-banner");
    const next = page.getByTestId("tour-next");
    const facts = page.locator('[data-tour="listing-detail-facts"]');
    await expect(facts).toBeVisible({ timeout: 20_000 });
    const listingPath = new URL(page.url()).pathname;
    expect(listingPath).toMatch(/^\/listings\/[^/]+$/);
    const response = await request.get("/api" + listingPath);
    expect(response.ok()).toBe(true);
    const { data } = await response.json();
    // The local backend seed may lack a tour. Never accept fallback text
    // when the selected listing actually supplies a launcher.
    if (process.env.E2E_BACKEND !== "1") expect(data.tour_url).toBeTruthy();
    const tour = facts.locator(data.tour_url ? ".virtual-tour button" : ":scope > .muted.small");
    await expect(banner).toBeVisible();
    const checkFacts = async () => {
      const dialog = (await sheet.boundingBox())!;
      await expect(sheet).toBeInViewport({ ratio: 1 });
      expect(dialog.y + dialog.height).toBeLessThanOrEqual((await banner.boundingBox())!.y);
      for (const item of [
        page.getByTestId("listing-price-per-sqm"),
        page.getByTestId("listing-document-qualification-row"),
        tour,
        next,
      ]) {
        const box = (await item.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        if (item !== next) {
          expect(boxesIntersect(box, dialog)).toBe(false);
          if (mobile) expect(box.y + box.height).toBeLessThanOrEqual(dialog.y);
        }
        expect(await item.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        })).toBe(true);
      }
    };
    await expect(checkFacts).toPass({ timeout: 10_000 });
    // Simulate content arriving above the facts after navigation settles.
    await page.addStyleTag({ content: ".detail-main { padding-top: 900px; overflow-anchor: none; }" });
    await expect(checkFacts).toPass({ timeout: 10_000 });
    await next.click();
    await expect(sheet).toHaveAttribute("data-tour-step", "B9");
    await page.getByTestId("tour-back").click();
    await expect(sheet).toHaveAttribute("data-tour-step", "B8");
    await expect(checkFacts).toPass({ timeout: 10_000 });
    const reject = page.getByTestId("cookie-consent-reject");
    const rejectByPointer = async () => {
      await expect(banner).toBeVisible();
      for (const button of [reject, page.getByTestId("cookie-consent-accept")]) {
        await expect.poll(() => button.evaluate((element) => {
          const r = element.getBoundingClientRect();
          return [0.2, 0.5, 0.8].every(x => [0.2, 0.5, 0.8].every(y =>
            element.contains(document.elementFromPoint(r.left + x * r.width, r.top + y * r.height))
          ));
        })).toBe(true);
      }
      if (mobile) await reject.tap();
      else await reject.click();
      await expect(banner).toBeHidden();
      await expect(sheet).toHaveAttribute("data-tour-step", "B8");
      await expect(facts.locator("iframe")).toHaveCount(0);
    };
    await rejectByPointer();
    if (data.tour_url) {
      await expect(sheet).not.toHaveAttribute("aria-modal", "true");
      if (mobile) await tour.tap();
      else await tour.click();
      await rejectByPointer();
      await expect(tour).toBeFocused();
      const close = page.getByTestId("tour-close");
      await close.focus();
      await page.keyboard.press("Tab");
      await expect(page.getByTestId("tour-back")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(next).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(tour).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(next).toBeFocused();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await expect(reject).toBeFocused();
      await expect(facts.locator("iframe")).toHaveCount(0);
      await page.keyboard.press("Enter");
      await expect(banner).toBeHidden();
      await expect(tour).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.getByTestId("tour-close")).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(tour).toBeFocused();
    } else {
      await expect(sheet).toHaveAttribute("aria-modal", "true");
    }
  });

  test("B8 mobile sheet leaves documents and 360 control unobstructed", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "mobile",
      "375×812 bottom-sheet regression runs on the mobile project",
    );
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 375, height: 812 });
    await advanceBuyerTourTo(page, "B8");
    await expectStepReady(page);
    const dialog = page.getByTestId("tour-dialog");
    await expect(dialog).toHaveClass(/tour-dialog--sheet/);
    const docs = page.getByTestId("listing-document-qualification-row");
    const tourBlock = page
      .locator(
        '[data-tour="listing-detail-facts"] .virtual-tour, [data-tour="listing-detail-facts"] .virtual-tour button, [data-tour="listing-detail-facts"] .listing-tour-facts-bundle .muted.small',
      )
      .first();
    await expect(docs).toBeVisible();
    await expect(tourBlock).toBeVisible();
    const next = page.getByTestId("tour-next");
    const viewport = page.viewportSize()!;
    await expect(async () => {
      for (let frame = 0; frame < 2; frame += 1) {
        await page.evaluate(() => new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve());
        }));
        const [dialogBox, docsBox, tourBox, nextBox] = await Promise.all(
          [dialog, docs, tourBlock, next].map((element) => element.boundingBox()),
        );
        expect(dialogBox).not.toBeNull();
        expect(docsBox).not.toBeNull();
        expect(tourBox).not.toBeNull();
        expect(nextBox).not.toBeNull();
        expect(boxesIntersect(dialogBox!, docsBox!)).toBe(false);
        expect(boxesIntersect(dialogBox!, tourBox!)).toBe(false);
        expect(nextBox!.y + nextBox!.height).toBeLessThanOrEqual(viewport.height);
      }
    }).toPass({ timeout: 10_000 });
  });

  test("B8 spotlight and Next control fit 1280x800 viewport", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "desktop",
      "1280×800 spotlight layout is validated on the desktop project only",
    );
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1280, height: 800 });
    await advanceBuyerTourTo(page, "B8");
    await page.evaluate(() => {
      localStorage.removeItem("licitatiero-optional-content");
      window.dispatchEvent(
        new CustomEvent("licitatiero-optional-content-changed"),
      );
    });
    await expect(page.getByTestId("cookie-consent-banner")).toBeVisible();
    await expectStepReady(page);
    const facts = page.locator('[data-tour="listing-detail-facts"]');
    await expect(facts).toBeVisible();
    const spotlight = page.locator(".tour-spotlight");
    await expect(spotlight).toBeVisible();
    const next = page.getByTestId("tour-next");
    await expect(page.getByTestId("tour-back")).toBeVisible();
    const dialog = page.getByTestId("tour-dialog");
    const banner = page.getByTestId("cookie-consent-banner");
    const viewport = page.viewportSize()!;
    // The consent change mounts the banner before the tour recalculates its
    // inset. Require the complete layout on consecutive animation frames.
    await expect(async () => {
      for (let frame = 0; frame < 2; frame += 1) {
        await page.evaluate(() => new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve());
        }));
        const [factsBox, spotBox, nextBox, dialogBox, bannerBox] = await Promise.all(
          [facts, spotlight, next, dialog, banner].map((element) => element.boundingBox()),
        );
        expect(factsBox).not.toBeNull();
        expect(spotBox).not.toBeNull();
        expect(nextBox).not.toBeNull();
        expect(dialogBox).not.toBeNull();
        expect(bannerBox).not.toBeNull();
        expect(boxesIntersect(factsBox!, spotBox!)).toBe(true);
        expect(nextBox!.y + nextBox!.height).toBeLessThanOrEqual(viewport.height);
        expect(nextBox!.x + nextBox!.width).toBeLessThanOrEqual(viewport.width);
        expect(nextBox!.y).toBeGreaterThanOrEqual(0);
        expect(nextBox!.x).toBeGreaterThanOrEqual(0);
        expect(boxesIntersect(dialogBox!, bannerBox!)).toBe(false);
      }
    }).toPass({ timeout: 10_000 });
  });
});

test.describe("owner product tour", () => {
  test("without session stays on persona step", async ({ page }) => {
    await page.goto("/?tour=owner");
    const dialog = page.getByTestId("tour-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { level: 2 })).toContainText(
      /proprietar/i,
    );
    const switcher = page.getByTestId("poc-account-switcher");
    if (await switcher.count()) {
      await expect(switcher).toBeVisible();
    } else {
      await expect(page.locator('[data-tour="account-entry"]:visible')).toHaveCount(
        1,
      );
    }
    await page.getByTestId("tour-close").click();
    await expect(page).not.toHaveURL(/tab=owner/);
  });

  test("demo persona owner O1 target resolves", async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem("licitatiero-demo-persona", "owner");
    });
    await page.goto("/?tour=owner");
    const dialog = page.getByTestId("tour-dialog");
    await expect(dialog).toHaveAttribute(
      "data-tour-step",
      OWNER_TOUR_STEPS[0]!.id,
    );
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { level: 2 })).toContainText(
      /proprietar|owner/i,
    );
    await expect(page.getByTestId("tour-required-hint")).toBeVisible();
    await expect(async () => {
      await expect(dialog.getByRole("heading", { level: 2 })).not.toContainText(
        /nu e disponibil|isn't available/i,
      );
      await expect(page.locator(".tour-spotlight")).toBeVisible();
    }).toPass({ timeout: 30_000 });
  });
});
