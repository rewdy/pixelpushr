import { expect, test } from "@playwright/test";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5QAAAABJRU5ErkJggg==",
  "base64",
);
const item = (id: string, duration: number) => ({
  id,
  playlistId: "playlist",
  assetId: id,
  kind: "image",
  url: `http://127.0.0.1:5173/${id}.png`,
  imageDurationMs: duration,
  videoMode: null,
  repeatDurationMs: null,
});
const manifest = (version: string, mediaId: string, duration = 1200) => ({
  display: { id: "fixture", name: "Fixture" },
  version,
  serverTime: new Date().toISOString(),
  normalQueue: [item(mediaId, duration)],
  activeQueue: [item(mediaId, duration)],
  override: null,
  transitions: [],
});

test("player observes reassignment at a queue boundary", async ({ page }) => {
  let current = manifest("v1", "first");
  await page.route("**/api/player/refresh/manifest", (route) =>
    route.fulfill({ json: current }),
  );
  await page.route("**/api/player/refresh/heartbeat", (route) =>
    route.fulfill({ json: { received: true } }),
  );
  await page.route("**/first.png", (route) =>
    route.fulfill({ body: png, contentType: "image/png" }),
  );
  await page.route("**/second.png", (route) =>
    route.fulfill({ body: png, contentType: "image/png" }),
  );
  await page.goto("/player/refresh");
  await expect(
    page.locator('img[data-player-layer="current"][src$="first.png"]'),
  ).toBeVisible();
  current = manifest("v2", "second");
  await page.waitForTimeout(500);
  await expect(
    page.locator('img[data-player-layer="current"][src$="first.png"]'),
  ).toBeVisible();
  await expect(
    page.locator('img[data-player-layer="current"][src$="second.png"]'),
  ).toBeVisible({
    timeout: 5000,
  });
});

test("cached manifest and media survive API and media outage on reload", async ({
  page,
}) => {
  const url = "http://127.0.0.1:5173/offline-fixture.png";
  let online = true;
  await page.route("**/api/player/offline-fixture/manifest", (route) =>
    online
      ? route.fulfill({ json: manifest("v1", "offline-fixture", 5000) })
      : route.abort(),
  );
  await page.route("**/api/player/offline-fixture/heartbeat", (route) =>
    online ? route.fulfill({ json: { received: true } }) : route.abort(),
  );
  await page.route("**/offline-fixture.png", (route) =>
    online
      ? route.fulfill({ body: png, contentType: "image/png" })
      : route.abort(),
  );
  await page.goto("/player/offline-fixture");
  await expect(page.locator('img[data-player-layer="current"]')).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(
        async (key) =>
          !!(await (
            await caches.open("pixelpushr-player-media-v1")
          ).match(key)),
        url,
      ),
    )
    .toBe(true);
  online = false;
  await page.reload();
  await expect(
    page.locator('img[data-player-layer="current"][src^="blob:"]'),
  ).toBeVisible();
  expect(
    await page
      .locator('img[data-player-layer="current"]')
      .evaluate((image: HTMLImageElement) => image.naturalWidth),
  ).toBeGreaterThan(0);
});

test("a failed preload cannot pin the player to the previous schedule", async ({
  page,
}) => {
  let current = manifest("v1", "first", 3500);
  let secondReady = false;
  await page.route("**/api/player/scheduled-update/manifest", (route) =>
    route.fulfill({
      json: { ...current, serverTime: new Date().toISOString() },
    }),
  );
  await page.route("**/api/player/scheduled-update/heartbeat", (route) =>
    route.fulfill({ json: { received: true } }),
  );
  await page.route("**/first.png", (route) =>
    route.fulfill({ body: png, contentType: "image/png" }),
  );
  await page.route("**/second.png", (route) =>
    secondReady
      ? route.fulfill({ body: png, contentType: "image/png" })
      : route.abort(),
  );

  await page.goto("/player/scheduled-update");
  await expect(
    page.locator('[data-player-layer="current"][data-player-item="first"]'),
  ).toBeVisible();
  await page.keyboard.press("d");
  const diagnostics = page.getByRole("region", { name: "Player diagnostics" });
  await expect(diagnostics.getByText("Now playing")).toBeVisible();
  current = manifest("v2", "second");
  await expect(
    diagnostics.getByText("Queued for next rollover (1)"),
  ).toBeVisible();
  await expect(diagnostics.getByText("Recent media error")).toBeVisible();
  secondReady = true;
  await expect(
    page.locator('[data-player-layer="current"][data-player-item="second"]'),
  ).toHaveJSProperty("complete", true);
  await expect(
    diagnostics.getByText("Queued for next rollover (1)"),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(diagnostics).toHaveCount(0);
});

test("waking a long-open player checks for updates immediately", async ({
  page,
}) => {
  const startingTime = new Date("2026-12-05T12:00:00Z");
  await page.clock.install({ time: startingTime });
  await page.clock.pauseAt(new Date(startingTime.getTime() + 1000));
  let version = "initial";
  await page.route("**/api/player/wake/manifest", (route) =>
    route.fulfill({
      json: {
        ...manifest(version, "first", 10000),
        serverTime: startingTime.toISOString(),
      },
    }),
  );
  await page.route("**/api/player/wake/heartbeat", (route) =>
    route.fulfill({ json: { received: true } }),
  );
  await page.route("**/first.png", (route) =>
    route.fulfill({ body: png, contentType: "image/png" }),
  );
  await page.goto("/player/wake");
  await expect(page.locator('img[data-player-layer="current"]')).toBeVisible();
  await page.keyboard.press("d");
  const diagnostics = page.getByRole("region", { name: "Player diagnostics" });
  await expect(diagnostics.getByText(/Manifest initial/)).toBeVisible();

  version = "resumed";
  await page.clock.setSystemTime(new Date("2026-12-08T12:00:00Z"));
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(diagnostics.getByText(/Manifest resumed/)).toBeVisible();

  version = "manual";
  await diagnostics
    .getByRole("button", { name: "Check for updates" })
    .press("Enter");
  await expect(diagnostics.getByText(/Manifest manual/)).toBeVisible();
});
