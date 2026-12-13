import { expect, test } from "bun:test";
import { cleanupDynamoMedia } from "../../apps/api/src/dynamo/cleanup";
import { createDynamoContent } from "../../apps/api/src/dynamo/content";
import { createDynamoPlaylists } from "../../apps/api/src/dynamo/playlists";
import { validatePlaylistItem } from "../../apps/api/src/playlists/routes";
import { withDynamoTable } from "../helpers/dynamoTable";

test("atomically publishes a full 500-item playlist and collects retired generations after readers finish", async () => {
  await withDynamoTable(async (table) => {
    const content = createDynamoContent(table);
    let now = Date.now();
    const clock = () => now;
    const empty = await content.revision("workspace");
    const rows = Array.from({ length: 500 }, (_, position) => ({
      id: String(position),
      playlistId: "playlist",
      position,
    }));
    const initial = await content.publish(
      "workspace",
      empty,
      {
        "playlist-items": rows,
        playlists: [{ id: "playlist" }],
      },
      clock,
    );
    const baseline = await content.revision("workspace");
    const results = await Promise.allSettled([
      content.publish(
        "workspace",
        baseline,
        { "playlist-items": [{ id: "first", playlistId: "playlist" }] },
        clock,
      ),
      content.publish(
        "workspace",
        baseline,
        { "playlist-items": [{ id: "second", playlistId: "playlist" }] },
        clock,
      ),
    ]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
      1,
    );
    const losing = results.find((result) => result.status === "rejected");
    expect(losing?.reason).toMatchObject({ status: 409, code: "conflict" });
    const active = await content.revision("workspace");
    expect(
      await content.read("workspace", active, "playlist-items"),
    ).toHaveLength(1);
    expect(await content.read("workspace", active, "playlists")).toEqual([
      { id: "playlist" },
    ]);
    expect(
      await content.read("workspace", initial, "playlist-items"),
    ).toHaveLength(500);
    expect(await content.collect("workspace", now)).toBe(0);
    now += 2 * 60 * 60_000;
    expect(await content.collect("workspace", now)).toBe(2);
    expect(await content.collect("workspace", now)).toBe(0);
    expect(
      await content.read("workspace", initial, "playlist-items"),
    ).toHaveLength(0);
    expect(
      await content.read("workspace", active, "playlist-items"),
    ).toHaveLength(1);
  });
});

test("a failed second collection never publishes a partially staged revision", async () => {
  await withDynamoTable(async (table) => {
    const content = createDynamoContent(table);
    const previous = await content.revision("workspace");
    const invalid = [{ id: "oversized", value: "x".repeat(300_000) }];
    await expect(
      content.publish("workspace", previous, {
        assets: [{ id: "staged" }],
        playlists: invalid,
      }),
    ).rejects.toThrow("exceeds its storage budget");
    expect(await content.revision("workspace")).toEqual(previous);
    expect(await content.read("workspace", previous, "assets")).toEqual([]);
    expect(
      await content.collect("workspace", Date.now() + 2 * 60 * 60_000),
    ).toBe(1);
    const saved = await content.publish("workspace", previous, {
      assets: [{ id: "saved" }],
    });
    expect(await content.read("workspace", saved, "assets")).toEqual([
      { id: "saved" },
    ]);
  });
});

test("playlist persistence retains ordered edits, durations and management rules", async () => {
  await withDynamoTable(async (table) => {
    const content = createDynamoContent(table);
    const playlists = createDynamoPlaylists(content);
    const org = "workspace";
    const playlist = await playlists.create(org, {
      name: "Lobby",
      description: "Morning",
    });
    await playlists.create(org, { name: "Evening" });
    const assets = [
      { id: "image", kind: "image", status: "ready" },
      { id: "video", kind: "video", status: "ready" },
    ];
    await content.publish(org, await content.revision(org), { assets });
    await playlists.saveItems(
      org,
      playlist.id,
      [
        { mediaAssetId: "video", videoMode: "once", audioEnabled: false },
        { mediaAssetId: "image", imageDurationMs: 6000 },
      ],
      validatePlaylistItem,
    );
    const detail = await playlists.detail(org, playlist.id);
    expect(detail.rows.map(({ item }) => item.mediaAssetId)).toEqual([
      "video",
      "image",
    ]);
    expect(detail.rows[0]?.item.audioEnabled).toBe(false);
    expect(detail.rows[1]?.item.imageDurationMs).toBe(6000);
    expect(
      await playlists.update(org, playlist.id, { name: "Lobby updated" }),
    ).toMatchObject({ description: "Morning" });
    expect(await playlists.list(org, { page: 2, pageSize: 1 })).toMatchObject({
      total: 2,
      playlists: [{ id: playlist.id }],
    });
    const assignment = {
      id: "assignment",
      playlistId: playlist.id,
      displayId: "display",
    };
    await content.publish(org, await content.revision(org), {
      assignments: [assignment],
    });
    await expect(playlists.remove(org, playlist.id)).rejects.toMatchObject({
      status: 409,
    });
  });
});

test("cleanup claims before storage deletion and cannot race a stale publication", async () => {
  await withDynamoTable(async (table) => {
    const org = "workspace";
    const content = createDynamoContent(table);
    const old = new Date(Date.now() - 86_400_000).toISOString();
    const active = { id: "asset", objectKey: "current", thumbnailKey: null };
    const retired = (objectKey: string) => ({
      id: objectKey,
      objectKey,
      expiresAt: old,
    });
    const baseline = await content.publish(org, await content.revision(org), {
      assets: [active],
      retirements: [retired("current"), retired("staging")],
    });
    const removed: string[] = [];
    const result = await cleanupDynamoMedia(
      content,
      {
        async remove(key) {
          removed.push(key);
          await expect(
            content.publish(org, baseline, {
              assets: [{ ...active, objectKey: key }],
              retirements: [retired("current")],
            }),
          ).rejects.toMatchObject({ status: 409 });
        },
      },
      org,
    );
    expect(result.removedObjects).toBe(1);
    expect(removed).toEqual(["staging"]);
    const after = await content.revision(org);
    expect(await content.read(org, after, "assets")).toEqual([active]);
    expect(await content.read(org, after, "retirements")).toEqual([
      retired("current"),
    ]);
  });
});
