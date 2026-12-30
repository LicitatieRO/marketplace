import { expect, test } from "@playwright/test";

test("Academy keeps practice isolated and resumes a clock lesson", async ({ page }) => {
  const unexpected: string[] = [];
  await page.addInitScript(() => {
    localStorage.setItem("licitatiero-language", "en");
    localStorage.setItem("licitatiero-optional-content", "rejected");
  });
  // This scenario can run against either demo or backend QA. Disable even
  // simulated coin issuance and fail any accidental marketplace mutation.
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/rewards") return route.fulfill({ status: 503, json: { error: "disabled" } });
    if (route.request().method() !== "GET") {
      unexpected.push(path);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto("/academy?tour=0");
  const main = page.getByRole("main");
  await expect(main.getByText("Practice only. Rewards are disabled.")).toBeVisible();
  await main.getByRole("combobox", { name: "Skill" }).selectOption("clock");
  await main.getByRole("button", { name: "Start practice" }).click();
  await main.getByRole("button", { name: "120 s" }).click();
  await main.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(main.getByRole("heading", { name: "Your decision" })).toBeVisible();
  await page.reload();
  await main.getByRole("button", { name: "Resume in this tab" }).click();
  await expect(main.getByText("Practice • No real bids")).toBeVisible();
  await main.getByRole("button", { name: "Walk away" }).click();
  await expect(main.getByText("Practice complete.")).toBeVisible();
  await expect(main.getByText(/Walking away protects/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(unexpected).toEqual([]);
});
