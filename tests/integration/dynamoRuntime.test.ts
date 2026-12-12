import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDynamoRuntime } from "../../apps/api/src/config/dynamoRuntime";
import { cleanupDynamoMedia } from "../../apps/api/src/dynamo/cleanup";
import { createDynamoContent } from "../../apps/api/src/dynamo/content";
import { testDynamoEndpoint } from "../config";
import {
  browserRequest,
  loginCookie,
  webOrigin,
} from "../fixtures/authRequests";
import { withDynamoTable } from "../helpers/dynamoTable";

test("DynamoDB-only runtime keeps media identity, schedules and playback through replacement and maintenance", async () => {
  await withDynamoTable(async (table) => {
    const directory = await mkdtemp(join(tmpdir(), "pixelpushr-dynamo-"));
    const env = {
      DYNAMODB_TABLE_NAME: table.tableName,
      DYNAMODB_ENDPOINT: testDynamoEndpoint,
      AUTH_MODE: "local",
      APP_ENV: "local",
      LOCAL_AUTH_SECRET: "local-dynamo-test-secret-over-32-characters",
      MAIL_FROM: "invites@example.com",
      SMTP_URL: "smtp://127.0.0.1:1025",
      MEDIA_STORAGE: "local",
      LOCAL_MEDIA_DIR: directory,
      PUBLIC_WEB_URL: webOrigin,
    };
    const runtime = createDynamoRuntime(env);
    const maintenance = createDynamoRuntime({ ...env, MAINTENANCE_MODE: "on" });
    try {
      const request = browserRequest(runtime.app);
      let cookie = "";
      const json = (path: string, method: string, data?: unknown) =>
        request(path, {
          method,
          headers: { cookie, "content-type": "application/json" },
          body: data === undefined ? undefined : JSON.stringify(data),
        });
      const owner = {
        email: "owner@example.com",
        password: "password-for-tests",
      };
      expect((await request("/health")).status).toBe(200);
      expect((await json("/auth/register", "POST", owner)).status).toBe(201);
      cookie = loginCookie(await json("/auth/login", "POST", owner));
      const created = await json("/setup", "POST", {
        name: "Office",
        timezone: "UTC",
      });
      expect(created.status).toBe(201);
      const { organization } = await created.json();
      const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
      const upload = async (uploadUrl: string) => {
        const target = new URL(uploadUrl);
        const result = await request(
          target.pathname.replace(/^\/api/, "") + target.search,
          {
            method: "PUT",
            headers: { "content-type": "image/png" },
            body: png,
          },
        );
        expect(result.status).toBe(200);
      };
      const original = await json("/admin/media/uploads", "POST", {
        name: "First asset",
        mimeType: "image/png",
        sizeBytes: png.length,
      });
      expect(original.status).toBe(201);
      const { asset, uploadUrl } = await original.json();
      await upload(uploadUrl);
      expect(
        (
          await json(`/admin/media/${asset.id}/complete`, "POST", {
            width: 1,
            height: 1,
          })
        ).status,
      ).toBe(200);
      const tagged = await json("/admin/media/bulk/tags", "POST", {
        assetIds: [asset.id],
        tags: ["Lobby"],
      });
      expect(tagged.status).toBe(200);
      expect(
        (
          await (
            await json("/admin/media?search=first&page=1&pageSize=1", "GET")
          ).json()
        ).total,
      ).toBe(1);
      const { playlist } = await (
        await json("/admin/playlists", "POST", { name: "Always" })
      ).json();
      const saved = await json(`/admin/playlists/${playlist.id}/items`, "PUT", {
        items: Array.from({ length: 500 }, () => ({
          mediaAssetId: asset.id,
          imageDurationMs: 1000,
        })),
      });
      expect(saved.status).toBe(200);
      expect((await saved.json()).itemCount).toBe(500);
      const { display } = await (
        await json("/admin/displays", "POST", { name: "Lobby" })
      ).json();
      const manifestPath = `${new URL(display.playerUrl).pathname}/manifest`;
      expect(
        (
          await json(`/admin/displays/${display.id}/always`, "PUT", {
            playlistIds: [playlist.id],
          })
        ).status,
      ).toBe(200);
      const first = await (await request(manifestPath)).json();
      expect(first.normalQueue).toHaveLength(500);
      const schedulePath = `/admin/displays/${display.id}/schedules`;
      expect(
        (
          await json(schedulePath, "POST", {
            playlistId: playlist.id,
            startLocal: "2026-11-10T10:00",
            endLocal: "2026-11-10T11:00",
            recurrence: "none",
          })
        ).status,
      ).toBe(201);
      const assignments = await (
        await json(`/admin/displays/${display.id}/assignments`, "GET")
      ).json();
      const schedule = assignments.assignments.find(
        ({ mode }: { mode: string }) => mode === "scheduled",
      );
      const editPath = `/admin/displays/${display.id}/assignments/${schedule.id}`;
      expect(
        (
          await json(editPath, "PATCH", {
            expectedVersion: schedule.version,
            endLocal: "2026-11-10T11:30",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await json(editPath, "PATCH", {
            expectedVersion: schedule.version,
            endLocal: "2026-11-10T12:00",
          })
        ).status,
      ).toBe(409);

      const replacement = await (
        await json(`/admin/media/${asset.id}/replacements`, "POST", {
          mimeType: "image/png",
          sizeBytes: png.length,
        })
      ).json();
      await upload(replacement.uploadUrl);
      expect(
        (
          await json(
            `/admin/media/${asset.id}/replacements/${replacement.replacementId}/complete`,
            "POST",
            { width: 1, height: 1 },
          )
        ).status,
      ).toBe(200);
      const latest = await (await request(manifestPath)).json();
      expect(latest.normalQueue[0].id).toBe(first.normalQueue[0].id);
      expect(latest.normalQueue[0].assetId).toBe(asset.id);
      expect(latest.normalQueue[0].url).not.toBe(first.normalQueue[0].url);
      expect(
        (
          await request(
            new URL(first.normalQueue[0].url).pathname.replace(/^\/api/, ""),
          )
        ).status,
      ).toBe(200);

      const readOnly = browserRequest(maintenance.app);
      expect((await readOnly(manifestPath)).status).toBe(200);
      const rejected = await readOnly(
        manifestPath.replace("/manifest", "/heartbeat"),
        { method: "POST" },
      );
      expect(rejected.status).toBe(503);
      expect(rejected.headers.get("retry-after")).toBe("30");

      const impact = await (
        await json("/admin/media/bulk/delete-impact", "POST", {
          assetIds: [asset.id],
        })
      ).json();
      expect(impact.totalItems).toBe(500);
      expect(
        (
          await json(`/admin/playlists/${playlist.id}/items`, "PUT", {
            items: [{ mediaAssetId: asset.id, imageDurationMs: 6000 }],
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await json("/admin/media/bulk/delete", "POST", {
            assetIds: [asset.id],
            snapshotToken: impact.snapshotToken,
          })
        ).status,
      ).toBe(409);
      expect(
        (await (await request(manifestPath)).json()).normalQueue,
      ).toHaveLength(1);

      const content = createDynamoContent(table);
      const revision = await content.revision(organization.id);
      const allPlaylists = await content.read(
        organization.id,
        revision,
        "playlists",
      );
      const extraPlaylists = Array.from({ length: 99 }, (_, index) => ({
        id: crypto.randomUUID(),
        name: `List ${index}`,
      }));
      const allAssets = await content.read(organization.id, revision, "assets");
      const moreAssets = Array.from({ length: 99 }, (_, index) => ({
        id: crypto.randomUUID(),
        name: `Fixture ${index}`,
      }));
      await content.publish(organization.id, revision, {
        playlists: [...allPlaylists, ...extraPlaylists],
        assets: [...allAssets, ...moreAssets],
      });
      const fullAssignment = await json(
        `/admin/displays/${display.id}/always`,
        "PUT",
        {
          playlistIds: [playlist.id, ...extraPlaylists.map(({ id }) => id)],
        },
      );
      expect(fullAssignment.status).toBe(200);
      const assigned = await json(
        `/admin/displays/${display.id}/assignments`,
        "GET",
      );
      expect(
        (await assigned.json()).assignments.filter(
          ({ mode }: { mode: string }) => mode === "always",
        ),
      ).toHaveLength(100);
      const bulkTagged = await json("/admin/media/bulk/tags", "POST", {
        assetIds: [asset.id, ...moreAssets.map(({ id }) => id)],
        tags: ["100 items"],
      });
      expect(await bulkTagged.json()).toEqual({ updated: 100 });
      expect(
        (
          await json(`/admin/displays/${display.id}/always`, "PUT", {
            playlistIds: [playlist.id],
          })
        ).status,
      ).toBe(200);
      const removed: string[] = [];
      await expect(
        cleanupDynamoMedia(
          content,
          {
            remove: async () => {
              throw new Error("simulated storage failure");
            },
          },
          organization.id,
          new Date(Date.now() + 2 * 86_400_000),
        ),
      ).rejects.toThrow("another cleanup attempt");
      const storage = {
        remove: async (key: string) => {
          removed.push(key);
        },
      };
      await cleanupDynamoMedia(
        content,
        storage,
        organization.id,
        new Date(Date.now() + 2 * 86_400_000),
      );
      expect(removed).toHaveLength(1);
      await cleanupDynamoMedia(
        content,
        storage,
        organization.id,
        new Date(Date.now() + 8 * 86_400_000),
      );
      expect(removed).toHaveLength(2);
      expect((await request(manifestPath)).status).toBe(200);
    } finally {
      maintenance.close();
      runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}, 20_000);
