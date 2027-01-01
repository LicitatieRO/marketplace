import { expect, test } from "@playwright/test";

test.describe("social login (coming soon) and data deletion legal page", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("licitatiero-theme", "light");
      localStorage.setItem("licitatiero-optional-content", "rejected");
    });
  });

  test("login page shows three disabled coming-soon provider buttons (RO)", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem("licitatiero-language", "ro");
    });
    await page.goto("/account?mode=login");
    await expect(page.getByTestId("social-login")).toBeVisible();
    for (const provider of ["google", "apple", "facebook"]) {
      const button = page.getByTestId(`social-login-${provider}`);
      await expect(button).toBeVisible();
      await expect(button).toBeDisabled();
      await expect(button).toContainText("În curând");
    }
  });

  test("/legal/data-deletion renders in Romanian and English", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem("licitatiero-language", "ro");
    });
    await page.goto("/legal/data-deletion");
    await expect(
      page.getByRole("heading", {
        name: "Instrucțiuni de ștergere a datelor (cerință Meta)",
      }),
    ).toBeVisible();

    await page.addInitScript(() => {
      localStorage.setItem("licitatiero-language", "en");
    });
    await page.goto("/legal/data-deletion");
    await expect(
      page.getByRole("heading", {
        name: "Data deletion instructions (Meta requirement)",
      }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Notifications you received and auction invitations you never acted on are also deleted with your account.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        "If you sent auction invitations or placed bids, automatic deletion may be blocked",
      ),
    ).toBeVisible();
    await expect(page.getByText("favourites, notifications or promotions")).toHaveCount(0);
    await expect(
      page.getByText(
        "In-app deletion is available if your account has no recorded activity (for example listings, auctions, bids, reservations, messages, viewing requests, favourites or promotions).",
      ),
    ).toBeVisible();
  });

  for (const [role, staff, assurance] of [
    ["member with MFA", false, "aal2"],
    ["staff awaiting MFA", true, "aal1"],
    ["staff with MFA", true, "aal2"],
  ] as const) {
    test(`signed-in account fits long identities for ${role}`, async ({
      page,
    }, info) => {
      const phone = info.project.name === "mobile";
      const email =
        "a.long.professional.account.name.for.testing@example.invalid";
      const viewer = {
        id: "00000000-0000-4000-8000-000000000001",
        email,
        display_name: "",
        aal: assurance,
        is_staff: staff,
      };
      await page.route("**/api/session", (route) =>
        route.fulfill({ json: { data: viewer, configured: true } }),
      );
      await page.route("**/api/workspace", (route) =>
        route.fulfill({ json: { data: { favorites: [] } } }),
      );
      await page.route("**/api/account/identities", (route) =>
        route.fulfill({
          json: {
            data: {
              identities: [{ id: "test", provider: "google", email }],
              canUnlink: false,
            },
          },
        }),
      );
      await page.goto("/account");
      const account = page.locator(".account-signed-in");
      await expect(account.locator(".account-security")).toBeVisible();
      await expect(account.locator(".security-verified")).toHaveCount(
        assurance === "aal2" ? 1 : 0,
      );
      await expect(account.locator(".staff-security")).toHaveCount(
        staff ? 1 : 0,
      );
      if (staff && assurance === "aal1")
        await expect(account.locator(".staff-security")).toContainText("aal2");
      await expect(account.locator(".account-identities-list")).toContainText(
        email,
      );
      await expect(account.locator("h2")).toContainText(email.split("@")[0]);
      for (const width of phone ? [375, 320] : [1280, 820]) {
        await page.setViewportSize({ width, height: phone ? 812 : 800 });
        await expect(async () => {
          const fits = await account.evaluate((el) => {
            const root = document.documentElement;
            const card = el.closest(".account-form-wrap")!;
            const grid = el.closest(".account-page")!.getBoundingClientRect();
            return (
              root.scrollWidth <= root.clientWidth &&
              card.scrollWidth <= card.clientWidth &&
              card.getBoundingClientRect().right <= grid.right + 1 &&
              Array.from(el.querySelectorAll("h2, p, li")).every(
                (node) => node.scrollWidth <= node.clientWidth,
              )
            );
          });
          expect(fits, "account width " + width).toBe(true);
        }).toPass({ timeout: 3500 });
      }
    });
  }
});
