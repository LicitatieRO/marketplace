import { expect, test } from "@playwright/test";

test.use({ trace: "off", screenshot: "off" });
test.skip(
  process.env.E2E_BACKEND === "1" && process.env.REWARDS_SIMULATION !== "1",
  "requires simulation adapter",
);

test("guest rewards work at phone, tablet and desktop widths", async ({
  page,
}) => {
  const statuses: number[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/rewards")
      statuses.push(response.status());
  });
  await page.addInitScript(() => {
    localStorage.setItem("licitatiero-language", "en");
    localStorage.setItem("licitatiero-optional-content", "rejected");
  });
  await page.goto("/rewards?tour=0");
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { name: "Rewards", exact: true }),
  ).toBeVisible();
  await main.getByRole("button", { name: "Check in", exact: true }).click();
  await expect(main.getByRole("button", { name: "Checked in" })).toBeDisabled();
  const game = main
    .getByRole("heading", { name: /budget.*next bid/i })
    .locator("..");
  await game.getByRole("button", { name: "Bid", exact: true }).click();
  await expect(game.getByText("Stay within your budget.")).toBeVisible();
  await game.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(game.getByText("Solved today")).toBeVisible();
  for (const width of [375, 820, 1280]) {
    await page.setViewportSize({ width, height: 812 });
    await main.getByRole("button", { name: "Store", exact: true }).click();
    await expect(
      main.getByRole("heading", { name: "Triumphal Arch frame" }),
    ).toBeVisible();
    await expect(
      main.getByRole("link", { name: "Verified account required" }).first(),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      )
      .toBeLessThanOrEqual(1);
    const category = main.getByRole("combobox", { name: "Category" });
    await category.selectOption("frame");
    await expect(
      main.getByRole("heading", { name: "Strategy workshop" }),
    ).toHaveCount(0);
    await main
      .getByRole("button", { name: "Wishlist Triumphal Arch frame" })
      .click();
    await expect(
      main.getByRole("button", { name: "Wishlist Triumphal Arch frame" }),
    ).toHaveAttribute("aria-pressed", "true");
    await main
      .getByRole("button", { name: "Wishlist Triumphal Arch frame" })
      .click();
    await expect(
      main.getByRole("button", { name: "Wishlist Triumphal Arch frame" }),
    ).toHaveAttribute("aria-pressed", "false");
    await main.getByRole("button", { name: "Missions", exact: true }).click();
  }
  expect(statuses.length).toBeGreaterThan(0);
  expect(statuses.every((status) => status === 200)).toBe(true);
});

test("guest transfer moves progress between isolated contexts", async ({
  browser,
  baseURL,
}) => {
  const source = await browser.newContext({ baseURL });
  const destination = await browser.newContext({ baseURL });
  try {
    for (const context of [source, destination]) {
      await context.addInitScript(() => {
        localStorage.setItem("licitatiero-language", "en");
        localStorage.setItem("licitatiero-optional-content", "rejected");
      });
    }
    const from = await source.newPage();
    const to = await destination.newPage();
    await from.goto("/rewards?tour=0");
    await from.getByRole("button", { name: "Check in", exact: true }).click();
    await expect(
      from.getByRole("button", { name: "Checked in" }),
    ).toBeDisabled();
    await from.getByRole("button", { name: "Transfer", exact: true }).click();
    await from.getByRole("button", { name: "QR transfer" }).click();
    await expect(from.locator("main code")).toBeVisible();
    await expect(from.locator('svg[width="160"][height="160"]')).toBeVisible();
    // Keep the single-use token in memory and out of assertions and test output.
    const token = await from.locator("main code").textContent();
    if (!token) throw new Error("Transfer token unavailable");
    await to.goto("/rewards?tour=0");
    await to.getByRole("button", { name: "Transfer", exact: true }).click();
    await to
      .getByLabel("Restore in a browser with no progress")
      .evaluate((element, value) => {
        const input = element as HTMLInputElement;
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, token);
    await to.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(
      to.getByRole("button", { name: "Missions", exact: true }),
    ).toBeVisible();
    await to.getByRole("button", { name: "Missions", exact: true }).click();
    await expect(to.getByRole("button", { name: "Checked in" })).toBeDisabled();
  } finally {
    await source.close();
    await destination.close();
  }
});

test("a verified account receives a guest award only once across two simultaneous confirmations", async ({
  request,
  playwright,
  baseURL,
}, info) => {
  test.skip(
    process.env.E2E_BACKEND !== "1" || info.project.name !== "desktop",
    "one isolated local backend race",
  );
  const origin = new URL(baseURL!).origin;
  expect(["localhost", "127.0.0.1"]).toContain(new URL(origin).hostname);
  const headers = { Origin: origin };
  const sync = async () => {
    const response = await request.post("/api/rewards", {
      headers,
      data: { action: "sync" },
    });
    expect(response.status()).toBe(200);
    return (await response.json()).state;
  };
  const guest = await sync();
  expect(guest.signed).toBe(false);
  const earn = await request.post("/api/rewards", {
    headers,
    data: { action: "earn", actor: guest.actor, kind: "checkin", key: "daily" },
  });
  expect(earn.status()).toBe(200);
  expect((await earn.json()).state.balance).toBe(10);
  const login = await request.post("/api/auth", {
    headers,
    data: {
      action: "login",
      email: process.env.E2E_BUYER_EMAIL,
      password: process.env.E2E_BUYER_PASSWORD || process.env.E2E_PASSWORD,
    },
  });
  expect(login.status()).toBe(200);
  const before = await sync();
  expect(before.verified).toBe(true);
  expect(Boolean(before.merge)).toBe(true);
  const second = await playwright.request.newContext({
    baseURL,
    storageState: await request.storageState(),
  });
  try {
    const data = {
      action: "merge",
      actor: before.actor,
      token: before.merge.token,
    };
    const results = await Promise.all(
      [request, second].map((client) =>
        client.post("/api/rewards", { headers, data }),
      ),
    );
    expect(results.map((response) => response.status()).sort()).toEqual([
      200, 409,
    ]);
    const after = await sync();
    expect(after.merge).toBeNull();
    expect(after.balance).toBe(before.balance + before.merge.addedCoins);
    expect(
      after.history.filter(
        (event: { kind: string }) => event.kind === "checkin",
      ),
    ).toHaveLength(1);
  } finally {
    await second.dispose();
  }
});
