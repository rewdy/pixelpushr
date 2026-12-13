import { expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { createApp } from "../../apps/api/src/app";
import { createDynamoSessions } from "../../apps/api/src/auth/dynamoSessions";
import { createLocalAuth } from "../../apps/api/src/auth/localAuth";
import { createSessions } from "../../apps/api/src/auth/sessions";
import { createDynamoRuntime } from "../../apps/api/src/config/dynamoRuntime";
import { createDatabase } from "../../apps/api/src/db/client";
import {
  assignments,
  displays,
  mediaAssets,
  memberships,
  organizations,
  playlistItems,
  playlists,
} from "../../apps/api/src/db/schema";
import { resolveAlwaysManifest } from "../../apps/api/src/displays/routes";
import { createDynamoContent } from "../../apps/api/src/dynamo/content";
import { createDynamoIdentity } from "../../apps/api/src/dynamo/identity";
import { createDynamoPlayer } from "../../apps/api/src/dynamo/player";
import { createDynamoSessionStore } from "../../apps/api/src/dynamo/sessions";
import type { MediaStorage } from "../../apps/api/src/media/storage";
import { importSnapshot } from "../../apps/api/src/migration/importSnapshot";
import { readPostgresSnapshot } from "../../apps/api/src/migration/postgresSnapshot";
import { verifyImportedManifests } from "../../apps/api/src/migration/verifyManifests";
import { testDatabaseAdminUrl, testDynamoEndpoint } from "../config";
import { browserRequest, webOrigin } from "../fixtures/authRequests";
import { withDynamoTable } from "../helpers/dynamoTable";

test("rehearses frozen PostgreSQL import and verifies the existing session and display manifest", async () => {
  const dbName = `pixelpushr_import_${randomUUID().replaceAll("-", "")}`;
  const admin = postgres(testDatabaseAdminUrl);
  const url = new URL(testDatabaseAdminUrl);
  url.pathname = dbName;
  await admin`CREATE DATABASE ${admin(dbName)}`;
  const connection = createDatabase(url.toString());
  try {
    const { db } = connection;
    await migrate(db, {
      migrationsFolder: new URL("../../apps/api/drizzle", import.meta.url)
        .pathname,
    });
    const pass = "test-password-longer-than-thirty-two-characters";
    const mail = "owner@example.com";
    const auth = createLocalAuth(db, pass);
    await auth.signUp(mail, pass);
    const owner = await db.query.users.findFirst({
      columns: { id: true, email: true },
    });
    if (!owner) throw new Error("Missing source owner");
    const orgId = randomUUID();
    const displayId = randomUUID();
    const playlistId = randomUUID();
    const assetId = randomUUID();
    const token = "existing-display-token";
    await db
      .insert(organizations)
      .values({ id: orgId, name: "Office", timezone: "America/Chicago" });
    await db
      .insert(memberships)
      .values({ organizationId: orgId, userId: owner.id, role: "owner" });
    await db.insert(displays).values({
      id: displayId,
      organizationId: orgId,
      name: "Lobby",
      playerToken: token,
      playerTokenHash: createHash("sha256").update(token).digest("hex"),
      lastHealth: '{"health":"playing"}',
      lastSeenAt: new Date(),
    });
    await db.insert(mediaAssets).values({
      id: assetId,
      organizationId: orgId,
      name: "Asset",
      objectKey: "live-object",
      kind: "image",
      status: "ready",
      mimeType: "image/png",
      sizeBytes: 10,
    });
    await db
      .insert(playlists)
      .values({ id: playlistId, organizationId: orgId, name: "Main" });
    await db.insert(playlistItems).values({
      playlistId,
      mediaAssetId: assetId,
      imageDurationMs: 3000,
      position: 0,
    });
    await db
      .insert(assignments)
      .values({ displayId, playlistId, mode: "always" });
    const credential = await createSessions(db, auth).login(mail, pass);
    const screen = await db.query.displays.findFirst();
    if (!screen) throw new Error("Missing source display");
    const storage = {
      publicUrl: (key: string) => `https://media.example.com/${key}`,
    };
    const at = new Date("2026-12-11T18:00:00Z");
    const expected = await resolveAlwaysManifest(
      db,
      storage as MediaStorage,
      screen,
      at,
    );
    const snapshot = await readPostgresSnapshot(db);

    await withDynamoTable(async (table) => {
      const malformed = { ...snapshot, assets: [] };
      await expect(importSnapshot(malformed, table)).rejects.toThrow(
        "missing record reference",
      );
      let writes = 0;
      table.document.middlewareStack.add(
        (next, context) => async (args) => {
          if (context.commandName?.startsWith("Put") && ++writes === 4)
            throw new Error("Simulated import interruption");
          return next(args);
        },
        { name: "interruptImport", step: "initialize" },
      );
      try {
        await expect(importSnapshot(snapshot, table)).rejects.toThrow(
          "Simulated import interruption",
        );
      } finally {
        table.document.middlewareStack.remove("interruptImport");
      }
      const report = await importSnapshot(snapshot, table);
      expect(report.collections.assets).toBe(1);
      expect(
        await verifyImportedManifests(db, table, snapshot.screens, storage, at),
      ).toBe(1);
      await expect(
        verifyImportedManifests(
          db,
          table,
          snapshot.screens.map((display) => ({
            ...display,
            playerToken: "invalid",
          })),
          storage,
          at,
        ),
      ).rejects.toThrow("differs from its source");
      let publicManifest = expected;
      const publicServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          if (new URL(request.url).pathname !== `/api/player/${token}/manifest`)
            return new Response(null, { status: 404 });
          return Response.json(publicManifest);
        },
      });
      try {
        expect(
          await verifyImportedManifests(
            db,
            table,
            snapshot.screens,
            storage,
            new Date(),
            publicServer.url.href,
          ),
        ).toBe(1);
        publicManifest = { ...expected, version: "incorrect" };
        await expect(
          verifyImportedManifests(
            db,
            table,
            snapshot.screens,
            storage,
            new Date(),
            publicServer.url.href,
          ),
        ).rejects.toThrow("differs from its source");
      } finally {
        publicServer.stop(true);
      }
      expect(await importSnapshot(snapshot, table)).toEqual(report);
      await expect(
        importSnapshot(
          {
            ...snapshot,
            assets: snapshot.assets.map((asset) => ({
              ...asset,
              name: "Modified snapshot",
            })),
          },
          table,
        ),
      ).rejects.toThrow("different data");

      const content = createDynamoContent(table);
      const identity = createDynamoIdentity(table);
      const player = createDynamoPlayer(table, content, identity, storage);
      expect(await player.manifest(token, at)).toEqual(expected);
      expect(await player.health(displayId)).toMatchObject({
        lastHealth: '{"health":"playing"}',
      });
      const sessions = createDynamoSessions(
        createDynamoSessionStore(table),
        identity,
        auth,
      );
      expect((await sessions.resolve(credential)).user.id).toBe(owner.id);
      const mediaStorage = storage as MediaStorage;
      const source = createApp({
        db,
        auth,
        storage: mediaStorage,
        publicWebUrl: webOrigin,
        mailer: { send: async () => undefined },
        maintenance: true,
      });
      const env = {
        DYNAMODB_TABLE_NAME: table.tableName,
        DYNAMODB_ENDPOINT: testDynamoEndpoint,
        LOCAL_AUTH_SECRET: pass,
        MEDIA_STORAGE: "s3",
        MEDIA_PUBLIC_URL: "https://media.example.com",
        MAIL_FROM: "invites@example.com",
        SMTP_URL: "smtp://127.0.0.1:1025",
        PUBLIC_WEB_URL: webOrigin,
      };
      const staged = createDynamoRuntime({ ...env, MAINTENANCE_MODE: "on" });
      const serving = createDynamoRuntime(env);
      const previousCompatibleBuild = createDynamoRuntime(env);
      try {
        let route = browserRequest(source);
        const manifestPath = `/player/${token}/manifest`;
        const headers = {
          cookie: `pixelpushr-session=${credential}`,
          "content-type": "application/json",
        };
        const write = () =>
          route(`/admin/displays/${displayId}`, {
            method: "PATCH",
            headers,
            body: JSON.stringify({ name: "Edited after cutover" }),
          });
        expect((await write()).status).toBe(503);
        expect((await route(manifestPath)).status).toBe(200);
        route = browserRequest(staged.app);
        expect((await write()).status).toBe(503);
        expect((await route(manifestPath)).status).toBe(200);
        route = browserRequest(source);
        expect((await route(manifestPath)).status).toBe(200);
        route = browserRequest(serving.app);
        expect((await write()).status).toBe(200);
        route = browserRequest(previousCompatibleBuild.app);
        expect((await (await route(manifestPath)).json()).display.name).toBe(
          "Edited after cutover",
        );
        expect(
          (await (await browserRequest(source)(manifestPath)).json()).display
            .name,
        ).toBe("Lobby");
      } finally {
        staged.close();
        serving.close();
        previousCompatibleBuild.close();
      }
    });
  } finally {
    await connection.close();
    await admin`DROP DATABASE IF EXISTS ${admin(dbName)} WITH (FORCE)`;
    await admin.end();
  }
}, 20_000);
