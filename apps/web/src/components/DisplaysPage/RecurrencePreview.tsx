import { Alert, Stack, Text } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import { requestJson } from "../../helpers/api";
import {
  type RecurrenceDraft,
  recurrencePayload,
  weekdayOptions,
} from "./RecurrenceFields";

type Props = {
  displayId: string;
  assignmentId?: string;
  mode: "scheduled" | "override";
  startLocal: string;
  endLocal: string;
  recurrence: RecurrenceDraft;
};

type Window = { start: string; end: string };
type Preview = {
  timezone: string;
  through: string;
  windows: Window[];
  overlapsItself: boolean;
  overlaps: (Window & { assignmentId: string; playlistName: string })[];
};

const describeDuration = (milliseconds: number) => {
  const minutes = Math.floor(milliseconds / 60000);
  const units = [
    [Math.floor(minutes / 1440), "day"],
    [Math.floor((minutes % 1440) / 60), "hour"],
    [minutes % 60, "minute"],
  ] as const;
  return (
    units
      .filter(([value]) => value)
      .map(([value, unit]) => `${value} ${unit}${value === 1 ? "" : "s"}`)
      .join(", ") || "less than a minute"
  );
};

const startTimeFormat = new Intl.DateTimeFormat(undefined, {
  timeStyle: "short",
  timeZone: "UTC",
});

const describeCadence = (recurrence: RecurrenceDraft, startLocal: string) => {
  if (recurrence.recurrence === "none") return "Starts once";
  const unit = { daily: "day", weekly: "week", monthly: "month" };
  const interval = Number(recurrence.repeatInterval);
  const period = unit[recurrence.recurrence];
  const frequency = interval === 1 ? period : `${interval} ${period}s`;
  let days = "";
  if (recurrence.recurrence === "weekly") {
    days = weekdayOptions
      .filter(({ value }) => recurrence.weekdays.includes(value))
      .map(({ label }) => label)
      .join(", ");
  } else if (recurrence.recurrence === "monthly") {
    const ordinal = ["last", "first", "second", "third", "fourth", "fifth"];
    const weekday = weekdayOptions.find(
      ({ value }) => value === recurrence.monthWeekday,
    );
    days =
      recurrence.monthlyPattern === "date"
        ? `day ${recurrence.monthDay}`
        : `the ${ordinal[Math.max(0, Number(recurrence.monthOrdinal))]} ${weekday?.label}`;
  }
  const time = startTimeFormat.format(new Date(`${startLocal}Z`));
  return `Starts every ${frequency}${days ? ` on ${days}` : ""} at ${time}`;
};

/** Describes and previews the unsaved schedule without publishing it. */
export const RecurrencePreview = ({
  displayId,
  assignmentId,
  mode,
  startLocal,
  endLocal,
  recurrence,
}: Props) => {
  const duration = Date.parse(`${endLocal}Z`) - Date.parse(`${startLocal}Z`);
  let body = "";
  if (duration > 0) {
    try {
      body = JSON.stringify({
        assignmentId,
        mode,
        startLocal,
        endLocal,
        ...recurrencePayload(recurrence, startLocal),
      });
    } catch {
      // Incomplete draft values stay editable and use normal validation on save.
    }
  }
  const [debounced] = useDebouncedValue(body, 300);
  const preview = useQuery({
    queryKey: ["draft-schedule-preview", displayId, debounced],
    enabled: !!body && body === debounced,
    staleTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      requestJson<Preview>(`/admin/displays/${displayId}/schedule-preview`, {
        method: "POST",
        body: debounced,
        signal,
      }),
  });
  if (!body) return null;

  const data = body === debounced ? preview.data : undefined;
  const format =
    data &&
    new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: data.timezone,
    });
  const formatRange = ({ start, end }: Window) =>
    format?.formatRange(new Date(start), new Date(end));

  return (
    <Stack gap={6} component="section" aria-label="Draft schedule preview">
      <Text size="sm" fw={600} aria-live="polite">
        {describeCadence(recurrence, startLocal)}.{" "}
        {recurrence.recurrence === "none" ? "Runs" : "Each window runs"} for{" "}
        {describeDuration(duration)}.
      </Text>
      {recurrence.lastOccurrenceDate && recurrence.recurrence !== "none" && (
        <Text size="xs">
          New windows may start through {recurrence.lastOccurrenceDate}.
        </Text>
      )}
      {data && format ? (
        <>
          <Text size="xs" c="dimmed">
            Active and upcoming windows through{" "}
            {format.format(new Date(data.through))} ({data.timezone})
          </Text>
          {data.windows.length === 0 && (
            <Text size="sm">No windows in this preview period.</Text>
          )}
          {data.windows.map((window) => (
            <Text size="sm" key={window.start}>
              {formatRange(window)}
            </Text>
          ))}
          {data.overlapsItself && (
            <Alert color="yellow">
              Some starts overlap. Each selected start opens another full
              window.
            </Alert>
          )}
          {data.overlaps.length > 0 && (
            <Alert
              color="yellow"
              title="These Append playlists will play together"
            >
              <Stack gap={4}>
                {data.overlaps.map((overlap) => (
                  <Text size="sm" key={overlap.assignmentId}>
                    {overlap.playlistName} · {formatRange(overlap)}
                  </Text>
                ))}
              </Stack>
            </Alert>
          )}
        </>
      ) : body === debounced && preview.error ? (
        <Alert color="yellow">{preview.error.message}</Alert>
      ) : (
        <Text size="sm" c="dimmed">
          Checking draft windows…
        </Text>
      )}
    </Stack>
  );
};
