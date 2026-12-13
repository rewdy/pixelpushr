import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { browserTestApiPort, testDynamoEndpoint } from "../config";
import { withDynamoTable } from "../helpers/dynamoTable";

test("DynamoDB player renders uploaded media from the real API", async ({
  page,
  request,
}) => {
  await withDynamoTable(async (table) => {
    const directory = await mkdtemp(
      join(tmpdir(), "pixelpushr-dynamo-browser-"),
    );
    const origin = "http://127.0.0.1:5173";
    const api = spawn("bun", ["apps/api/src/local.ts"], {
      env: {
        ...process.env,
        PORT: String(browserTestApiPort),
        AWS_REGION: "us-east-1",
        DYNAMODB_TABLE_NAME: table.tableName,
        DYNAMODB_ENDPOINT: testDynamoEndpoint,
        APP_ENV: "local",
        AUTH_MODE: "local",
        LOCAL_AUTH_SECRET: "test-secret-longer-than-thirty-two-characters",
        MEDIA_STORAGE: "local",
        LOCAL_MEDIA_DIR: directory,
        PUBLIC_WEB_URL: origin,
        MAIL_FROM: "invites@example.com",
        SMTP_URL: "smtp://127.0.0.1:1025",
        MAINTENANCE_MODE: "off",
      },
      stdio: "ignore",
    });
    try {
      await expect
        .poll(async () => {
          try {
            const result = await fetch(
              `http://127.0.0.1:${browserTestApiPort}/health`,
            );
            return result.status;
          } catch {
            return 0;
          }
        })
        .toBe(200);
      const headers = { origin };
      const account = {
        email: "owner@example.com",
        password: "browser-password-123456",
      };
      expect(
        (
          await request.post("/api/auth/register", { headers, data: account })
        ).status(),
      ).toBe(201);
      expect(
        (
          await request.post("/api/auth/login", { headers, data: account })
        ).status(),
      ).toBe(200);
      expect(
        (
          await request.post("/api/setup", {
            headers,
            data: { name: "Office", timezone: "UTC" },
          })
        ).status(),
      ).toBe(201);
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5QAAAABJRU5ErkJggg==",
        "base64",
      );
      const upload = async (name: string) => {
        const starting = await request.post("/api/admin/media/uploads", {
          headers,
          data: { name, mimeType: "image/png", sizeBytes: png.length },
        });
        expect(starting.status()).toBe(201);
        const { asset, uploadUrl } = await starting.json();
        expect(
          (
            await request.put(uploadUrl, {
              headers: { "content-type": "image/png" },
              data: png,
            })
          ).status(),
        ).toBe(200);
        const object = new URL(uploadUrl);
        object.search = "";
        const bytes = await (await request.get(object.toString())).body();
        expect(bytes.length).toBe(png.length);
        const completed = await request.post(
          `/api/admin/media/${asset.id}/complete`,
          { headers, data: { width: 1, height: 1 } },
        );
        expect(completed.status()).toBe(200);
        const result = await completed.json();
        expect(result.asset.status, result.asset.failureReason).toBe("ready");
        return asset.id as string;
      };
      const assets = await Promise.all([upload("First"), upload("Second")]);
      const { playlist } = await (
        await request.post("/api/admin/playlists", {
          headers,
          data: { name: "Loop" },
        })
      ).json();
      expect(
        (
          await request.put(`/api/admin/playlists/${playlist.id}/items`, {
            headers,
            data: {
              items: assets.map((mediaAssetId) => ({
                mediaAssetId,
                imageDurationMs: 1500,
              })),
            },
          })
        ).status(),
      ).toBe(200);
      const { display } = await (
        await request.post("/api/admin/displays", {
          headers,
          data: { name: "Lobby" },
        })
      ).json();
      expect(
        (
          await request.put(`/api/admin/displays/${display.id}/always`, {
            headers,
            data: { playlistIds: [playlist.id] },
          })
        ).status(),
      ).toBe(200);
      await page.goto(display.playerUrl);
      const current = page.locator('img[data-player-layer="current"]');
      await expect(current).toBeVisible();
      await expect
        .poll(() =>
          current.evaluate((image) => (image as HTMLImageElement).naturalWidth),
        )
        .toBeGreaterThan(0);
      const first = await current.getAttribute("src");
      await expect.poll(() => current.getAttribute("src")).not.toBe(first);
    } finally {
      if (api.exitCode === null && api.signalCode === null) {
        const stopped = once(api, "exit");
        api.kill("SIGTERM");
        await stopped;
      }
      await rm(directory, { recursive: true, force: true });
    }
  });
});
