import { createHash } from "node:crypto";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import type { Dynamo } from "../dynamo/client";
import { type Collection, createDynamoContent } from "../dynamo/content";
import {
  emailKey,
  invitationKey,
  memberKey,
  normalizeEmail,
  pendingKey,
  subjectKey,
  tokenKey,
  userKey,
  workspaceKey,
} from "../dynamo/identityKeys";
import { displayHealthKey, playerTokenKey } from "../dynamo/player";
import { sessionKey } from "../dynamo/sessions";
import type { PostgresSnapshot } from "./postgresSnapshot";

type Key = { pk: string; sk: string };
type Row = { id: string };

const canonical = (value: unknown): string => {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
};
const checksum = (value: unknown) =>
  createHash("sha256").update(canonical(value)).digest("hex");
const stored = <T extends object>(row: T) => {
  // DynamoDB uses ISO strings for SQL timestamps, preserving the existing API serialization.
  return JSON.parse(JSON.stringify(row)) as {
    [K in keyof T]: T[K] extends infer V
      ? V extends Date
        ? string
        : V
      : never;
  };
};
const byId = (rows: readonly Row[]) =>
  [...rows].sort((a, b) => a.id.localeCompare(b.id));

/** Imports one frozen snapshot into an empty target and verifies stored rows and claims. */
export const importSnapshot = async (
  snapshot: PostgresSnapshot,
  table: Dynamo,
) => {
  const org = snapshot.workspaces[0];
  if (!org || snapshot.workspaces.length !== 1)
    throw new Error(
      "Import requires one existing workspace; use fresh setup for an empty source",
    );
  const orgRows = [
    snapshot.members,
    snapshot.invites,
    snapshot.screens,
    snapshot.schedules,
    snapshot.assets,
    snapshot.tags,
    snapshot.savedPlaylists,
  ].flat();
  if (orgRows.some(({ organizationId }) => organizationId !== org.id))
    throw new Error("Source contains records outside the workspace");
  const userIds = new Set(snapshot.accounts.map(({ id }) => id));
  const assets = new Set(snapshot.assets.map(({ id }) => id));
  const playlists = new Set(snapshot.savedPlaylists.map(({ id }) => id));
  const displays = new Set(snapshot.screens.map(({ id }) => id));
  const rules = new Set(snapshot.schedules.map(({ id }) => id));
  const tags = new Set(snapshot.tags.map(({ id }) => id));
  if (
    snapshot.members.some(({ userId }) => !userIds.has(userId)) ||
    snapshot.sessions.some(({ userId }) => !userIds.has(userId)) ||
    snapshot.items.some(
      ({ mediaAssetId, playlistId }) =>
        !assets.has(mediaAssetId) || !playlists.has(playlistId),
    ) ||
    snapshot.tagLinks.some(
      ({ mediaAssetId, tagId }) =>
        !assets.has(mediaAssetId) || !tags.has(tagId),
    ) ||
    snapshot.replacements.some(
      ({ mediaAssetId }) => !assets.has(mediaAssetId),
    ) ||
    snapshot.bindings.some(
      ({ displayId, playlistId, scheduleRuleId }) =>
        !displays.has(displayId) ||
        !playlists.has(playlistId) ||
        Boolean(scheduleRuleId && !rules.has(scheduleRuleId)),
    )
  )
    throw new Error("Source snapshot has a missing record reference");

  const identityRows = new Map<string, Key & Record<string, unknown>>();
  const addRow = (item: Key & Record<string, unknown>) => {
    const id = canonical([item.pk, item.sk]);
    if (identityRows.has(id))
      throw new Error("Source has conflicting identity claims");
    identityRows.set(id, item);
  };
  const add = (key: Key, value: unknown) => addRow({ ...key, value });
  add(workspaceKey, stored(org));
  for (const user of snapshot.accounts) {
    add(userKey(user.id), stored(user));
    add(subjectKey(user.subject), user.id);
    add(emailKey(user.email), user.id);
  }
  for (const row of snapshot.members)
    add(memberKey(org.id, row.userId), stored(row));
  const byEmail = new Map<string, PostgresSnapshot["invites"][number]>();
  for (const invite of snapshot.invites) {
    const target = invitationKey(org.id, invite.id);
    add(target, stored(invite));
    add(tokenKey(invite.tokenHash), target);
    const email = normalizeEmail(invite.email);
    const previous = byEmail.get(email);
    if (
      invite.status === "pending" &&
      (!previous ||
        invite.expiresAt > previous.expiresAt ||
        (invite.expiresAt.getTime() === previous.expiresAt.getTime() &&
          invite.id < previous.id))
    )
      byEmail.set(email, invite);
  }
  for (const [email, row] of byEmail)
    add(pendingKey(org.id, email), {
      id: row.id,
      expiresAt: row.expiresAt.toISOString(),
    });
  for (const row of snapshot.sessions) {
    const expiresAt = row.expiresAt.getTime();
    addRow({
      ...sessionKey(row.digest),
      digest: row.digest,
      userId: row.userId,
      expiresAt,
      ...(row.providerCredentials && {
        providerCredentials: row.providerCredentials,
      }),
      ttl: Math.ceil(expiresAt / 1000),
    });
  }
  const screenRows = snapshot.screens.map(
    ({ lastSeenAt, lastHealth, ...screen }) => {
      add(playerTokenKey(screen.playerTokenHash), {
        organizationId: org.id,
        displayId: screen.id,
      });
      if (lastSeenAt || lastHealth)
        addRow({
          ...displayHealthKey(screen.id),
          lastSeenAt: lastSeenAt?.toISOString() ?? null,
          lastHealth,
        });
      return stored(screen);
    },
  );
  const changes = {
    displays: screenRows,
    assignments: snapshot.bindings.map(stored),
    rules: snapshot.schedules.map(stored),
    assets: snapshot.assets.map(stored),
    tags: snapshot.tags.map(stored),
    "asset-tags": snapshot.tagLinks.map((row) => ({
      ...row,
      id: `${row.mediaAssetId}#${row.tagId}`,
    })),
    replacements: snapshot.replacements.map(stored),
    retirements: snapshot.retirements.map(stored),
    playlists: snapshot.savedPlaylists.map(stored),
    "playlist-items": snapshot.items.map(stored),
  } satisfies Partial<Record<Collection, readonly Row[]>>;
  const collections = Object.entries(changes) as [Collection, Row[]][];
  const digests = Object.fromEntries(
    collections.map(([name, rows]) => [name, checksum(byId(rows))]),
  );
  const identityDigest = checksum(
    [...identityRows.entries()].sort(([a], [b]) => a.localeCompare(b)),
  );
  const fingerprint = checksum({
    version: snapshot.version,
    digests,
    identityDigest,
  });

  const readKey = async (key: Key) =>
    (
      await table.document.send(
        new GetCommand({
          TableName: table.tableName,
          Key: { pk: key.pk, sk: key.sk },
          ConsistentRead: true,
        }),
      )
    ).Item;
  const put = async (item: Key & Record<string, unknown>) => {
    try {
      await table.document.send(
        new PutCommand({
          TableName: table.tableName,
          Item: item,
          ConditionExpression: "attribute_not_exists(pk)",
        }),
      );
    } catch (error) {
      if (!(error instanceof ConditionalCheckFailedException)) throw error;
      if (canonical(await readKey(item)) !== canonical(item))
        throw new Error(
          "Target contains different data; use the original frozen snapshot or a fresh target",
        );
    }
  };

  const marker = { pk: "MIGRATION", sk: "SOURCE", fingerprint };
  if (!(await readKey(marker)) && (await readKey(workspaceKey)))
    throw new Error(
      "Target workspace already exists and lacks this import marker",
    );
  await put(marker);
  for (const item of identityRows.values()) await put(item);
  const content = createDynamoContent(table);
  let revision = await content.revision(org.id);
  if (!revision.id) revision = await content.publish(org.id, revision, changes);
  for (const [name] of collections) {
    const rows = await content.read<Row>(org.id, revision, name);
    if (checksum(byId(rows)) !== digests[name])
      throw new Error(`Imported ${name} does not match its source checksum`);
  }
  for (const item of identityRows.values())
    if (canonical(await readKey(item)) !== canonical(item))
      throw new Error(
        "Imported identity, token, or session does not match its source checksum",
      );

  return {
    fingerprint,
    sourceVersion: snapshot.version,
    identities: identityRows.size,
    collections: Object.fromEntries(
      collections.map(([name, rows]) => [name, rows.length]),
    ),
  };
};
