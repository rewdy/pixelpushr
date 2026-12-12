import { z } from "zod";
import { ApiError } from "../http/errors";
import { type MediaStorage, maxSmallObjectBytes } from "./storage";
import { matchesSignature } from "./validation";
export const uploadSchema = z.object({
  name: z.string().trim().min(1).max(200),
  mimeType: z.string().min(1).max(100),
  sizeBytes: z.number().int().positive(),
});
export const completeSchema = z.object({
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationMs: z.number().int().positive().optional(),
});
export const renameSchema = z.object({
  name: z.string().trim().min(1).max(200),
});
export const replacementSchema = uploadSchema.omit({ name: true });
export const deleteSchema = z.object({
  snapshotToken: z.string().length(64).optional(),
});
export const tagsSchema = z.object({
  tags: z.array(z.string().trim().min(1).max(60)).max(20),
});
const bulkIdsSchema = z
  .array(z.uuid())
  .min(1)
  .max(100)
  .refine(
    (ids) => new Set(ids).size === ids.length,
    "Duplicate media IDs are not allowed",
  );
export const bulkTagsSchema = z.object({
  assetIds: bulkIdsSchema,
  tags: z.array(z.string().trim().min(1).max(60)).min(1).max(20),
});
export const bulkImpactSchema = z.object({ assetIds: bulkIdsSchema });
export const bulkDeleteSchema = bulkImpactSchema.extend({
  snapshotToken: z.string().length(64),
});
export const readBoundedThumbnail = async (
  request: Request,
): Promise<Uint8Array> => {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxSmallObjectBytes)
    throw new ApiError(
      413,
      "invalid_request",
      "Thumbnail exceeds the 1 MB limit",
    );
  if (!request.body)
    throw new ApiError(400, "invalid_request", "JPEG thumbnail is required");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxSmallObjectBytes) {
        void reader.cancel();
        throw new ApiError(
          413,
          "invalid_request",
          "Thumbnail exceeds the 1 MB limit",
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!length)
    throw new ApiError(400, "invalid_request", "JPEG thumbnail is required");
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (!matchesSignature("image/jpeg", bytes))
    throw new ApiError(
      400,
      "invalid_request",
      "Thumbnail must be a JPEG image",
    );
  return bytes;
};

export const serializeAsset = <
  Asset extends {
    objectKey: string;
    thumbnailKey: string | null;
    status: string;
    kind: string;
  },
>(
  asset: Asset,
  storage: MediaStorage,
  tags: Array<{ id: string; name: string }> = [],
) => ({
  ...asset,
  contentVersion: asset.objectKey,
  tags,
  url: asset.status === "ready" ? storage.publicUrl(asset.objectKey) : null,
  previewUrl:
    asset.status === "ready"
      ? asset.kind === "image"
        ? storage.publicUrl(asset.objectKey)
        : asset.thumbnailKey
          ? storage.publicUrl(asset.thumbnailKey)
          : null
      : null,
});
