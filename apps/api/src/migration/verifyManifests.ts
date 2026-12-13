import { isDeepStrictEqual } from "node:util";
import type { Database } from "../db/client";
import { resolveAlwaysManifest } from "../displays/routes";
import type { Dynamo } from "../dynamo/client";
import { createDynamoContent } from "../dynamo/content";
import { createDynamoIdentity } from "../dynamo/identity";
import { createDynamoPlayer } from "../dynamo/player";
import type { MediaStorage } from "../media/storage";
import type { PostgresSnapshot } from "./postgresSnapshot";

/** Compares each existing public player manifest at a common instant. */
export const verifyImportedManifests = async (
  source: Database["db"],
  target: Dynamo,
  displays: PostgresSnapshot["screens"],
  storage: Pick<MediaStorage, "publicUrl">,
  at: Date,
  publicBaseUrl?: string,
) => {
  const player = createDynamoPlayer(
    target,
    createDynamoContent(target),
    createDynamoIdentity(target),
    storage,
  );
  for (const display of displays) {
    let timestamp = at;
    let after: unknown;
    if (publicBaseUrl) {
      const path = `/api/player/${encodeURIComponent(display.playerToken)}/manifest`;
      try {
        const response = await fetch(new URL(path, publicBaseUrl), {
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error();
        const manifest = (await response.json()) as { serverTime?: string };
        if (
          !manifest.serverTime ||
          !Number.isFinite(Date.parse(manifest.serverTime))
        )
          throw new Error();
        timestamp = new Date(manifest.serverTime);
        after = manifest;
      } catch {
        throw new Error("The public player manifest could not be verified");
      }
    } else {
      after = await player.manifest(display.playerToken, timestamp);
    }
    const before = await resolveAlwaysManifest(
      source,
      storage,
      display,
      timestamp,
    );
    if (!isDeepStrictEqual(before, after))
      throw new Error("An imported player manifest differs from its source");
  }
  return displays.length;
};
