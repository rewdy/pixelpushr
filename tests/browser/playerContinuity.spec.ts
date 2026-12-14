import { readFileSync } from "node:fs";
import type {
  ManifestItem,
  OverrideWindow,
  PlayerManifest,
} from "@pixelpushr/contracts/manifest";
import { expect, type Page, test } from "@playwright/test";

const origin = "http://127.0.0.1:5173";
const mp4 = readFileSync(new URL("../fixtures/crossfade.mp4", import.meta.url));
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5QAAAABJRU5ErkJggg==",
  "base64",
);
const video: ManifestItem = {
  id: "video",
  assetId: "video",
  playlistId: "video",
  kind: "video",
  url: `${origin}/continuity.mp4`,
  imageDurationMs: null,
  videoMode: "once",
  repeatDurationMs: null,
  audioEnabled: false,
};
const normal: ManifestItem = {
  ...video,
  id: "normal",
  kind: "image",
  url: `${origin}/continuity.png`,
  imageDurationMs: 60_000,
  videoMode: null,
};
const currentVideo = 'video[data-player-layer="current"]';
const currentImage = 'img[data-player-layer="current"]';

const expectOverrideCutoff = async (page: Page, endAt: string) => {
  const cut = await page.waitForFunction(
    (selector) => document.querySelector(selector) && Date.now(),
    currentImage,
  );
  expect(
    Math.abs(Number(await cut.jsonValue()) - Date.parse(endAt)),
  ).toBeLessThan(500);
};

const fixture = async (
  page: Page,
  getManifest: () => PlayerManifest | null,
) => {
  await page.route("**/continuity.mp4", (route) =>
    route.fulfill({ body: mp4, contentType: "video/mp4" }),
  );
  await page.route("**/continuity.png", (route) =>
    route.fulfill({ body: png, contentType: "image/png" }),
  );
  await page.route("**/api/player/continuity/heartbeat", (route) =>
    route.fulfill({ json: { received: true } }),
  );
  await page.route("**/api/player/continuity/manifest", (route) => {
    const manifest = getManifest();
    return manifest
      ? route.fulfill({ json: manifest })
      : route.fulfill({ status: 503 });
  });
  await page.goto("/player/continuity");
};

const manifestAt = (
  now: number,
  windows: OverrideWindow[],
  normalQueue = [normal],
): PlayerManifest => {
  const override =
    windows
      .filter(
        (window) =>
          Date.parse(window.startAt) <= now && now < Date.parse(window.endAt),
      )
      .sort((a, b) => b.priority - a.priority)[0] ?? null;
  return {
    display: { id: "fixture", name: "Fixture" },
    version: JSON.stringify(
      windows.map((window) => window.queue.map((entry) => entry.id)),
    ),
    serverTime: new Date(now).toISOString(),
    normalQueue,
    activeQueue: override?.queue ?? normalQueue,
    override,
    overrideWindows: windows,
    transitions: override ? [{ at: override.endAt, overrideId: null }] : [],
  };
};

const overrideUntil = (end: number): OverrideWindow => ({
  assignmentId: "countdown",
  priority: 1,
  startAt: new Date(end - 60_000).toISOString(),
  endAt: new Date(end).toISOString(),
  queue: [video],
});

test("failed and recovered manifest polls keep the playing video and offline cutoff", async ({
  page,
}) => {
  let offline = false;
  const window = overrideUntil(Date.now() + 2800);
  await fixture(page, () =>
    offline ? null : manifestAt(Date.now(), [window]),
  );
  const diagnostics = page.getByRole("region", { name: "Player diagnostics" });
  const active = page.locator(currentVideo);
  await expect
    .poll(() =>
      active.evaluate((element: HTMLVideoElement) => element.currentTime),
    )
    .toBeGreaterThan(0.15);
  await page.keyboard.press("d");
  const playingElement = await active.elementHandle();
  const source = await active.getAttribute("src");
  await expect
    .poll(() =>
      page.evaluate(async (url) => !!(await caches.match(url)), video.url),
    )
    .toBe(true);

  let lastTime = 0.15;
  for (const failure of [true, false, true]) {
    offline = failure;
    await expect(
      diagnostics.getByText(failure ? /\bOffline\b/ : /\bOnline\b/),
    ).toBeVisible();
    await expect(active).toHaveAttribute("src", source ?? "");
    const snapshot = await active.evaluate(
      (element: HTMLVideoElement, original) => ({
        sameElement: element === original,
        time: element.currentTime,
      }),
      playingElement,
    );
    expect(snapshot.sameElement).toBe(true);
    expect(snapshot.time).toBeGreaterThan(lastTime);
    lastTime = snapshot.time;
  }
  await expectOverrideCutoff(page, window.endAt);
});

test("a video keeps its source when the incoming layer becomes current", async ({
  page,
}) => {
  let offline = false;
  await fixture(page, () =>
    offline
      ? null
      : manifestAt(
          Date.now(),
          [],
          [{ ...normal, imageDurationMs: 1800 }, video],
        ),
  );
  const incoming = page.locator('video[data-player-layer="incoming"]');
  await expect(incoming).toHaveAttribute("src", video.url);
  const original = await incoming.elementHandle();
  offline = true;
  const active = page.locator(currentVideo);
  await expect(active).toHaveAttribute("src", video.url);
  expect(
    await active.evaluate((element, prior) => element === prior, original),
  ).toBe(true);
  await waitForPosition(page, 0.35);
});

test("a same-winner edit preserves playback until a higher-priority override wins", async ({
  page,
}) => {
  const window = overrideUntil(Date.now() + 30_000);
  let windows = [window];
  await fixture(page, () => manifestAt(Date.now(), windows));
  const active = page.locator(currentVideo);
  await expect
    .poll(() =>
      active.evaluate((element: HTMLVideoElement) => element.currentTime),
    )
    .toBeGreaterThan(0.15);
  await page.keyboard.press("d");
  const diagnostics = page.getByRole("region", { name: "Player diagnostics" });
  const playingElement = await active.elementHandle();
  windows = [{ ...window, queue: [{ ...video, id: "replacement" }] }];
  await expect(diagnostics.getByText(/Manifest \[\["repla/)).toBeVisible();
  expect(
    await active.evaluate(
      (element, original) => element === original,
      playingElement,
    ),
  ).toBe(true);
  await expect(active).toHaveAttribute("data-player-item", "video");

  windows = [
    ...windows,
    {
      ...window,
      assignmentId: "urgent",
      priority: 2,
      queue: [{ ...normal, id: "urgent" }],
    },
  ];
  await expect(
    page.locator('[data-player-layer="current"][data-player-item="urgent"]'),
  ).toBeVisible();
  await expect(active).toHaveCount(0);
});

const waitForPosition = async (page: Page, seconds: number) =>
  page.waitForFunction(
    ({ selector, seconds }) =>
      (document.querySelector<HTMLVideoElement>(selector)?.currentTime ?? 0) >
      seconds,
    { selector: currentVideo, seconds },
  );

const waitForCachedVideo = async (page: Page) => {
  await expect
    .poll(() =>
      page.evaluate(async (url) => !!(await caches.match(url)), video.url),
    )
    .toBe(true);
};

const hideCachedVideo = (page: Page) =>
  page.evaluate((url) => {
    const match = Cache.prototype.match;
    Cache.prototype.match = function (request, options) {
      return request === url
        ? Promise.resolve(undefined)
        : match.call(this, request, options);
    };
  }, video.url);

test("a failed video source resumes from cache and keeps its configured deadline", async ({
  page,
}) => {
  const duration = 2300;
  const repeat = {
    ...video,
    videoMode: "repeat" as const,
    repeatDurationMs: duration,
  };
  await fixture(page, () => manifestAt(Date.now(), [], [repeat, normal]));
  await waitForCachedVideo(page);
  await waitForPosition(page, 0.65);
  const active = page.locator(currentVideo);
  const interrupted = await active.evaluate((element: HTMLVideoElement) => {
    const checkpoint = element.currentTime;
    const startedAt = Date.now() - checkpoint * 1000;
    element.addEventListener(
      "seeked",
      () => {
        element.dataset.recoveryPosition = String(element.currentTime);
      },
      { once: true },
    );
    const observe: VideoFrameRequestCallback = (_time, frame) => {
      if (
        element.currentSrc.startsWith("blob:") &&
        getComputedStyle(element).visibility === "visible"
      ) {
        element.dataset.firstRecoveryFrame = String(frame.mediaTime);
        return;
      }
      element.requestVideoFrameCallback(observe);
    };
    element.requestVideoFrameCallback(observe);
    element.dispatchEvent(new Event("error"));
    return { checkpoint, startedAt };
  });

  await expect(active).toHaveAttribute("src", /^blob:/);
  await expect(active).toHaveAttribute("data-recovery-position", /.+/);
  await expect(active).toHaveAttribute("data-first-recovery-frame", /.+/);
  const recoveryPosition = Number(
    await active.getAttribute("data-recovery-position"),
  );
  expect(Math.abs(recoveryPosition - interrupted.checkpoint)).toBeLessThan(
    0.01,
  );
  const firstFrame = Number(
    await active.getAttribute("data-first-recovery-frame"),
  );
  // The fixture runs at 10 fps. Its frame timestamp can precede the seek
  // target by up to one frame even when the media clock seeks accurately.
  const fixtureFrameSeconds = 1 / 10;
  expect(firstFrame).toBeGreaterThanOrEqual(
    recoveryPosition - fixtureFrameSeconds,
  );
  expect(firstFrame).toBeLessThan(interrupted.checkpoint + 0.35);
  await waitForPosition(page, interrupted.checkpoint + 0.25);
  await page.waitForFunction(
    () => !!document.querySelector('img[data-player-layer="current"]'),
  );
  expect(Math.abs(Date.now() - interrupted.startedAt - duration)).toBeLessThan(
    500,
  );
});

for (const cache of ["missing", "unseekable"] as const) {
  test(`an interrupted single video waits when its cache is ${cache}`, async ({
    page,
  }) => {
    await page.clock.install();
    let queue = [video];
    await fixture(page, () => manifestAt(Date.now(), [], queue));
    await waitForCachedVideo(page);
    await waitForPosition(page, 0.35);
    if (cache === "missing") {
      await hideCachedVideo(page);
    } else {
      await page.locator(currentVideo).evaluate((element) => {
        const time = Object.getOwnPropertyDescriptor(
          HTMLMediaElement.prototype,
          "currentTime",
        );
        Object.defineProperty(element, "currentTime", {
          get: time?.get,
          set(value: number) {
            if ((this as HTMLVideoElement).currentSrc.startsWith("blob:"))
              throw new DOMException(
                "Fixture source cannot seek",
                "InvalidStateError",
              );
            time?.set?.call(this, value);
          },
        });
      });
    }
    await page.locator(currentVideo).dispatchEvent("error");
    const waiting = page.getByText("Waiting for playable media", {
      exact: true,
    });
    await expect(waiting).toBeVisible();
    await page.clock.fastForward(31_000);
    await expect(waiting).toBeVisible();
    await expect(page.locator("video")).toHaveCount(0);
    queue = [normal];
    await expect(
      page.locator('img[data-player-layer="current"]'),
    ).toBeVisible();
  });
}

test("a failed video with no cached copy skips to the next playable item", async ({
  page,
}) => {
  await fixture(page, () => manifestAt(Date.now(), [], [video, normal]));
  await waitForPosition(page, 0.35);
  await hideCachedVideo(page);
  await page.locator(currentVideo).dispatchEvent("error");
  await expect(page.locator(currentImage)).toBeVisible();
  await expect(page.locator(currentVideo)).toHaveCount(0);
});

test("a prolonged stall triggers a cached seek without resetting position", async ({
  page,
}) => {
  await page.clock.install();
  await fixture(page, () => manifestAt(Date.now(), [], [video, normal]));
  await waitForCachedVideo(page);
  await waitForPosition(page, 0.5);
  const active = page.locator(currentVideo);
  const position = await active.evaluate((element: HTMLVideoElement) => {
    element.pause();
    element.dispatchEvent(new Event("waiting"));
    return element.currentTime;
  });
  await page.clock.fastForward(10_100);
  await expect(active).toHaveAttribute("src", /^blob:/);
  await waitForPosition(page, position + 0.15);
  await expect(active).toBeVisible();
});

test("a late cached recovery cannot displace an expired override", async ({
  page,
}) => {
  const window = overrideUntil(Date.now() + 2200);
  let offline = false;
  await fixture(page, () =>
    offline ? null : manifestAt(Date.now(), [window]),
  );
  await waitForCachedVideo(page);
  await waitForPosition(page, 0.3);
  offline = true;
  await page.evaluate((url) => {
    const match = Cache.prototype.match;
    Cache.prototype.match = async function (request, options) {
      const result = await match.call(this, request, options);
      if (request === url) {
        document.body.dataset.waitingForCache = "true";
        await new Promise<void>((resolve) => {
          window.addEventListener("release-test-cache", () => resolve(), {
            once: true,
          });
        });
      }
      return result;
    };
  }, video.url);
  await page.locator(currentVideo).dispatchEvent("error");
  await expect(page.locator("body")).toHaveAttribute(
    "data-waiting-for-cache",
    "true",
  );
  const fallback = page.locator('img[data-player-layer="current"]');
  await expectOverrideCutoff(page, window.endAt);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("release-test-cache")),
  );
  await expect(fallback).toHaveAttribute("src", /^blob:/);
  await expect(page.locator("video")).toHaveCount(0);
});

test("a buffered play-once video waits for actual completion", async ({
  page,
}) => {
  await fixture(page, () => manifestAt(Date.now(), [], [video, normal]));
  await waitForPosition(page, 0.5);
  const active = page.locator(currentVideo);
  const checkpoint = await active.evaluate((element: HTMLVideoElement) => {
    element.pause();
    element.dispatchEvent(new Event("waiting"));
    return element.currentTime;
  });
  await page.waitForTimeout(3150);
  await expect(active).toBeVisible();
  expect(
    await active.evaluate((element: HTMLVideoElement) => element.currentTime),
  ).toBe(checkpoint);
  await expect(page.locator('img[data-player-layer="incoming"]')).toHaveCSS(
    "opacity",
    "0",
  );
  await active.evaluate((element: HTMLVideoElement) => element.play());
  await expect(page.locator('img[data-player-layer="current"]')).toBeVisible();
});
