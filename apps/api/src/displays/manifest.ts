import { createHash } from "node:crypto";
import type {
  ManifestItem,
  OverrideWindow,
  PlayerManifest,
} from "@pixelpushr/contracts/manifest";
import type { MediaStorage } from "../media/storage";
import { coalesceWindows, occurrenceWindows } from "./recurrence";
import { activeOverride, overrideTransitions } from "./schedules";

type ManifestSchedule = Parameters<typeof occurrenceWindows>[0];
export type ManifestRow = {
  assignment: {
    id: string;
    mode: "always" | "scheduled" | "override";
    priority: number;
  };
  playlist: { id: string };
  item: Pick<
    ManifestItem,
    "id" | "imageDurationMs" | "videoMode" | "repeatDurationMs" | "audioEnabled"
  >;
  asset: {
    id: string;
    kind: "image" | "video";
    objectKey: string;
    thumbnailKey: string | null;
  };
  schedule: ManifestSchedule | null;
};

/** Builds the public manifest from ordered display rows at a single server instant. */
export const buildManifest = (
  rows: ManifestRow[],
  display: { id: string; name: string },
  organization: { timezone: string },
  storage: Pick<MediaStorage, "publicUrl">,
  at: Date,
): PlayerManifest => {
  const toItem = ({
    assignment,
    playlist,
    item,
    asset,
  }: ManifestRow): ManifestItem => ({
    id: `${assignment.id}:${item.id}`,
    playlistId: playlist.id,
    assetId: asset.id,
    kind: asset.kind,
    url: storage.publicUrl(asset.objectKey),
    imageDurationMs: item.imageDurationMs,
    videoMode: item.videoMode,
    repeatDurationMs: item.repeatDurationMs,
    ...(asset.kind === "video" && {
      audioEnabled: item.audioEnabled,
      ...(asset.thumbnailKey && {
        thumbnailUrl: storage.publicUrl(asset.thumbnailKey),
      }),
    }),
  });
  const lookaheadEnd = new Date(at.getTime() + 14 * 86_400_000);
  const appendSchedules = new Map(
    rows.flatMap(({ assignment, schedule }) =>
      assignment.mode === "scheduled" && schedule
        ? [[assignment.id, schedule] as const]
        : [],
    ),
  );
  const appendWindows = [...appendSchedules].flatMap(
    ([assignmentId, schedule]) =>
      coalesceWindows(
        occurrenceWindows(schedule, organization.timezone, at, lookaheadEnd),
      ).map(({ start, end }) => ({
        assignmentId,
        startAt: start.toISOString(),
        endAt: end.toISOString(),
      })),
  );
  const activeAppendIds = new Set(
    appendWindows
      .filter(({ startAt }) => Date.parse(startAt) <= at.getTime())
      .map(({ assignmentId }) => assignmentId),
  );
  const normalQueue: ManifestItem[] = rows
    .filter(
      ({ assignment }) =>
        assignment.mode === "always" || activeAppendIds.has(assignment.id),
    )
    .sort(
      (left, right) =>
        Number(left.assignment.mode !== "always") -
        Number(right.assignment.mode !== "always"),
    )
    .map(toItem);
  const overrides = new Map<
    string,
    {
      priority: number;
      schedule: ManifestSchedule;
      queue: ManifestItem[];
    }
  >();
  for (const row of rows) {
    if (row.assignment.mode !== "override" || !row.schedule) continue;
    const existing = overrides.get(row.assignment.id);
    if (existing) existing.queue.push(toItem(row));
    else
      overrides.set(row.assignment.id, {
        priority: row.assignment.priority,
        schedule: row.schedule,
        queue: [toItem(row)],
      });
  }
  const overrideWindows: OverrideWindow[] = [...overrides].flatMap(
    ([assignmentId, { priority, schedule, queue }]) =>
      coalesceWindows(
        occurrenceWindows(schedule, organization.timezone, at, lookaheadEnd),
      ).map(({ start, end }) => ({
        assignmentId,
        priority,
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        queue,
      })),
  );
  overrideWindows.sort(
    (left, right) =>
      left.startAt.localeCompare(right.startAt) ||
      right.priority - left.priority ||
      left.assignmentId.localeCompare(right.assignmentId),
  );
  const override = activeOverride(overrideWindows, at);
  const transitions = overrideTransitions(overrideWindows, at);
  const version = createHash("sha256")
    .update(JSON.stringify({ normalQueue, overrideWindows }))
    .digest("hex");
  return {
    display: { id: display.id, name: display.name },
    version,
    serverTime: at.toISOString(),
    normalQueue,
    activeQueue: override?.queue ?? normalQueue,
    override,
    overrideWindows,
    transitions,
    appendWindows,
    timezone: organization.timezone,
  };
};
