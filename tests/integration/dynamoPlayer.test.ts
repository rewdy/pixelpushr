import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { registerPlayerRoutes } from "../../apps/api/src/displays/playerRoutes";
import { createDynamoContent } from "../../apps/api/src/dynamo/content";
import { createDynamoIdentity } from "../../apps/api/src/dynamo/identity";
import { createDynamoPlayer } from "../../apps/api/src/dynamo/player";
import { handleError } from "../../apps/api/src/http/errors";
import { withDynamoTable } from "../helpers/dynamoTable";

test("manifest reads only the requested display and linked rows", async () => {
  await withDynamoTable(async (table) => {
    const identity = createDynamoIdentity(table);
    const owner = await identity.createUser({
      subject: "owner",
      email: "owner@example.com",
    });
    const org = await identity.bootstrap(
      { name: "Office", timezone: "UTC" },
      owner.id,
    );
    const content = createDynamoContent(table);
    const storage = {
      publicUrl: (key: string) => `https://media.example.com/${key}`,
    };
    const player = createDynamoPlayer(table, content, identity, storage);
    const at = new Date("2026-12-11T18:00:00Z");
    const hash = createHash("sha256").update("lobby-token").digest("hex");
    const display = {
      id: "lobby",
      name: "Lobby",
      organizationId: org.id,
      playerTokenHash: hash,
    };
    const assignment = {
      id: "always",
      displayId: "lobby",
      playlistId: "main",
      enabled: true,
      position: 0,
      mode: "always",
      priority: 0,
      createdAt: at.toISOString(),
    };
    const main = {
      id: "one",
      playlistId: "main",
      mediaAssetId: "ready",
      position: 0,
      imageDurationMs: 8000,
      videoMode: null,
      repeatDurationMs: null,
    };
    const asset = {
      id: "ready",
      status: "ready",
      kind: "image",
      objectKey: "existing-key",
      thumbnailKey: null,
    };
    const override = {
      ...assignment,
      id: "override",
      playlistId: "notice",
      mode: "override",
      priority: 10,
      scheduleRuleId: "current-rule",
    };
    const rule = {
      id: "current-rule",
      recurrence: "none",
      startAt: "2026-12-11T17:00:00Z",
      endAt: "2026-12-11T19:00:00Z",
      timezone: "UTC",
      recurrenceUntil: null,
    };
    await player.claimToken(hash, {
      organizationId: org.id,
      displayId: display.id,
    });
    expect(await player.manifest("lobby-token", at)).toBeUndefined();
    await content.publish(org.id, await content.revision(org.id), {
      displays: [display, { ...display, id: "other-display" }],
      assignments: [
        assignment,
        override,
        {
          ...override,
          id: "unrelated",
          displayId: "other-display",
          playlistId: "other-playlist",
          scheduleRuleId: "other-rule",
        },
      ],
      "playlist-items": [
        main,
        { ...main, id: "notice", playlistId: "notice" },
        { ...main, id: "failed", mediaAssetId: "failed", position: 1 },
        {
          ...main,
          id: "other-item",
          playlistId: "other-playlist",
          mediaAssetId: "other-asset",
        },
      ],
      assets: [
        asset,
        { ...asset, id: "failed", status: "failed" },
        { ...asset, id: "other-asset" },
      ],
      rules: [rule, { ...rule, id: "other-rule" }],
    });

    const prefixes: string[] = [];
    const requested: string[] = [];
    const observed = {
      ...content,
      read: (async (...args: Parameters<typeof content.read>) => {
        prefixes.push(`${args[2]}:${args[3]}`);
        return content.read(...args);
      }) as typeof content.read,
      readIds: (async (...args: Parameters<typeof content.readIds>) => {
        const ids = [...args[3]];
        requested.push(...new Set(ids.map((id) => `${args[2]}:${id}`)));
        return content.readIds(args[0], args[1], args[2], ids);
      }) as typeof content.readIds,
    };
    const scoped = createDynamoPlayer(table, observed, identity, storage);
    const manifest = await scoped.manifest("lobby-token", at);
    expect(manifest?.normalQueue.map(({ id, url }) => ({ id, url }))).toEqual([
      { id: "always:one", url: "https://media.example.com/existing-key" },
    ]);
    expect(manifest?.activeQueue.map(({ id }) => id)).toEqual([
      "override:notice",
    ]);
    expect(manifest?.serverTime).toBe(at.toISOString());
    expect(prefixes.sort()).toEqual([
      "assignments:lobby",
      "playlist-items:main",
      "playlist-items:notice",
    ]);
    expect(requested.sort()).toEqual([
      "assets:failed",
      "assets:ready",
      "displays:lobby",
      "rules:current-rule",
    ]);
    expect(
      await player.preview({ organizationId: org.id, displayId: "lobby" }, at),
    ).toEqual(manifest);

    const app = new Hono();
    app.onError(handleError);
    registerPlayerRoutes(app, player);
    const response = await app.request("/player/lobby-token/manifest");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await player.manifest("invalid-token", at)).toBeUndefined();
    expect(
      (
        await app.request("/player/lobby-token/heartbeat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ health: "playing" }),
        })
      ).status,
    ).toBe(200);
    expect(
      JSON.parse((await player.health("lobby"))?.lastHealth ?? "{}"),
    ).toEqual({ health: "playing" });
  });
});
