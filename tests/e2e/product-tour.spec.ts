import { expect, test } from "@playwright/test";
import { BUYER_TOUR_STEPS } from "../../src/lib/tour/steps";
import { OWNER_TOUR_STEPS } from "../../src/lib/tour/steps";
import { TOUR_DEMO_LISTING_ID } from "../../src/lib/tour/constants";

const tourStorageInit = {
  language: "ro",
  theme: "light",
  optional: "rejected" as const,
};

test.beforeEach(async ({ page }) => {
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
  await expect(page.getByTestId("tour-next")).toBeEnabled({ timeout: 15_000 });
  await expect(dialog.getByRole("heading", { level: 2 })).not.toContainText(
    /nu e disponibil|isn't available/i,
  );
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
  test("desktop ?tour=1 walks B1→B2 then skips", async ({ page }) => {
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
    await page.getByTestId("tour-skip").click();
    await expect(dialog).toHaveCount(0);
    const stored = await page.evaluate(() =>
      localStorage.getItem("licitatiero-tour"),
    );
    expect(stored).toContain('"resume"');
  });

  test("Enter on skip ends tour; focus stable after target resolves", async ({
    page,
  }) => {
    await page.goto("/?tour=1");
    const dialog = page.getByTestId("tour-dialog");
    await expect(dialog).toBeVisible();
    await page.getByTestId("tour-skip").focus();
    await expect(page.getByTestId("tour-next")).toBeEnabled({ timeout: 15_000 });
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            document.activeElement?.getAttribute("data-testid") === "tour-skip",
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

  test("listing detail shows facts anchor; 360° when tour_url present", async ({
    page,
    request,
  }) => {
    const listingRes = await request.get(`/api/listings/${TOUR_DEMO_LISTING_ID}`);
    expect(listingRes.ok()).toBeTruthy();
    const listing = (await listingRes.json()).data as { tour_url?: string | null };
    await page.goto(`/listings/${TOUR_DEMO_LISTING_ID}`);
    await expect(page.locator('[data-tour="listing-detail-facts"]')).toBeVisible();
    await expect(page.getByTestId("listing-price-per-sqm")).toBeVisible();
    if (listing.tour_url) {
      await expect(
        page.locator('[data-tour="listing-virtual-tour"]'),
      ).toBeVisible();
    }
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
      await expect(page.locator('[data-tour="account-entry"]')).toHaveCount(1);
    }
    await page.getByTestId("tour-skip").click();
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
    await expect(page.getByTestId("tour-required-hint")).toBeVisible();
    const persona = page.locator('[data-tour="persona-switcher"]');
    if ((await persona.count()) > 0) {
      await expect(persona.first()).toBeVisible();
    } else {
      await expect(page.locator('[data-tour="account-entry"]')).toBeVisible();
    }
  });
});