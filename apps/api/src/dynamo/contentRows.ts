import type {
  assignments,
  displays,
  mediaAssets,
  mediaAssetTags,
  mediaReplacements,
  mediaTags,
  playlistItems,
  playlists,
  retiredMediaObjects,
  scheduleRules,
} from "../db/schema";

type Stored<Row> = {
  [Field in keyof Row]: Row[Field] extends infer Value
    ? Value extends Date
      ? string
      : Value
    : never;
};

export type ContentRows = {
  assets: Stored<typeof mediaAssets.$inferSelect>;
  "asset-tags": typeof mediaAssetTags.$inferSelect & { id: string };
  tags: typeof mediaTags.$inferSelect;
  replacements: Stored<typeof mediaReplacements.$inferSelect>;
  retirements: Stored<typeof retiredMediaObjects.$inferSelect>;
  playlists: Stored<typeof playlists.$inferSelect>;
  "playlist-items": typeof playlistItems.$inferSelect;
  displays: Omit<
    Stored<typeof displays.$inferSelect>,
    "lastSeenAt" | "lastHealth"
  >;
  assignments: Stored<typeof assignments.$inferSelect>;
  rules: Stored<typeof scheduleRules.$inferSelect>;
};
