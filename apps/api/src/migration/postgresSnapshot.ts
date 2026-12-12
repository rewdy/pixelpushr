import { sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  adminSessions,
  assignments,
  displays,
  invitations,
  mediaAssets,
  mediaAssetTags,
  mediaReplacements,
  mediaTags,
  memberships,
  organizations,
  playlistItems,
  playlists,
  retiredMediaObjects,
  scheduleRules,
  users,
} from "../db/schema";

/** Reads a consistent source snapshot after the operator has frozen and drained writes. */
export const readPostgresSnapshot = (db: Database["db"]) =>
  db.transaction(async (tx) => {
    await tx.execute(
      sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`,
    );
    const [
      workspaces,
      accounts,
      members,
      invites,
      sessions,
      screens,
      schedules,
      bindings,
      assets,
      tags,
      tagLinks,
      replacements,
      retirements,
      savedPlaylists,
      items,
    ] = await Promise.all([
      tx.select().from(organizations),
      tx.select().from(users),
      tx.select().from(memberships),
      tx.select().from(invitations),
      tx.select().from(adminSessions),
      tx.select().from(displays),
      tx.select().from(scheduleRules),
      tx.select().from(assignments),
      tx.select().from(mediaAssets),
      tx.select().from(mediaTags),
      tx.select().from(mediaAssetTags),
      tx.select().from(mediaReplacements),
      tx.select().from(retiredMediaObjects),
      tx.select().from(playlists),
      tx.select().from(playlistItems),
    ]);
    return {
      version: 1,
      workspaces,
      accounts,
      members,
      invites,
      sessions,
      screens,
      schedules,
      bindings,
      assets,
      tags,
      tagLinks,
      replacements,
      retirements,
      savedPlaylists,
      items,
    };
  });

export type PostgresSnapshot = Awaited<ReturnType<typeof readPostgresSnapshot>>;
