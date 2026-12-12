import { randomUUID } from "node:crypto";
import { ApiError } from "../http/errors";
import type { MediaStorage } from "../media/storage";
import type { createDynamoContent } from "./content";
import type { ContentRows } from "./contentRows";

const oneDay = 86_400_000;
type Candidate = ContentRows["replacements"];
type Retirement = ContentRows["retirements"] & { claimedUntil?: string };

/** Removes expired staging data and retired objects with a retryable claim. */
export const cleanupDynamoMedia = async (
  content: ReturnType<typeof createDynamoContent>,
  storage: Pick<MediaStorage, "remove">,
  org: string,
  now = new Date(),
) => {
  let revision = await content.revision(org);
  const [candidates, initialRetirements, assets] = await Promise.all([
    content.read<Candidate>(org, revision, "replacements"),
    content.read<Retirement>(org, revision, "retirements"),
    content.read<ContentRows["assets"]>(org, revision, "assets"),
  ]);
  let retired = initialRetirements;
  const dayAgo = now.getTime() - oneDay;
  const expired = candidates
    .filter(({ createdAt }) => Date.parse(createdAt) <= dayAgo)
    .slice(0, 100);
  if (expired.length) {
    const knownKeys = new Set(retired.map(({ objectKey }) => objectKey));
    for (const candidate of expired) {
      if (candidate.status === "ready" || knownKeys.has(candidate.objectKey))
        continue;
      knownKeys.add(candidate.objectKey);
      retired.push({
        id: randomUUID(),
        objectKey: candidate.objectKey,
        expiresAt: now.toISOString(),
        createdAt: now.toISOString(),
      });
    }
    const ids = new Set(expired.map(({ id }) => id));
    revision = await content.publish(org, revision, {
      replacements: candidates.filter(({ id }) => !ids.has(id)),
      retirements: retired,
    });
  }

  const activeKeys = new Set(
    assets.flatMap(({ objectKey, thumbnailKey }) =>
      thumbnailKey ? [objectKey, thumbnailKey] : [objectKey],
    ),
  );
  const nowIso = now.toISOString();
  const due = retired
    .filter(
      ({ expiresAt, objectKey, claimedUntil }) =>
        expiresAt <= nowIso &&
        (!claimedUntil || claimedUntil <= nowIso) &&
        !activeKeys.has(objectKey),
    )
    .slice(0, 100);
  if (!due.length) {
    await content.collect(org);
    return { removedCandidates: expired.length, removedObjects: 0 };
  }

  const dueIds = new Set(due.map(({ id }) => id));
  const claimedUntil = new Date(now.getTime() + 5 * 60_000).toISOString();
  await content.publish(org, revision, {
    retirements: retired.map((entry) =>
      dueIds.has(entry.id) ? { ...entry, claimedUntil } : entry,
    ),
  });
  const removed = new Set<string>();
  let failures = 0;
  for (const { id, objectKey } of due) {
    try {
      await storage.remove(objectKey);
      removed.add(id);
    } catch {
      failures++;
    }
  }
  // Use a fresh revision so unrelated admin edits during object deletion survive.
  if (removed.size || failures) {
    revision = await content.revision(org);
    retired = await content.read<Retirement>(org, revision, "retirements");
    const remaining = retired.flatMap((entry) => {
      if (!dueIds.has(entry.id) || entry.claimedUntil !== claimedUntil)
        return [entry];
      if (removed.has(entry.id)) return [];
      const { claimedUntil: _lease, ...retryable } = entry;
      return [retryable];
    });
    try {
      await content.publish(org, revision, { retirements: remaining });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409) throw error;
      // A later run can repeat deletion after the claim expires.
      failures++;
    }
  }
  await content.collect(org);
  if (failures)
    throw new Error(
      "One or more retired media objects need another cleanup attempt",
    );
  return { removedCandidates: expired.length, removedObjects: removed.size };
};
