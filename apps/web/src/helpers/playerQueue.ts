import type {
  ManifestItem,
  OverrideWindow,
  PlayerManifest,
} from "@pixelpushr/contracts/manifest";

export type QueueState = {
  queue: ManifestItem[];
  index: number;
  cycle: number;
  version: string;
  pending: PlayerManifest | null;
  manifest: PlayerManifest;
  overrideId: string | null;
  overrideResolvedAt: number;
  interruptedUrls: string[];
};

const winnerAt = (
  manifest: PlayerManifest,
  serverNow: number,
): OverrideWindow | null =>
  (manifest.overrideWindows ?? [])
    .filter(
      (window) =>
        serverNow >= Date.parse(window.startAt) &&
        serverNow < Date.parse(window.endAt),
    )
    .sort(
      (left, right) =>
        right.priority - left.priority ||
        left.assignmentId.localeCompare(right.assignmentId),
    )[0] ?? null;

const effectiveOverride = (manifest: PlayerManifest, serverNow: number) => {
  if (manifest.overrideWindows) return winnerAt(manifest, serverNow);
  const override = manifest.override;
  return override && serverNow < Date.parse(override.endAt) ? override : null;
};

/** Starts playback from the first effective queue. */
export const initialQueue = (
  manifest: PlayerManifest,
  serverNow = Date.parse(manifest.serverTime),
): QueueState => {
  const override = effectiveOverride(manifest, serverNow);
  return {
    queue: override?.queue ?? manifest.normalQueue,
    index: 0,
    cycle: 0,
    version: manifest.version,
    pending: null,
    manifest,
    overrideId: override?.assignmentId ?? null,
    overrideResolvedAt: serverNow,
    interruptedUrls: [],
  };
};

/** Holds same-assignment queue edits until the existing queue completes. */
export const receiveManifest = (
  state: QueueState,
  manifest: PlayerManifest,
  serverNow = Date.parse(manifest.serverTime),
): QueueState => {
  const resolvedAt = Math.max(serverNow, state.overrideResolvedAt);
  const next = initialQueue(manifest, resolvedAt);
  if (next.overrideId !== state.overrideId)
    return { ...next, cycle: state.cycle + 1 };
  if (state.index < 0)
    return {
      ...next,
      index: -1,
      cycle: state.cycle,
      interruptedUrls: state.interruptedUrls,
    };
  if (state.queue.length === 0) return { ...next, cycle: state.cycle + 1 };
  const unchanged = JSON.stringify(state.queue) === JSON.stringify(next.queue);
  return {
    ...state,
    manifest,
    version: manifest.version,
    overrideResolvedAt: resolvedAt,
    pending: unchanged ? null : { ...manifest, activeQueue: next.queue },
  };
};

/** A known override boundary interrupts playback even without network access. */
export const applyTimedOverride = (
  state: QueueState,
  serverNow: number,
): QueueState => {
  const resolvedAt = Math.max(serverNow, state.overrideResolvedAt);
  const winner = effectiveOverride(state.manifest, resolvedAt);
  if ((winner?.assignmentId ?? null) === state.overrideId) return state;
  return {
    ...state,
    queue: winner?.queue ?? state.manifest.normalQueue,
    index: 0,
    cycle: state.cycle + 1,
    overrideId: winner?.assignmentId ?? null,
    overrideResolvedAt: resolvedAt,
    pending: null,
    interruptedUrls: [],
  };
};

/** Advances one item, activating any pending queue update at rollover. */
export const advanceQueue = (state: QueueState): QueueState => {
  if (state.index + 1 < state.queue.length)
    return { ...state, index: state.index + 1, cycle: state.cycle + 1 };
  if (state.pending)
    return {
      ...state,
      queue: state.pending.activeQueue,
      index: 0,
      cycle: state.cycle + 1,
      pending: null,
    };
  return { ...state, index: 0, cycle: state.cycle + 1 };
};

export const playerCrossfadeMs = 500;

export type OverlapPlan = {
  next: ManifestItem;
  nextState: QueueState;
  startMs: number;
  durationMs: number;
};

/** Plans an overlap inside an outgoing item's remaining time, without delaying its boundary. */
export const planItemOverlap = (
  state: QueueState,
  remainingMs: number,
): OverlapPlan | null => {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return null;
  const nextState = advanceQueue(state);
  const next = nextState.queue[nextState.index];
  if (!next) return null;
  const durationMs = Math.min(playerCrossfadeMs, remainingMs);
  return {
    next,
    nextState,
    startMs: remainingMs - durationMs,
    durationMs,
  };
};
