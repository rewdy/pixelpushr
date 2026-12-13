import { randomUUID } from "node:crypto";
import { ApiError } from "../http/errors";
import type { parsePagination } from "../http/pagination";
import type { createDynamoContent } from "./content";
import type { ContentRows } from "./contentRows";

type Playlist = ContentRows["playlists"];
type Asset = ContentRows["assets"];
type Item = ContentRows["playlist-items"];
type Link = ContentRows["asset-tags"];
type Tag = ContentRows["tags"];
type Assignment = ContentRows["assignments"];

type Settings = { name: string; description?: string | null };
type DraftItem = {
  mediaAssetId: string;
  imageDurationMs?: number;
  audioEnabled?: boolean;
  videoMode?: "once" | "repeat";
  repeatDurationMs?: number;
};

const missingPlaylist = () =>
  new ApiError(404, "not_found", "Playlist not found");

/** Implements playlists against one workspace content revision per operation. */
export const createDynamoPlaylists = (
  content: ReturnType<typeof createDynamoContent>,
) => ({
  async list(org: string, pagination: ReturnType<typeof parsePagination>) {
    const revision = await content.revision(org);
    const playlists = await content.read<Playlist>(org, revision, "playlists");
    playlists.sort(
      (a, b) =>
        a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
        a.id.localeCompare(b.id),
    );
    if (!pagination) return { playlists };
    const offset = (pagination.page - 1) * pagination.pageSize;
    return {
      playlists: playlists.slice(offset, offset + pagination.pageSize),
      ...pagination,
      total: playlists.length,
    };
  },
  async create(org: string, settings: Settings) {
    const revision = await content.revision(org);
    const playlists = await content.read<Playlist>(org, revision, "playlists");
    const now = new Date().toISOString();
    const playlist: Playlist = {
      id: randomUUID(),
      organizationId: org,
      name: settings.name,
      description: settings.description ?? null,
      createdAt: now,
      updatedAt: now,
    };
    await content.publish(org, revision, {
      playlists: [...playlists, playlist],
    });
    return playlist;
  },
  async detail(org: string, id: string) {
    const revision = await content.revision(org);
    const [playlists, items, assets, links, tags] = await Promise.all([
      content.read<Playlist>(org, revision, "playlists"),
      content.read<Item>(org, revision, "playlist-items"),
      content.read<Asset>(org, revision, "assets"),
      content.read<Link>(org, revision, "asset-tags"),
      content.read<Tag>(org, revision, "tags"),
    ]);
    const playlist = playlists.find((entry) => entry.id === id);
    if (!playlist) throw missingPlaylist();
    const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
    const tagsById = new Map(tags.map((tag) => [tag.id, tag]));
    return {
      playlist,
      rows: items
        .filter((item) => item.playlistId === id)
        .sort((a, b) => a.position - b.position)
        .flatMap((item) => {
          const asset = assetsById.get(item.mediaAssetId);
          return asset ? [{ item, asset }] : [];
        }),
      tagRows: links.flatMap(({ mediaAssetId, tagId }) => {
        const tag = tagsById.get(tagId);
        return tag ? [{ mediaAssetId, id: tag.id, name: tag.name }] : [];
      }),
    };
  },
  async update(org: string, id: string, settings: Settings) {
    const revision = await content.revision(org);
    const playlists = await content.read<Playlist>(org, revision, "playlists");
    const before = playlists.find((playlist) => playlist.id === id);
    if (!before) throw missingPlaylist();
    const updated: Playlist = {
      ...before,
      name: settings.name,
      description:
        settings.description === undefined
          ? before.description
          : settings.description,
      updatedAt: new Date().toISOString(),
    };
    await content.publish(org, revision, {
      playlists: playlists.map((playlist) =>
        playlist.id === id ? updated : playlist,
      ),
    });
    return updated;
  },
  async saveItems(
    org: string,
    id: string,
    draft: DraftItem[],
    validate: (kind: Asset["kind"], item: DraftItem) => void,
  ) {
    const revision = await content.revision(org);
    const [playlists, items, assets] = await Promise.all([
      content.read<Playlist>(org, revision, "playlists"),
      content.read<Item>(org, revision, "playlist-items"),
      content.read<Asset>(org, revision, "assets"),
    ]);
    if (!playlists.some((playlist) => playlist.id === id))
      throw missingPlaylist();
    const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
    const next = draft.map((item, position): Item => {
      const asset = assetsById.get(item.mediaAssetId);
      if (asset?.status !== "ready")
        throw new ApiError(
          400,
          "invalid_request",
          `Item ${position + 1} must reference a ready media asset`,
        );
      validate(asset.kind, item);
      return {
        id: randomUUID(),
        playlistId: id,
        mediaAssetId: item.mediaAssetId,
        position,
        imageDurationMs: item.imageDurationMs ?? null,
        videoMode: item.videoMode ?? null,
        audioEnabled: item.audioEnabled ?? true,
        repeatDurationMs: item.repeatDurationMs ?? null,
      };
    });
    const updatedAt = new Date().toISOString();
    await content.publish(org, revision, {
      playlists: playlists.map((playlist) =>
        playlist.id === id ? { ...playlist, updatedAt } : playlist,
      ),
      "playlist-items": [
        ...items.filter((item) => item.playlistId !== id),
        ...next,
      ],
    });
  },
  async remove(org: string, id: string) {
    const revision = await content.revision(org);
    const [playlists, items, assignments] = await Promise.all([
      content.read<Playlist>(org, revision, "playlists"),
      content.read<Item>(org, revision, "playlist-items"),
      content.read<Assignment>(org, revision, "assignments"),
    ]);
    if (!playlists.some((playlist) => playlist.id === id))
      throw missingPlaylist();
    if (assignments.some((assignment) => assignment.playlistId === id))
      throw new ApiError(
        409,
        "conflict",
        "Remove display assignments before deleting this playlist",
      );
    await content.publish(org, revision, {
      playlists: playlists.filter((playlist) => playlist.id !== id),
      "playlist-items": items.filter((item) => item.playlistId !== id),
    });
  },
});
