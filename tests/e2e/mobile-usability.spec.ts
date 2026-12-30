import { expect, test } from "@playwright/test";

const sale = "20000000-0000-4000-8000-000000000001";
const rent = "30000000-0000-4000-8000-000000000001";
test.skip(process.env.E2E_BACKEND === "1", "Uses the local public catalogue fixtures");
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("licitatiero-language", "en");
    localStorage.setItem("licitatiero-optional-content", "rejected");
  });
});

test("comparison stays inside the page across phone and tablet rotation", async ({ page }) => {
  const path = `/compare?ids=${sale}&ids=${rent}&ids=`;
  await page.goto(path);
  const region = page.getByRole("region", { name: "Comparison table" });
  await expect(region).toBeVisible();
  for (const width of [320, 375, 390, 412, 768, 820, 1024, 1280]) {
    await page.setViewportSize({ width, height: width < 768 ? 812 : 800 });
    await expect(page.getByTestId("comparison-table")).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    await expect(page.getByLabel("Listing 1", { exact: true })).toHaveValue(sale);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  const toggle = page.getByRole("button", { name: "Open menu" });
  await toggle.click();
  const menu = page.getByRole("navigation", { name: "Mobile navigation" });
  await expect(menu.getByRole("link", { name: "Academy" })).toHaveAttribute("href", "/academy");
  await expect(menu.getByRole("link", { name: "Rewards" })).toHaveAttribute("href", "/rewards");
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await toggle.click();
  await menu.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/account\?/);
  expect(new URL(page.url()).searchParams.get("next")).toBe(path);
});

test("returning from a listing restores the visitor’s search", async ({ page }) => {
  await page.goto("/");
  const field = page.getByRole("textbox", { name: "Search neighborhood or home" });
  await field.fill("Cotroceni");
  await expect(page.locator(".property-card")).toHaveCount(1);
  await page.locator(".property-card").first().click();
  await expect(page.getByRole("link", { name: /Practise separately/ })).toHaveAttribute("href", /\/academy\?listing=/);
  await page.goBack();
  await expect(field).toHaveValue("Cotroceni");
  await expect(page.locator(".property-card")).toHaveCount(1);
});
