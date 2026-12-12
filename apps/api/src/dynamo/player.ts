import { createHash } from "node:crypto";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { buildManifest, type ManifestRow } from "../displays/manifest";
import type { Heartbeat } from "../displays/playerRoutes";
import type { MediaStorage } from "../media/storage";
import type { Dynamo } from "./client";
import type { createDynamoContent, Revision } from "./content";
import type { ContentRows } from "./contentRows";
import type { createDynamoIdentity } from "./identity";

export const playerTokenKey = (hash: string) => ({
  pk: `PLAYER#${hash}`,
  sk: "META",
});
export const displayHealthKey = (id: string) => ({
  pk: `DISPLAY#${id}`,
  sk: "HEALTH",
});
type Display = ContentRows["displays"];
type Target = { organizationId: string; displayId: string };
/** Resolves only the active display and its referenced content. */
export const createDynamoPlayer = (
  { document, tableName }: Dynamo,
  content: ReturnType<typeof createDynamoContent>,
  identity: Pick<ReturnType<typeof createDynamoIdentity>, "workspace">,
  storage: Pick<MediaStorage, "publicUrl">,
) => {
  const displayAt = async ({ organizationId, displayId }: Target) => {
    const revision = await content.revision(organizationId);
    const display = (
      await content.readIds<Display>(organizationId, revision, "displays", [
        displayId,
      ])
    ).get(displayId);
    return display && { display, revision };
  };
  const resolveToken = async (token: string) => {
    const hash = createHash("sha256").update(token).digest("hex");
    const { Item } = await document.send(
      new GetCommand({
        TableName: tableName,
        Key: playerTokenKey(hash),
        ConsistentRead: true,
      }),
    );
    if (!Item) return;
    const state = await displayAt(Item.value as Target);
    return state?.display.playerTokenHash === hash ? state : undefined;
  };
  const manifestAt = async (display: Display, revision: Revision, at: Date) => {
    const org = display.organizationId;
    const [organization, allAssignments] = await Promise.all([
      identity.workspace(),
      content.read<ContentRows["assignments"]>(
        org,
        revision,
        "assignments",
        display.id,
      ),
    ]);
    if (!organization || organization.id !== org) return;
    const assignments = allAssignments.filter(
      (assignment) => assignment.enabled,
    );
    assignments.sort(
      (a, b) =>
        a.position - b.position ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
    const playlistIds = [
      ...new Set(assignments.map(({ playlistId }) => playlistId)),
    ];
    const itemsByPlaylist = new Map<string, ContentRows["playlist-items"][]>();
    // Bound concurrency for displays using the full 100-playlist always queue.
    for (let offset = 0; offset < playlistIds.length; offset += 10) {
      await Promise.all(
        playlistIds.slice(offset, offset + 10).map(async (id) => {
          const items = await content.read<ContentRows["playlist-items"]>(
            org,
            revision,
            "playlist-items",
            id,
          );
          items.sort(
            (a, b) => a.position - b.position || a.id.localeCompare(b.id),
          );
          itemsByPlaylist.set(id, items);
        }),
      );
    }
    const [assets, schedules] = await Promise.all([
      content.readIds<ContentRows["assets"]>(
        org,
        revision,
        "assets",
        [...itemsByPlaylist.values()].flatMap((items) =>
          items.map(({ mediaAssetId }) => mediaAssetId),
        ),
      ),
      content.readIds<ContentRows["rules"]>(
        org,
        revision,
        "rules",
        assignments.flatMap(({ scheduleRuleId }) =>
          scheduleRuleId ? [scheduleRuleId] : [],
        ),
      ),
    ]);
    const rows = assignments.flatMap((assignment): ManifestRow[] => {
      const rule = assignment.scheduleRuleId
        ? schedules.get(assignment.scheduleRuleId)
        : undefined;
      const schedule = rule
        ? {
            ...rule,
            startAt: new Date(rule.startAt),
            endAt: new Date(rule.endAt),
            recurrenceUntil: rule.recurrenceUntil
              ? new Date(rule.recurrenceUntil)
              : null,
          }
        : null;
      const playlist = { id: assignment.playlistId };
      // Writes publish playlist, its items and assignments together.
      return (itemsByPlaylist.get(playlist.id) ?? []).flatMap((item) => {
        const asset = assets.get(item.mediaAssetId);
        return asset?.status === "ready"
          ? [{ assignment, playlist, item, asset, schedule }]
          : [];
      });
    });
    return buildManifest(rows, display, organization, storage, at);
  };
  return {
    async claimToken(hash: string, target: Target) {
      await document.send(
        new PutCommand({
          TableName: tableName,
          Item: { ...playerTokenKey(hash), value: target },
          ConditionExpression: "attribute_not_exists(pk) OR #value = :target",
          ExpressionAttributeNames: { "#value": "value" },
          ExpressionAttributeValues: { ":target": target },
        }),
      );
    },
    async manifest(token: string, at = new Date()) {
      const state = await resolveToken(token);
      return state && manifestAt(state.display, state.revision, at);
    },
    async preview(target: Target, at: Date) {
      const state = await displayAt(target);
      return state && manifestAt(state.display, state.revision, at);
    },
    async heartbeat(
      token: string,
      readHealth: () => Promise<Heartbeat>,
      at = new Date(),
    ) {
      const state = await resolveToken(token);
      if (!state) return false;
      const health = await readHealth();
      try {
        await document.send(
          new UpdateCommand({
            TableName: tableName,
            Key: displayHealthKey(state.display.id),
            UpdateExpression: "SET lastSeenAt = :at, lastHealth = :health",
            ConditionExpression:
              "attribute_not_exists(lastSeenAt) OR lastSeenAt <= :at",
            ExpressionAttributeValues: {
              ":at": at.toISOString(),
              ":health": JSON.stringify(health),
            },
          }),
        );
      } catch (error) {
        if (!(error instanceof ConditionalCheckFailedException)) throw error;
      }
      return true;
    },
    async health(displayId: string) {
      const { Item } = await document.send(
        new GetCommand({
          TableName: tableName,
          Key: displayHealthKey(displayId),
          ConsistentRead: true,
        }),
      );
      return (
        Item && {
          lastSeenAt: Item.lastSeenAt as string,
          lastHealth: Item.lastHealth as string,
        }
      );
    },
  };
};
