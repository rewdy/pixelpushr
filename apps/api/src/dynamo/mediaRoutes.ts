import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { getAdmin } from "../auth/guard";
import { ApiError } from "../http/errors";
import { parsePagination } from "../http/pagination";
import { parseJsonBody } from "../http/validation";
import {
  buildBulkMediaDeleteImpact,
  buildMediaDeleteImpact,
} from "../media/deleteImpact";
import {
  bulkDeleteSchema,
  bulkImpactSchema,
  bulkTagsSchema,
  completeSchema,
  deleteSchema,
  readBoundedThumbnail,
  renameSchema,
  replacementSchema,
  serializeAsset,
  tagsSchema,
  uploadSchema,
} from "../media/routeSettings";
import type { MediaStorage } from "../media/storage";
import {
  uploadDeclarationFailure,
  uploadedMediaFailure,
} from "../media/uploadValidation";
import { supportedMedia } from "../media/validation";
import {
  ContentConflict,
  type createDynamoContent,
  type Revision,
} from "./content";
import type { ContentRows } from "./contentRows";

type Asset = ContentRows["assets"];
type Tag = ContentRows["tags"];
type Link = ContentRows["asset-tags"];
type Candidate = ContentRows["replacements"];
type Retirement = ContentRows["retirements"];
const day = 86_400_000;
const notFound = () => new ApiError(404, "not_found", "Media asset not found");
const conflict = (message: string) => new ApiError(409, "conflict", message);
const orgOf = (context: Context) => getAdmin(context).membership.organizationId;
const replace = <T extends { id: string }>(rows: T[], row: T) =>
  rows.map((existing) => (existing.id === row.id ? row : existing));
const retirement = (
  objectKey: string,
  days: number,
  now = Date.now(),
): Retirement => ({
  id: randomUUID(),
  objectKey,
  expiresAt: new Date(now + days * day).toISOString(),
  createdAt: new Date(now).toISOString(),
});
const distinctRetirements = (rows: Retirement[], additions: Retirement[]) => {
  const byKey = new Map(rows.map((row) => [row.objectKey, row]));
  for (const row of additions)
    if (!byKey.has(row.objectKey)) byKey.set(row.objectKey, row);
  return [...byKey.values()];
};

const retryUploadWrite = async <Result>(write: () => Promise<Result>) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await write();
    } catch (error) {
      if (!(error instanceof ContentConflict) || attempt >= 4) throw error;
      await setTimeout(30 * (attempt + 1) + Math.random() * 25);
    }
  }
};

type Dependencies = {
  content: ReturnType<typeof createDynamoContent>;
  storage: MediaStorage;
  maxImageBytes: number;
  maxVideoBytes: number;
};

/** Registers DynamoDB media routes with one revision per visible metadata change. */
export const registerDynamoMediaRoutes = (
  app: Hono,
  { content, storage, maxImageBytes, maxVideoBytes }: Dependencies,
) => {
  const assetAt = async (org: string, id: string) => {
    const revision = await content.revision(org);
    const assets = await content.read<Asset>(org, revision, "assets");
    const asset = assets.find((row) => row.id === id);
    if (!asset) throw notFound();
    return { revision, asset, assets };
  };
  const tagState = async (org: string, revision: Revision) => {
    const [tags, links] = await Promise.all([
      content.read<Tag>(org, revision, "tags"),
      content.read<Link>(org, revision, "asset-tags"),
    ]);
    return { tags, links };
  };
  const tagsFor = (tags: Tag[], links: Link[], assetId: string) => {
    const ids = new Set(
      links
        .filter(({ mediaAssetId }) => mediaAssetId === assetId)
        .map(({ tagId }) => tagId),
    );
    return tags
      .filter(({ id }) => ids.has(id))
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  };
  const present = async (org: string, asset: Asset) => {
    const { tags, links } = await tagState(org, await content.revision(org));
    return serializeAsset(asset, storage, tagsFor(tags, links, asset.id));
  };
  const applyTags = async (
    org: string,
    revision: Revision,
    ids: string[],
    names: string[],
    append: boolean,
  ) => {
    const { tags, links } = await tagState(org, revision);
    const byName = new Map(tags.map((tag) => [tag.normalizedName, tag]));
    const additions = [
      ...new Map(names.map((name) => [name.toLocaleLowerCase(), name])),
    ].map(([normalizedName, name]) => {
      const existing = byName.get(normalizedName);
      if (existing) return existing;
      const tag = {
        id: randomUUID(),
        organizationId: org,
        name,
        normalizedName,
      };
      byName.set(normalizedName, tag);
      tags.push(tag);
      return tag;
    });
    const targetIds = new Set(ids);
    const next = links.filter(
      ({ mediaAssetId }) => !targetIds.has(mediaAssetId),
    );
    for (const id of ids) {
      const merged = new Set(
        append
          ? links
              .filter(({ mediaAssetId }) => mediaAssetId === id)
              .map(({ tagId }) => tagId)
          : [],
      );
      for (const tag of additions) merged.add(tag.id);
      if (merged.size > 20)
        throw new ApiError(
          400,
          "invalid_request",
          "An asset would exceed the 20-tag limit",
        );
      for (const tagId of merged)
        next.push({ id: `${id}#${tagId}`, mediaAssetId: id, tagId });
    }
    await content.publish(org, revision, { tags, "asset-tags": next });
    return tagsFor(tags, next, ids[0] ?? "");
  };
  const impactAt = async (
    org: string,
    revision: Revision,
    ids: Set<string>,
  ) => {
    const [assets, items, playlists] = await Promise.all([
      content.read<Asset>(org, revision, "assets"),
      content.read<ContentRows["playlist-items"]>(
        org,
        revision,
        "playlist-items",
      ),
      content.read<ContentRows["playlists"]>(org, revision, "playlists"),
    ]);
    const byId = new Map(playlists.map(({ id, name }) => [id, name]));
    const selected = assets.filter(({ id }) => ids.has(id));
    const uses = items.flatMap(({ id, mediaAssetId, playlistId }) => {
      const playlistName = byId.get(playlistId);
      return ids.has(mediaAssetId) && playlistName !== undefined
        ? [{ itemId: id, assetId: mediaAssetId, playlistId, playlistName }]
        : [];
    });
    return { assets, items, selected, uses };
  };

  app.get("/admin/media", async (context) => {
    const org = orgOf(context);
    const pagination = parsePagination((key) => context.req.query(key));
    const search =
      context.req.query("search")?.trim().toLocaleLowerCase() ?? "";
    const filter = [
      ...new Set((context.req.query("tags") ?? "").split(",").filter(Boolean)),
    ];
    if (
      filter.length > 20 ||
      filter.some((id) => !z.uuid().safeParse(id).success)
    )
      throw new ApiError(400, "invalid_request", "Invalid tag filter");
    const revision = await content.revision(org);
    const [assets, { tags, links }] = await Promise.all([
      content.read<Asset>(org, revision, "assets"),
      tagState(org, revision),
    ]);
    const matching = new Set(
      links
        .filter(({ tagId }) => filter.includes(tagId))
        .map(({ mediaAssetId }) => mediaAssetId),
    );
    const all = assets.filter(
      ({ id, name }) =>
        (!filter.length || matching.has(id)) &&
        (!search || name.toLocaleLowerCase().includes(search)),
    );
    all.sort(
      (a, b) =>
        a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
        a.id.localeCompare(b.id),
    );
    const start = pagination ? (pagination.page - 1) * pagination.pageSize : 0;
    const selected = pagination
      ? all.slice(start, start + pagination.pageSize)
      : all;
    return context.json({
      assets: selected.map((asset) =>
        serializeAsset(asset, storage, tagsFor(tags, links, asset.id)),
      ),
      ...(pagination ? { ...pagination, total: all.length } : {}),
    });
  });

  app.get("/admin/media/tags", async (context) => {
    const org = orgOf(context);
    const tags = await content.read<Tag>(
      org,
      await content.revision(org),
      "tags",
    );
    return context.json({
      tags: tags
        .map(({ id, name }) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    });
  });

  app.put("/admin/media/:id/tags", async (context) => {
    const org = orgOf(context);
    const { tags } = await parseJsonBody(context, tagsSchema);
    const { revision, asset } = await assetAt(org, context.req.param("id"));
    return context.json({
      tags: await applyTags(org, revision, [asset.id], tags, false),
    });
  });

  app.post("/admin/media/bulk/tags", async (context) => {
    const org = orgOf(context);
    const { assetIds, tags } = await parseJsonBody(context, bulkTagsSchema);
    const revision = await content.revision(org);
    const assets = await content.readIds<Asset>(
      org,
      revision,
      "assets",
      assetIds,
    );
    if (assets.size !== assetIds.length) throw notFound();
    await applyTags(org, revision, assetIds, tags, true);
    return context.json({ updated: assetIds.length });
  });

  app.get("/admin/media/:id/delete-impact", async (context) => {
    const org = orgOf(context);
    const id = context.req.param("id");
    const { selected, uses } = await impactAt(
      org,
      await content.revision(org),
      new Set([id]),
    );
    if (!selected.length) throw notFound();
    return context.json(buildMediaDeleteImpact(id, uses));
  });

  app.post("/admin/media/bulk/delete-impact", async (context) => {
    const org = orgOf(context);
    const { assetIds } = await parseJsonBody(context, bulkImpactSchema);
    const { selected, uses } = await impactAt(
      org,
      await content.revision(org),
      new Set(assetIds),
    );
    if (selected.length !== assetIds.length) throw notFound();
    return context.json(buildBulkMediaDeleteImpact(selected, uses));
  });

  const deleteAssets = async (
    org: string,
    ids: Set<string>,
    snapshotToken: string | undefined,
    single?: string,
  ) => {
    const revision = await content.revision(org);
    const [{ assets, items, selected, uses }, links, replacements, retired] =
      await Promise.all([
        impactAt(org, revision, ids),
        content.read<Link>(org, revision, "asset-tags"),
        content.read<Candidate>(org, revision, "replacements"),
        content.read<Retirement>(org, revision, "retirements"),
      ]);
    if (selected.length !== ids.size) {
      if (single) throw notFound();
      throw conflict("Selected media changed; review deletion impact again");
    }
    const impact = single
      ? buildMediaDeleteImpact(single, uses)
      : buildBulkMediaDeleteImpact(selected, uses);
    if (impact.totalItems && !snapshotToken)
      throw conflict("Review playlist uses before deleting this media");
    if (snapshotToken && impact.snapshotToken !== snapshotToken)
      throw conflict(
        "Playlist uses or selected media changed; review deletion impact again",
      );
    const objects = selected.flatMap(({ objectKey, thumbnailKey }) =>
      thumbnailKey ? [objectKey, thumbnailKey] : [objectKey],
    );
    const candidates = replacements.filter(({ mediaAssetId }) =>
      ids.has(mediaAssetId),
    );
    await content.publish(org, revision, {
      assets: assets.filter(({ id }) => !ids.has(id)),
      "playlist-items": items.filter(
        ({ mediaAssetId }) => !ids.has(mediaAssetId),
      ),
      "asset-tags": links.filter(({ mediaAssetId }) => !ids.has(mediaAssetId)),
      replacements: replacements.filter(
        ({ mediaAssetId }) => !ids.has(mediaAssetId),
      ),
      retirements: distinctRetirements(retired, [
        ...objects.map((key) => retirement(key, 7)),
        ...candidates.map(({ objectKey }) => retirement(objectKey, 1)),
      ]),
    });
  };
  app.post("/admin/media/bulk/delete", async (context) => {
    const { assetIds, snapshotToken } = await parseJsonBody(
      context,
      bulkDeleteSchema,
    );
    await deleteAssets(orgOf(context), new Set(assetIds), snapshotToken);
    return context.json({ deleted: assetIds.length });
  });
  app.delete("/admin/media/:id", async (context) => {
    const id = context.req.param("id");
    const { snapshotToken } = context.req
      .header("content-type")
      ?.includes("application/json")
      ? await parseJsonBody(context, deleteSchema)
      : {};
    await deleteAssets(orgOf(context), new Set([id]), snapshotToken, id);
    return context.json({ deleted: true });
  });

  app.post("/admin/media/uploads", async (context) => {
    const org = orgOf(context);
    const body = await parseJsonBody(context, uploadSchema);
    const id = randomUUID();
    const objectKey = `${org}/${id}`;
    const failureReason = uploadDeclarationFailure(
      body.mimeType,
      body.sizeBytes,
      maxImageBytes,
      maxVideoBytes,
    );
    const now = new Date().toISOString();
    const asset: Asset = {
      id,
      organizationId: org,
      ...body,
      objectKey,
      failureReason,
      kind:
        supportedMedia[body.mimeType as keyof typeof supportedMedia] ?? "image",
      status: failureReason ? "failed" : "pending",
      createdAt: now,
      updatedAt: now,
      thumbnailKey: null,
      width: null,
      height: null,
      durationMs: null,
    };
    await retryUploadWrite(async () => {
      const revision = await content.revision(org);
      const assets = await content.read<Asset>(org, revision, "assets");
      await content.publish(org, revision, { assets: [...assets, asset] });
    });
    try {
      const uploadUrl = failureReason
        ? null
        : await storage.createUploadUrl(objectKey, body.mimeType);
      return context.json(
        { asset: serializeAsset(asset, storage), uploadUrl },
        201,
      );
    } catch (error) {
      await retryUploadWrite(async () => {
        const current = await assetAt(org, id);
        await content.publish(org, current.revision, {
          assets: replace(current.assets, {
            ...current.asset,
            status: "failed",
            failureReason: "Storage upload could not be initialized",
            updatedAt: new Date().toISOString(),
          }),
        });
      });
      throw error;
    }
  });

  app.post("/admin/media/:id/complete", async (context) => {
    const org = orgOf(context);
    const { asset } = await assetAt(org, context.req.param("id"));
    if (asset.status !== "pending")
      throw conflict("Only pending uploads can be completed");
    const preview = await parseJsonBody(context, completeSchema);
    const failureReason = await uploadedMediaFailure(storage, asset, preview);
    const updated = await retryUploadWrite(async () => {
      const current = await assetAt(org, asset.id);
      if (
        current.asset.status !== "pending" ||
        current.asset.objectKey !== asset.objectKey
      )
        throw conflict("Only pending uploads can be completed");
      const row: Asset = {
        ...current.asset,
        failureReason,
        status: failureReason ? "failed" : "ready",
        width: preview.width ?? null,
        height: preview.height ?? null,
        durationMs: preview.durationMs ?? null,
        updatedAt: new Date().toISOString(),
      };
      await content.publish(org, current.revision, {
        assets: replace(current.assets, row),
      });
      return row;
    });
    return context.json({ asset: serializeAsset(updated, storage) });
  });

  app.patch("/admin/media/:id", async (context) => {
    const org = orgOf(context);
    const body = await parseJsonBody(context, renameSchema);
    const { asset, assets, revision } = await assetAt(
      org,
      context.req.param("id"),
    );
    const updated = { ...asset, ...body, updatedAt: new Date().toISOString() };
    await content.publish(org, revision, { assets: replace(assets, updated) });
    return context.json({ asset: await present(org, updated) });
  });

  app.post("/admin/media/:id/replacements", async (context) => {
    const org = orgOf(context);
    const body = await parseJsonBody(context, replacementSchema);
    const { asset, revision } = await assetAt(org, context.req.param("id"));
    if (asset.status !== "ready")
      throw conflict("Only ready media can be replaced");
    if (
      supportedMedia[body.mimeType as keyof typeof supportedMedia] !==
      asset.kind
    )
      throw new ApiError(
        400,
        "invalid_request",
        "Replacement must be the same media kind",
      );
    const failure = uploadDeclarationFailure(
      body.mimeType,
      body.sizeBytes,
      maxImageBytes,
      maxVideoBytes,
    );
    if (failure) throw new ApiError(400, "invalid_request", failure);
    const replacements = await content.read<Candidate>(
      org,
      revision,
      "replacements",
    );
    const candidate: Candidate = {
      ...body,
      id: randomUUID(),
      mediaAssetId: asset.id,
      originalObjectKey: asset.objectKey,
      objectKey: `${org}/${randomUUID()}`,
      status: "pending",
      failureReason: null,
      createdAt: new Date().toISOString(),
    };
    // Generate the URL before publishing the candidate. Failed initialization leaves no candidate.
    const uploadUrl = await storage.createUploadUrl(
      candidate.objectKey,
      candidate.mimeType,
    );
    await content.publish(org, revision, {
      replacements: [...replacements, candidate],
    });
    return context.json({ replacementId: candidate.id, uploadUrl }, 201);
  });

  const reserve = async (org: string, revision: Revision, key: string) => {
    const retired = await content.read<Retirement>(
      org,
      revision,
      "retirements",
    );
    return content.publish(org, revision, {
      retirements: [...retired, retirement(key, 1)],
    });
  };
  const publishObject = async (
    org: string,
    revision: Revision,
    orphanKey: string,
    retire: Retirement[],
    changes: { assets: Asset[]; replacements?: Candidate[] },
  ) => {
    const retired = await content.read<Retirement>(
      org,
      revision,
      "retirements",
    );
    const entry = retired.find(({ objectKey }) => objectKey === orphanKey);
    if (!entry || Date.parse(entry.expiresAt) <= Date.now())
      throw conflict("Upload is no longer current");
    await content.publish(org, revision, {
      ...changes,
      retirements: distinctRetirements(
        retired.filter(({ objectKey }) => objectKey !== orphanKey),
        retire,
      ),
    });
  };

  app.post(
    "/admin/media/:id/replacements/:replacementId/complete",
    async (context) => {
      const org = orgOf(context);
      const preview = await parseJsonBody(context, completeSchema);
      const { asset, assets, revision } = await assetAt(
        org,
        context.req.param("id"),
      );
      const replacements = await content.read<Candidate>(
        org,
        revision,
        "replacements",
      );
      const candidate = replacements.find(
        ({ id, mediaAssetId }) =>
          id === context.req.param("replacementId") &&
          mediaAssetId === asset.id,
      );
      if (!candidate)
        throw new ApiError(404, "not_found", "Replacement not found");
      if (
        candidate.status !== "pending" ||
        asset.status !== "ready" ||
        candidate.originalObjectKey !== asset.objectKey
      )
        throw conflict("Replacement is no longer current");
      if (Date.parse(candidate.createdAt) <= Date.now() - day)
        throw conflict("Replacement upload has expired");
      const meta = {
        kind: asset.kind,
        mimeType: candidate.mimeType,
        sizeBytes: candidate.sizeBytes,
      };
      const failure = await uploadedMediaFailure(
        storage,
        { ...meta, objectKey: candidate.objectKey },
        preview,
      );
      if (failure) {
        await content.publish(org, revision, {
          replacements: replace(replacements, {
            ...candidate,
            status: "failed",
            failureReason: failure,
          }),
        });
        throw new ApiError(400, "invalid_request", failure);
      }
      const publishedKey = `${org}/${randomUUID()}`;
      const reserved = await reserve(org, revision, publishedKey);
      await storage.copy(candidate.objectKey, publishedKey);
      const copiedFailure = await uploadedMediaFailure(
        storage,
        { ...meta, objectKey: publishedKey },
        preview,
      );
      if (copiedFailure) {
        await content.publish(org, reserved, {
          replacements: replace(replacements, {
            ...candidate,
            status: "failed",
            failureReason: copiedFailure,
          }),
        });
        throw new ApiError(400, "invalid_request", copiedFailure);
      }
      const updated: Asset = {
        ...asset,
        ...meta,
        objectKey: publishedKey,
        thumbnailKey: null,
        width: preview.width ?? null,
        height: preview.height ?? null,
        durationMs: preview.durationMs ?? null,
        updatedAt: new Date().toISOString(),
      };
      await publishObject(
        org,
        reserved,
        publishedKey,
        [
          retirement(asset.objectKey, 7),
          ...(asset.thumbnailKey ? [retirement(asset.thumbnailKey, 7)] : []),
          retirement(candidate.objectKey, 1),
        ],
        {
          assets: replace(assets, updated),
          replacements: replace(replacements, {
            ...candidate,
            status: "ready",
          }),
        },
      );
      return context.json({ asset: await present(org, updated) });
    },
  );

  app.put("/admin/media/:id/thumbnail", async (context) => {
    const org = orgOf(context);
    const { asset } = await assetAt(org, context.req.param("id"));
    if (asset.kind !== "video" || asset.status !== "ready")
      throw conflict("Only ready videos accept thumbnails");
    if (context.req.header("x-media-version") !== asset.objectKey)
      throw conflict("Video changed while preparing thumbnail");
    if (
      context.req.header("content-type")?.split(";")[0]?.trim() !== "image/jpeg"
    )
      throw new ApiError(
        400,
        "invalid_request",
        "Thumbnail must use image/jpeg",
      );
    const bytes = await readBoundedThumbnail(context.req.raw);
    const thumbnailKey = `${org}/${randomUUID()}`;
    const thumbnailBase = async () => {
      const current = await assetAt(org, asset.id);
      if (
        current.asset.objectKey !== asset.objectKey ||
        current.asset.thumbnailKey !== asset.thumbnailKey ||
        current.asset.status !== "ready"
      )
        throw conflict("Video changed while uploading thumbnail");
      return current;
    };
    await retryUploadWrite(async () => {
      const { revision } = await thumbnailBase();
      await reserve(org, revision, thumbnailKey);
    });
    await storage.writeSmall(thumbnailKey, "image/jpeg", bytes);
    const updated = await retryUploadWrite(async () => {
      const current = await thumbnailBase();
      const row = {
        ...current.asset,
        thumbnailKey,
        updatedAt: new Date().toISOString(),
      };
      await publishObject(
        org,
        current.revision,
        thumbnailKey,
        asset.thumbnailKey ? [retirement(asset.thumbnailKey, 7)] : [],
        { assets: replace(current.assets, row) },
      );
      return row;
    });
    return context.json({ asset: await present(org, updated) });
  });
};
