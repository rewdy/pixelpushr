import { createHash } from "node:crypto";
import { z } from "zod";
import type { assignments, scheduleRules } from "../db/schema";
import { ApiError } from "../http/errors";
import { coalesceWindows, occurrenceWindows } from "./recurrence";
import {
  localDateTimeSchema,
  recurrenceFields,
  validateRecurrence,
} from "./recurrenceValidation";
import { localTimeToInstant } from "./schedules";

export const displaySchema = z.object({
  name: z.string().trim().min(1).max(160),
});
export const alwaysSchema = z
  .object({ playlistIds: z.array(z.uuid()).max(100) })
  .refine(
    (value) => new Set(value.playlistIds).size === value.playlistIds.length,
    "Each playlist can be assigned only once in the always queue",
  );
export const scheduledSchema = z.strictObject({
  playlistId: z.uuid(),
  startLocal: localDateTimeSchema,
  endLocal: localDateTimeSchema,
  ...recurrenceFields,
  position: z.number().int().min(0).max(1000).default(0),
});
export const overrideSchema = z
  .strictObject({
    playlistId: z.uuid(),
    startLocal: localDateTimeSchema.optional(),
    endLocal: localDateTimeSchema,
    ...recurrenceFields,
    activateNow: z.boolean().default(false),
    priority: z.number().int().min(0).max(1000).default(0),
  })
  .refine(
    (value) =>
      (!value.activateNow || value.recurrence === "none") &&
      (value.activateNow || !!value.startLocal),
    "Repeating overrides require a start time and cannot Activate now",
  );
export const schedulePreviewSchema = z.strictObject({
  assignmentId: z.uuid().optional(),
  mode: z.enum(["scheduled", "override"]),
  startLocal: localDateTimeSchema,
  endLocal: localDateTimeSchema,
  ...recurrenceFields,
});
export const editAssignmentSchema = z.strictObject({
  expectedVersion: z.string().min(1),
  startLocal: localDateTimeSchema.optional(),
  endLocal: localDateTimeSchema.optional(),
  recurrence: z.enum(["none", "daily", "weekly", "monthly"]).optional(),
  repeatInterval: recurrenceFields.repeatInterval.nullable(),
  weekdays: recurrenceFields.weekdays.nullable(),
  monthDay: recurrenceFields.monthDay.nullable(),
  monthOrdinal: recurrenceFields.monthOrdinal.nullable(),
  monthWeekday: recurrenceFields.monthWeekday.nullable(),
  lastOccurrenceDate: recurrenceFields.lastOccurrenceDate.nullable(),
  priority: z.number().int().min(0).max(1000).optional(),
});
export const assignmentVersion = (
  assignment: Assignment,
  schedule: typeof scheduleRules.$inferSelect,
) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        id: assignment.id,
        displayId: assignment.displayId,
        playlistId: assignment.playlistId,
        mode: assignment.mode,
        position: assignment.position,
        priority: assignment.priority,
        enabled: assignment.enabled,
        scheduleRuleId: assignment.scheduleRuleId,
        recurrence: schedule.recurrence,
        startAt: schedule.startAt.toISOString(),
        endAt: schedule.endAt.toISOString(),
        timezone: schedule.timezone,
        repeatInterval: schedule.repeatInterval,
        weekdays: schedule.weekdays,
        monthDay: schedule.monthDay,
        monthOrdinal: schedule.monthOrdinal,
        monthWeekday: schedule.monthWeekday,
        lastOccurrenceDate: schedule.lastOccurrenceDate,
        recurrenceUntil: schedule.recurrenceUntil?.toISOString() ?? null,
      }),
    )
    .digest("hex");

type Assignment = Omit<typeof assignments.$inferSelect, "createdAt"> & {
  createdAt: Date | string;
};
type Schedule = typeof scheduleRules.$inferSelect;

/** Returns validated schedule changes while preserving omitted fields. */
export const editSchedule = (
  assignment: Assignment,
  schedule: Schedule,
  body: z.infer<typeof editAssignmentSchema>,
) => {
  if (assignmentVersion(assignment, schedule) !== body.expectedVersion)
    throw new ApiError(
      409,
      "conflict",
      "Assignment changed; reload its settings before saving",
    );
  if (assignment.mode !== "override" && body.priority !== undefined)
    throw new ApiError(
      400,
      "invalid_request",
      "Priority applies only to Overrides",
    );
  if (Object.keys(body).length === 1) return undefined;
  const recurrence = body.recurrence ?? schedule.recurrence;
  const frequencyChanged = recurrence !== schedule.recurrence;
  const retained = <T>(newValue: T | null | undefined, oldValue: T | null) =>
    newValue === undefined
      ? frequencyChanged
        ? undefined
        : (oldValue ?? undefined)
      : (newValue ?? undefined);
  let startAt: Date;
  let endAt: Date;
  try {
    startAt = body.startLocal
      ? localTimeToInstant(body.startLocal, schedule.timezone)
      : schedule.startAt;
    endAt = body.endLocal
      ? localTimeToInstant(body.endLocal, schedule.timezone)
      : schedule.endAt;
  } catch {
    throw new ApiError(400, "invalid_request", "Invalid local schedule time");
  }
  const next = validateRecurrence(
    {
      recurrence,
      repeatInterval: retained(body.repeatInterval, schedule.repeatInterval),
      weekdays: retained(body.weekdays, schedule.weekdays),
      monthDay: retained(body.monthDay, schedule.monthDay),
      monthOrdinal: retained(body.monthOrdinal, schedule.monthOrdinal),
      monthWeekday: retained(body.monthWeekday, schedule.monthWeekday),
      lastOccurrenceDate: retained(
        body.lastOccurrenceDate,
        schedule.lastOccurrenceDate,
      ),
    },
    startAt,
    endAt,
    schedule.timezone,
  );

  return { ...next, startAt, endAt };
};

/** Serializes an assignment with its presentation and edit metadata. */
export const serializeAssignment = (
  assignment: Assignment,
  schedule: Schedule | null,
  playlistName: string,
) => ({
  ...assignment,
  playlistName,
  schedule,
  version: schedule ? assignmentVersion(assignment, schedule) : null,
});

/** Resolves recurrence previews and overlaps for either persistence adapter. */
export const previewSchedule = (
  saved: { assignment: Assignment; schedule: Schedule; name: string }[],
  organization: { timezone: string },
  body: z.infer<typeof schedulePreviewSchema>,
) => {
  const edited = saved.find(
    ({ assignment }) => assignment.id === body.assignmentId,
  );
  if (body.assignmentId && !edited)
    throw new ApiError(404, "not_found", "Assignment schedule not found");

  const timezone = edited?.schedule.timezone ?? organization.timezone;
  let startAt: Date;
  let endAt: Date;
  try {
    startAt = localTimeToInstant(body.startLocal, timezone);
    endAt = localTimeToInstant(body.endLocal, timezone);
  } catch {
    throw new ApiError(400, "invalid_request", "Invalid local schedule time");
  }
  const rule = {
    ...validateRecurrence(body, startAt, endAt, timezone),
    startAt,
    endAt,
    timezone,
    recurrenceUntil: edited?.schedule.recurrenceUntil ?? null,
  };
  const from = new Date(Math.max(Date.now(), startAt.getTime()));
  const through = new Date(from.getTime() + 90 * 86_400_000);
  const occurrences = occurrenceWindows(
    rule,
    organization.timezone,
    from,
    through,
  ).sort((left, right) => left.start.getTime() - right.start.getTime());
  const overlapsItself = occurrences.some((window, index) => {
    const previous = occurrences[index - 1];
    return previous && window.start < previous.end;
  });
  const windows = coalesceWindows(occurrences);
  const overlaps =
    (edited?.assignment.mode ?? body.mode) === "scheduled"
      ? saved.flatMap(({ assignment, schedule, name }) => {
          if (
            !assignment.enabled ||
            assignment.mode !== "scheduled" ||
            assignment.id === body.assignmentId
          )
            return [];
          const other = occurrenceWindows(
            schedule,
            organization.timezone,
            from,
            through,
          );
          for (const window of windows) {
            const match = other.find(
              ({ start, end }) => start < window.end && end > window.start,
            );
            if (match)
              return [
                {
                  assignmentId: assignment.id,
                  playlistName: name,
                  start: new Date(
                    Math.max(window.start.getTime(), match.start.getTime()),
                  ),
                  end: new Date(
                    Math.min(window.end.getTime(), match.end.getTime()),
                  ),
                },
              ];
          }
          return [];
        })
      : [];
  return {
    timezone: organization.timezone,
    windows: windows.slice(0, 3),
    overlapsItself,
    overlaps,
    through,
  };
};
