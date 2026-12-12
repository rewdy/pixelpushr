import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import { getAdmin } from "../auth/guard";
import type { Database } from "../db/client";
import { firstRow } from "../db/rows";
import {
  assignments,
  mediaAssets,
  mediaAssetTags,
  mediaTags,
  playlistItems,
  playlists,
} from "../db/schema";
import type { createDynamoPlaylists } from "../dynamo/playlists";
import { ApiError } from "../http/errors";
import { parsePagination } from "../http/pagination";
import { parseJsonBody } from "../http/validation";
import type { MediaStorage } from "../media/storage";

type PlaylistDependencies = {
  storage: MediaStorage;
} & (
  | { db: Database["db"]; repository?: undefined }
  | { db?: undefined; repository: ReturnType<typeof createDynamoPlaylists> }
);
const playlistSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().max(2000).nullable().optional(),
});
const itemSchema = z.object({
  mediaAssetId: z.uuid(),
  imageDurationMs: z.number().int().min(1000).max(86400000).optional(),
  audioEnabled: z.boolean().optional(),
  videoMode: z.enum(["once", "repeat"]).optional(),
  repeatDurationMs: z.number().int().min(1000).max(86400000).optional(),
});
const itemsSchema = z.object({ items: z.array(itemSchema).max(500) });

/** Validates playback settings against the selected asset kind. */
export const validatePlaylistItem = (
  kind: "image" | "video",
  item: z.infer<typeof itemSchema>,
) => {
  if (kind === "image") {
    if (
      !item.imageDurationMs ||
      item.videoMode ||
      item.repeatDurationMs ||
      item.audioEnabled !== undefined
    )
      throw new ApiError(
        400,
        "invalid_request",
        "Images require a duration and cannot use video playback settings",
      );
  } else if (
    item.imageDurationMs ||
    !item.videoMode ||
    (item.videoMode === "repeat" && !item.repeatDurationMs) ||
    (item.videoMode === "once" && item.repeatDurationMs)
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      "Videos require play-once or repeat-for-duration settings",
    );
  }
};

const queryPlaylist = async (db: Database["db"], org: string, id: string) => {
  const playlist = await db.query.playlists.findFirst({
    where: and(eq(playlists.organizationId, org), eq(playlists.id, id)),
  });
  if (!playlist) throw new ApiError(404, "not_found", "Playlist not found");
  const rows = await db
    .select({ item: playlistItems, asset: mediaAssets })
    .from(playlistItems)
    .innerJoin(mediaAssets, eq(playlistItems.mediaAssetId, mediaAssets.id))
    .where(eq(playlistItems.playlistId, playlist.id))
    .orderBy(asc(playlistItems.position));
  const ids = [...new Set(rows.map(({ asset }) => asset.id))];
  const tagRows = ids.length
    ? await db
        .select({
          mediaAssetId: mediaAssetTags.mediaAssetId,
          id: mediaTags.id,
          name: mediaTags.name,
        })
        .from(mediaAssetTags)
        .innerJoin(mediaTags, eq(mediaAssetTags.tagId, mediaTags.id))
        .where(inArray(mediaAssetTags.mediaAssetId, ids))
    : [];
  return { playlist, rows, tagRows };
};

/** Registers playlist CRUD and atomic ordered-item editing. */
export const registerPlaylistRoutes = (
  app: Hono,
  { db, repository, storage }: PlaylistDependencies,
) => {
  app.get("/admin/playlists", async (context) => {
    const { membership } = getAdmin(context);
    const pagination = parsePagination((key) => context.req.query(key));
    if (repository)
      return context.json(
        await repository.list(membership.organizationId, pagination),
      );
    const base = db
      .select()
      .from(playlists)
      .where(eq(playlists.organizationId, membership.organizationId))
      .orderBy(asc(sql`lower(${playlists.name})`), asc(playlists.id));
    if (!pagination) return context.json({ playlists: await base });
    const [count] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(playlists)
      .where(eq(playlists.organizationId, membership.organizationId));
    const rows = await base
      .limit(pagination.pageSize)
      .offset((pagination.page - 1) * pagination.pageSize);
    return context.json({
      playlists: rows,
      ...pagination,
      total: count?.total ?? 0,
    });
  });

  app.post("/admin/playlists", async (context) => {
    const { membership } = getAdmin(context);
    const body = await parseJsonBody(context, playlistSchema);
    if (repository) {
      const playlist = await repository.create(membership.organizationId, body);
      return context.json({ playlist }, 201);
    }
    const playlist = firstRow(
      await db
        .insert(playlists)
        .values({ organizationId: membership.organizationId, ...body })
        .returning(),
    );
    return context.json({ playlist }, 201);
  });

  app.get("/admin/playlists/:id", async (context) => {
    const { membership } = getAdmin(context);
    const { playlist, rows, tagRows } = repository
      ? await repository.detail(
          membership.organizationId,
          context.req.param("id"),
        )
      : await queryPlaylist(
          db,
          membership.organizationId,
          context.req.param("id"),
        );
    return context.json({
      playlist,
      items: rows.map(({ item, asset }) => ({
        ...item,
        asset: {
          ...asset,
          contentVersion: asset.objectKey,
          tags: tagRows
            .filter((tag) => tag.mediaAssetId === asset.id)
            .map(({ id, name }) => ({ id, name }))
            .sort((a, b) => a.name.localeCompare(b.name)),
          url:
            asset.status === "ready"
              ? storage.publicUrl(asset.objectKey)
              : null,
          previewUrl:
            asset.status === "ready"
              ? asset.kind === "image"
                ? storage.publicUrl(asset.objectKey)
                : asset.thumbnailKey
                  ? storage.publicUrl(asset.thumbnailKey)
                  : null
              : null,
        },
      })),
    });
  });

  app.patch("/admin/playlists/:id", async (context) => {
    const { membership } = getAdmin(context);
    const body = await parseJsonBody(context, playlistSchema);
    if (repository) {
      const playlist = await repository.update(
        membership.organizationId,
        context.req.param("id"),
        body,
      );
      return context.json({ playlist });
    }
    const playlist = (
      await db
        .update(playlists)
        .set({ ...body, updatedAt: new Date() })
        .where(
          and(
            eq(playlists.organizationId, membership.organizationId),
            eq(playlists.id, context.req.param("id")),
          ),
        )
        .returning()
    )[0];
    if (!playlist) throw new ApiError(404, "not_found", "Playlist not found");
    return context.json({ playlist });
  });

  app.put("/admin/playlists/:id/items", async (context) => {
    const { membership } = getAdmin(context);
    const body = await parseJsonBody(context, itemsSchema);
    if (repository) {
      await repository.saveItems(
        membership.organizationId,
        context.req.param("id"),
        body.items,
        validatePlaylistItem,
      );
      return context.json({ updated: true, itemCount: body.items.length });
    }
    const playlist = await db.query.playlists.findFirst({
      where: and(
        eq(playlists.organizationId, membership.organizationId),
        eq(playlists.id, context.req.param("id")),
      ),
    });
    if (!playlist) throw new ApiError(404, "not_found", "Playlist not found");
    const assets = await Promise.all(
      body.items.map((item) =>
        db.query.mediaAssets.findFirst({
          where: and(
            eq(mediaAssets.organizationId, membership.organizationId),
            eq(mediaAssets.id, item.mediaAssetId),
          ),
        }),
      ),
    );
    body.items.forEach((item, position) => {
      const asset = assets[position];
      if (asset?.status !== "ready")
        throw new ApiError(
          400,
          "invalid_request",
          `Item ${position + 1} must reference a ready media asset`,
        );
      validatePlaylistItem(asset.kind, item);
    });
    await db.transaction(async (transaction) => {
      for (const assetId of [
        ...new Set(body.items.map((item) => item.mediaAssetId)),
      ].sort()) {
        const locked = await transaction.execute(sql`SELECT id FROM media_assets
          WHERE id = ${assetId} AND organization_id = ${membership.organizationId}
            AND status = 'ready' FOR SHARE`);
        if (!locked.length)
          throw new ApiError(
            409,
            "conflict",
            "Media changed while saving playlist",
          );
      }
      await transaction
        .delete(playlistItems)
        .where(eq(playlistItems.playlistId, playlist.id));
      if (body.items.length)
        await transaction.insert(playlistItems).values(
          body.items.map((item, position) => ({
            playlistId: playlist.id,
            mediaAssetId: item.mediaAssetId,
            position,
            imageDurationMs: item.imageDurationMs ?? null,
            videoMode: item.videoMode ?? null,
            audioEnabled: item.audioEnabled ?? true,
            repeatDurationMs: item.repeatDurationMs ?? null,
          })),
        );
      await transaction
        .update(playlists)
        .set({ updatedAt: new Date() })
        .where(eq(playlists.id, playlist.id));
    });
    return context.json({ updated: true, itemCount: body.items.length });
  });

  app.delete("/admin/playlists/:id", async (context) => {
    const { membership } = getAdmin(context);
    if (repository) {
      await repository.remove(
        membership.organizationId,
        context.req.param("id"),
      );
      return context.json({ deleted: true });
    }
    const playlist = await db.query.playlists.findFirst({
      where: and(
        eq(playlists.organizationId, membership.organizationId),
        eq(playlists.id, context.req.param("id")),
      ),
    });
    if (!playlist) throw new ApiError(404, "not_found", "Playlist not found");
    const assignment = await db.query.assignments.findFirst({
      where: eq(assignments.playlistId, playlist.id),
    });
    if (assignment)
      throw new ApiError(
        409,
        "conflict",
        "Remove display assignments before deleting this playlist",
      );
    await db.delete(playlists).where(eq(playlists.id, playlist.id));
    return context.json({ deleted: true });
  });
};
