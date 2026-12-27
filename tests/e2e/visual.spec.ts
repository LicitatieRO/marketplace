import { expect, test } from "@playwright/test";
import {
  applyVisualStability,
  DEMO_LISTING_ID,
  installStableListingClock,
  prepareMainScreenshot,
  VISUAL_MATRIX,
  visualSnapshotName,
  type VisualMatrix,
} from "./helpers/visual-regression";

test.describe.configure({ mode: "parallel" });

test.skip(
  process.env.E2E_BACKEND === "1",
  "Visual suite uses the static demo catalogue (not the configured backend)",
);

test.use({ reducedMotion: "reduce" });

async function capturePage(
  page: Parameters<typeof prepareMainScreenshot>[0],
  testInfo: { project: { name: string } },
  matrix: VisualMatrix,
  pageKey: string,
  path: string,
  options?: { beforeGoto?: () => Promise<void> },
) {
  await applyVisualStability(page, matrix);
  if (options?.beforeGoto) {
    await options.beforeGoto();
  }
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("lang", matrix.language);
  await expect(page.locator("html")).toHaveAttribute("data-theme", matrix.theme);
  const main = await prepareMainScreenshot(page);
  await expect(main).toHaveScreenshot(
    visualSnapshotName(pageKey, matrix, testInfo.project.name),
    {
      timeout: 30_000,
    },
  );
}

for (const matrix of VISUAL_MATRIX) {
  test(`catalogue home (${matrix.language}/${matrix.theme})`, async ({
    page,
  }, testInfo) => {
    await capturePage(page, testInfo, matrix, "catalogue-home", "/");
    await expect(page.locator(".property-card")).toHaveCount(6);
  });

  test(`listing detail (${matrix.language}/${matrix.theme})`, async ({
    page,
  }, testInfo) => {
    await capturePage(
      page,
      testInfo,
      matrix,
      "listing-detail",
      `/listings/${DEMO_LISTING_ID}`,
      {
        beforeGoto: async () => {
          await installStableListingClock(page, DEMO_LISTING_ID);
        },
      },
    );
  });

  test(`account auth (${matrix.language}/${matrix.theme})`, async ({
    page,
  }, testInfo) => {
    await capturePage(page, testInfo, matrix, "account-auth", "/account");
  });

  test(`workspace (${matrix.language}/${matrix.theme})`, async ({
    page,
  }, testInfo) => {
    await capturePage(page, testInfo, matrix, "workspace", "/workspace");
  });
}