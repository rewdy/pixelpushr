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
) => {
  const player = createDynamoPlayer(
    target,
    createDynamoContent(target),
    createDynamoIdentity(target),
    storage,
  );
  for (const display of displays) {
    const [before, after] = await Promise.all([
      resolveAlwaysManifest(source, storage, display, at),
      player.manifest(display.playerToken, at),
    ]);
    if (!isDeepStrictEqual(before, after))
      throw new Error("An imported player manifest differs from its source");
  }
  return displays.length;
};
