import { Button, Group, Paper, Stack, Text, Title } from "@mantine/core";
import type { ManifestItem } from "@pixelpushr/contracts/manifest";
import type { QueueState } from "../../helpers/playerQueue";
import classes from "./PlayerPage.module.css";

type Props = {
  state: QueueState | null;
  currentIndex?: number;
  offline: boolean;
  unavailable: boolean;
  lastFetchedAt: number | null;
  clockOffsetMs: number;
  audioBlocked: boolean;
  failedUrls: ReadonlyMap<string, number>;
  onRefresh: () => void;
  onClose: () => void;
};

const Queue = ({
  label,
  items,
  currentIndex,
  failedUrls,
}: {
  label: string;
  items: ManifestItem[];
  currentIndex?: number;
  failedUrls: ReadonlyMap<string, number>;
}) => (
  <Stack gap={6}>
    <Title order={3} size="sm">
      {label} ({items.length})
    </Title>
    {items.length === 0 ? (
      <Text size="sm">Empty</Text>
    ) : (
      <ol className={classes.queue}>
        {items.map((item, index) => {
          const thumbnail =
            item.kind === "image" ? item.url : item.thumbnailUrl;
          const duration = item.imageDurationMs ?? item.repeatDurationMs;
          return (
            <li
              key={item.id}
              aria-current={index === currentIndex ? "true" : undefined}
            >
              {thumbnail && <img src={thumbnail} alt="" loading="lazy" />}
              <Text size="xs">
                {index + 1}. {item.kind === "image" ? "Image" : "Video"}
                {duration ? ` · ${duration / 1000}s` : " · Play once"}
              </Text>
              {index === currentIndex && (
                <Text size="xs" fw={700}>
                  Now playing
                </Text>
              )}
              {item.kind === "video" && (
                <Text size="xs">
                  Audio {item.audioEnabled === false ? "off" : "on"}
                </Text>
              )}
              {(failedUrls.get(item.url) ?? 0) > Date.now() && (
                <Text size="xs" c="red">
                  Recent media error
                </Text>
              )}
            </li>
          );
        })}
      </ol>
    )}
  </Stack>
);

/** Shows the device's playback and server-resolved schedule without interrupting playback. */
export const PlayerDiagnostics = ({
  state,
  currentIndex,
  offline,
  unavailable,
  lastFetchedAt,
  clockOffsetMs,
  audioBlocked,
  failedUrls,
  onRefresh,
  onClose,
}: Props) => {
  const manifest = state?.manifest;
  const format = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: manifest?.timezone ?? "UTC",
  });
  const serverNow = Date.now() + clockOffsetMs;
  const windows = [
    ...(manifest?.appendWindows ?? []).map((window) => ({
      ...window,
      mode: "Append",
    })),
    ...(manifest?.overrideWindows ?? []).map((window) => ({
      ...window,
      mode: `Override · priority ${window.priority}`,
    })),
  ]
    .filter((window) => Date.parse(window.endAt) > serverNow)
    .sort((left, right) => left.startAt.localeCompare(right.startAt));
  return (
    <Paper
      component="section"
      aria-label="Player diagnostics"
      shadow="lg"
      p="md"
      className={classes.diagnostic}
    >
      <Stack gap="sm">
        <Group justify="space-between">
          <Title order={2} size="h4">
            Player diagnostics
          </Title>
          <Group gap="xs">
            <Button size="compact-sm" variant="light" onClick={onRefresh}>
              Check for updates
            </Button>
            <Button size="compact-sm" variant="default" onClick={onClose}>
              Close
            </Button>
          </Group>
        </Group>
        <Text size="sm">
          {manifest?.display.name ?? "Display"} ·{" "}
          {unavailable
            ? "Unavailable"
            : offline
              ? "Offline"
              : lastFetchedAt === null
                ? "Connecting"
                : "Online"}
          {manifest && ` · Manifest ${manifest.version.slice(0, 8)}`}
        </Text>
        <Text size="xs">
          Last fetched{" "}
          {lastFetchedAt === null ? "—" : format.format(lastFetchedAt)}
          {manifest &&
            ` · Server time ${format.format(Date.parse(manifest.serverTime))} (${manifest.timezone ?? "UTC"}) · Clock offset ${Math.round(clockOffsetMs)} ms`}
        </Text>
        {audioBlocked && (
          <Text size="sm" c="orange">
            Browser blocked autoplay with sound. Video is playing muted.
          </Text>
        )}
        {state && (
          <Queue
            label={state.overrideId ? "Playing override" : "Loaded queue"}
            items={state.queue}
            currentIndex={currentIndex}
            failedUrls={failedUrls}
          />
        )}
        {state?.pending && (
          <Queue
            label="Queued for next rollover"
            items={state.pending.normalQueue}
            failedUrls={failedUrls}
          />
        )}
        {state?.overrideId && manifest && (
          <Queue
            label="Normal queue after override"
            items={manifest.normalQueue}
            failedUrls={failedUrls}
          />
        )}
        {manifest && (
          <Stack gap={6}>
            <Title order={3} size="sm">
              Schedule windows · 14-day lookahead
            </Title>
            {windows.length === 0 && <Text size="sm">No known windows</Text>}
            {windows.map((window) => (
              <Text key={`${window.assignmentId}:${window.startAt}`} size="xs">
                {window.mode} · {window.assignmentId.slice(0, 8)} ·{" "}
                {Date.parse(window.startAt) <= serverNow
                  ? "Active window"
                  : "Upcoming"}{" "}
                ·{" "}
                {format.formatRange(
                  new Date(window.startAt),
                  new Date(window.endAt),
                )}
              </Text>
            ))}
          </Stack>
        )}
      </Stack>
    </Paper>
  );
};
