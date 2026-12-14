import { Loader } from "@mantine/core";
import type {
  ManifestItem,
  PlayerManifest,
} from "@pixelpushr/contracts/manifest";
import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "wouter";
import {
  cacheManifest,
  readCachedManifest,
  readClockOffset,
} from "../../helpers/playerCache";
import {
  advanceQueue,
  applyTimedOverride,
  initialQueue,
  planItemOverlap,
  playerCrossfadeMs,
  type QueueState,
  receiveManifest,
} from "../../helpers/playerQueue";
import {
  playerMediaTimeoutMs,
  preparePlayerAssets,
  startupAssetKey,
} from "../../helpers/playerStartup";
import {
  schedulePlaybackDeadline,
  transitionDelayMs,
} from "../../helpers/transitionTimer";
import { PlayerDiagnostics } from "./PlayerDiagnostics";
import { PlayerMediaLayer } from "./PlayerMediaLayer";
import classes from "./PlayerPage.module.css";

const pollMs = Math.max(
  100,
  Number(import.meta.env.VITE_PLAYER_POLL_MS ?? 15000),
);
const heartbeatMs = 30000;
const failedMediaRetryMs = 30000;

type Preparation = {
  key: string;
  ready: Set<string>;
};

type Preload = {
  sourceKey: string;
  targetKey: string;
  signature: string;
  item: ManifestItem;
  ready: boolean;
  failed: boolean;
  started: boolean;
  fadeMs: number;
};

const queueItemKey = (state: QueueState): string | null => {
  const item = state.queue[state.index];
  return item
    ? `${state.overrideId ?? "normal"}:${item.id}:${state.cycle}:${item.url}:${item.imageDurationMs}:${item.videoMode}:${item.repeatDurationMs}:${item.audioEnabled ?? true}`
    : null;
};

const Player = ({ token }: { token: string }) => {
  const [state, setState] = useState<QueueState | null>(null);
  const [offline, setOffline] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [preload, setPreload] = useState<Preload | null>(null);
  const [diagnostics, setDiagnostics] = useState(false);
  const [lastFetchedAt, setLastFetchedAt] = useState<number | null>(null);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const refreshManifest = useRef<() => void>(() => undefined);
  const mediaRetryTimer = useRef<number | null>(null);
  const stateRef = useRef<QueueState | null>(null);
  const videoAdvanced = useRef(false);
  const recoveringVideo = useRef<{ key: string; url: string } | null>(null);
  const boundary = useRef<{ key: string; at: number } | null>(null);
  const failedUrls = useRef(new Map<string, number>());
  const clockOffsetMs = useRef(0);
  const startedRef = useRef(false);
  const [started, setStarted] = useState(false);
  const [preparation, setPreparation] = useState<Preparation | null>(null);
  const [attempt, setAttempt] = useState(0);
  const startupKey =
    !started && !unavailable && state?.queue.length
      ? JSON.stringify([state.overrideId, state.queue, offline, attempt])
      : null;
  const ready =
    preparation?.key === startupKey ? preparation?.ready : undefined;
  const firstReadyIndex = ready
    ? (state?.queue.findIndex((entry) => ready.has(startupAssetKey(entry))) ??
      -1)
    : -1;
  const playbackState =
    state && !started
      ? firstReadyIndex >= 0
        ? { ...state, index: firstReadyIndex }
        : null
      : state;
  const item = playbackState?.queue[playbackState.index];
  const itemKey = playbackState ? queueItemKey(playbackState) : null;
  const itemKind = item?.kind;
  const imageDurationMs = item?.imageDurationMs;
  const videoMode = item?.videoMode;
  const repeatDurationMs = item?.repeatDurationMs;
  const nextPlayable = useCallback((current: QueueState) => {
    if (!current.queue.length && !current.pending) return current;
    const first = advanceQueue(current);
    let next = first;
    let retry = first;
    const attempts =
      current.queue.length + (current.pending?.activeQueue.length ?? 0);
    for (let count = 0; count < attempts; count++) {
      const target = next.queue[next.index];
      if (
        target &&
        !current.interruptedUrls.includes(target.url) &&
        (failedUrls.current.get(target.url) ?? 0) <= Date.now()
      )
        return next;
      const successor = advanceQueue(next);
      if (successor.queue !== next.queue) retry = successor;
      next = successor;
    }
    // Honor a pending rollover even when every candidate failed to preload.
    return current.interruptedUrls.length ? { ...retry, index: -1 } : retry;
  }, []);
  const nextState =
    started && state && state.index >= 0 ? nextPlayable(state) : null;
  const nextItem =
    nextState !== state ? nextState?.queue[nextState.index] : undefined;
  const nextKey = nextState ? queueItemKey(nextState) : null;
  const nextSignature = nextItem
    ? JSON.stringify([
        nextItem.id,
        nextItem.url,
        nextItem.kind,
        nextItem.imageDurationMs,
        nextItem.videoMode,
        nextItem.repeatDurationMs,
        nextItem.audioEnabled ?? true,
      ])
    : null;
  const timedDurationMs =
    itemKind === "image"
      ? imageDurationMs
      : videoMode === "repeat"
        ? repeatDurationMs
        : null;
  const overlapStartMs =
    state && timedDurationMs
      ? planItemOverlap(state, timedDurationMs)?.startMs
      : null;
  const visiblePreload =
    preload?.sourceKey === itemKey &&
    preload.targetKey === nextKey &&
    preload.signature === nextSignature &&
    !preload.failed
      ? preload
      : null;

  const updateState = useCallback(
    (update: (current: QueueState | null) => QueueState | null) => {
      setState((current) => {
        const next = update(current);
        stateRef.current = next;
        return next;
      });
    },
    [],
  );
  const advance = useCallback(
    (expectedKey: string, error?: { url: string; interrupted: boolean }) =>
      updateState((current) => {
        if (!current || queueItemKey(current) !== expectedKey) return current;
        const effective = applyTimedOverride(
          current,
          Date.now() + clockOffsetMs.current,
        );
        if (effective !== current) return effective;
        const interruptedUrl = error?.interrupted
          ? error.url
          : recoveringVideo.current?.key === expectedKey
            ? recoveringVideo.current.url
            : null;
        return nextPlayable({
          ...current,
          interruptedUrls: interruptedUrl
            ? [...current.interruptedUrls, interruptedUrl]
            : error
              ? current.interruptedUrls
              : [],
        });
      }),
    [nextPlayable, updateState],
  );

  useEffect(() => {
    const queue = stateRef.current?.queue;
    if (!startupKey || !queue) return;
    const controller = new AbortController();
    void preparePlayerAssets(
      queue,
      offline,
      controller.signal,
      playerMediaTimeoutMs,
    ).then((ready) => {
      if (!controller.signal.aborted)
        setPreparation({ key: startupKey, ready });
    });
    return () => controller.abort();
  }, [startupKey, offline]);

  useEffect(() => {
    if (!startupKey || firstReadyIndex !== -1 || !ready) return;
    const timer = window.setTimeout(() => {
      setPreparation(null);
      setAttempt((value) => value + 1);
    }, pollMs);
    return () => window.clearTimeout(timer);
  }, [startupKey, firstReadyIndex, ready]);

  const startupItem = item ? startupAssetKey(item) : null;
  const rejectStartupItem = useCallback(() => {
    if (!startupItem || !startupKey) return;
    setPreparation((current) => {
      if (current?.key !== startupKey) return current;
      const remaining = new Set(current.ready);
      remaining.delete(startupItem);
      return { key: startupKey, ready: remaining };
    });
  }, [startupKey, startupItem]);

  useEffect(() => {
    if (!startupKey || !itemKey) return;
    const timer = window.setTimeout(rejectStartupItem, playerMediaTimeoutMs);
    return () => window.clearTimeout(timer);
  }, [startupKey, itemKey, rejectStartupItem]);

  const startPlayback = () => {
    if (!startupKey || !playbackState || !ready || startedRef.current) return;
    for (const entry of playbackState.queue) {
      if (!ready.has(startupAssetKey(entry)))
        failedUrls.current.set(entry.url, Date.now() + failedMediaRetryMs);
    }
    startedRef.current = true;
    updateState((current) => current && { ...current, index: firstReadyIndex });
    setStarted(true);
  };

  const fadeRemaining = useCallback(
    (sourceKey: string, target: ManifestItem) => {
      const currentBoundary = boundary.current;
      if (
        !currentBoundary ||
        currentBoundary.key !== sourceKey ||
        recoveringVideo.current?.key === sourceKey
      )
        return 0;
      const remaining = currentBoundary.at - performance.now();
      if (remaining <= 0 || remaining > playerCrossfadeMs) return 0;
      const live = stateRef.current;
      const outgoing = live?.queue[live.index];
      if (
        live?.overrideId &&
        outgoing?.kind === "video" &&
        outgoing.url === target.url
      ) {
        const serverNow = Date.now() + clockOffsetMs.current;
        // Avoid showing the beginning of another pass if the override ends first.
        if (
          live.manifest.transitions.some(({ at, overrideId }) => {
            const time = Date.parse(at);
            return (
              overrideId !== live.overrideId &&
              time > live.overrideResolvedAt &&
              time <= serverNow + remaining
            );
          })
        )
          return 0;
      }
      return remaining;
    },
    [],
  );

  const tryStartFade = useCallback(() => {
    setPreload((current) => {
      if (!current?.ready || current.failed || current.started) return current;
      const remaining = fadeRemaining(current.sourceKey, current.item);
      return remaining
        ? { ...current, started: true, fadeMs: remaining }
        : current;
    });
  }, [fadeRemaining]);

  useEffect(() => {
    setPreload((current) =>
      current &&
      current.sourceKey === itemKey &&
      current.targetKey === nextKey &&
      current.signature === nextSignature
        ? current
        : itemKey && nextKey && nextItem && nextSignature
          ? {
              sourceKey: itemKey,
              targetKey: nextKey,
              signature: nextSignature,
              item: nextItem,
              ready: false,
              failed: false,
              started: false,
              fadeMs: 0,
            }
          : null,
    );
  }, [itemKey, nextKey, nextSignature, nextItem]);

  useEffect(() => {
    if (itemKey === null) return;
    videoAdvanced.current = false;
    setAudioBlocked(false);
    return () => {
      if (mediaRetryTimer.current !== null)
        window.clearTimeout(mediaRetryTimer.current);
      mediaRetryTimer.current = null;
      if (recoveringVideo.current?.key === itemKey)
        recoveringVideo.current = null;
      boundary.current = null;
    };
  }, [itemKey]);

  useEffect(() => {
    const cached = readCachedManifest(token);
    clockOffsetMs.current = readClockOffset(token);
    if (cached) {
      updateState(() =>
        initialQueue(cached, Date.now() + clockOffsetMs.current),
      );
      setOffline(true);
    }
    let active = true;
    let request: AbortController | null = null;
    const refresh = async () => {
      if (request) return;
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), 10000);
      try {
        const sentAt = Date.now();
        const response = await fetch(
          `/api/player/${encodeURIComponent(token)}/manifest`,
          { cache: "no-store", signal: controller.signal },
        );
        if (response.status === 404) {
          if (active) setUnavailable(true);
          return;
        }
        if (!response.ok)
          throw new Error(`Manifest returned ${response.status}`);
        const manifest = (await response.json()) as PlayerManifest;
        if (!active) return;
        clockOffsetMs.current =
          Date.parse(manifest.serverTime) - (sentAt + Date.now()) / 2;
        setLastFetchedAt(Date.now());
        for (const [url, retryAt] of failedUrls.current) {
          if (retryAt <= Date.now()) failedUrls.current.delete(url);
        }
        setUnavailable(false);
        setOffline(false);
        updateState((current) => {
          const serverNow = Date.now() + clockOffsetMs.current;
          if (!current || !startedRef.current)
            return initialQueue(manifest, serverNow);
          const next = receiveManifest(current, manifest, serverNow);
          return next.index < 0 ? nextPlayable(next) : next;
        });
        void cacheManifest(token, manifest, clockOffsetMs.current).catch(
          () => undefined,
        );
      } catch {
        if (active) setOffline(true);
      } finally {
        window.clearTimeout(timeout);
        request = null;
      }
    };
    refreshManifest.current = () => void refresh();
    const resume = () => {
      if (document.visibilityState !== "visible") return;
      updateState((current) =>
        current?.manifest.overrideWindows
          ? applyTimedOverride(current, Date.now() + clockOffsetMs.current)
          : current,
      );
      void refresh();
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("pageshow", resume);
    void refresh();
    const poller = window.setInterval(() => {
      void refresh();
    }, pollMs);
    return () => {
      active = false;
      request?.abort();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("pageshow", resume);
      window.clearInterval(poller);
    };
  }, [token, nextPlayable, updateState]);

  useEffect(() => {
    if (!state) return;
    const serverNow = Date.now() + clockOffsetMs.current;
    // A slide rollover can restart this effect before an overdue timer fires.
    if (
      state.manifest.overrideWindows &&
      applyTimedOverride(state, serverNow) !== state
    ) {
      updateState((current) =>
        current
          ? applyTimedOverride(current, Date.now() + clockOffsetMs.current)
          : current,
      );
      return;
    }
    const next = state.manifest.transitions.find(
      (transition) => Date.parse(transition.at) > serverNow,
    );
    if (!next) return;
    const boundaryAt = Date.parse(next.at);
    let timer: number;
    const arm = () => {
      const remaining = boundaryAt - (Date.now() + clockOffsetMs.current);
      timer = window.setTimeout(
        () => {
          if (boundaryAt > Date.now() + clockOffsetMs.current) {
            arm();
            return;
          }
          updateState((current) =>
            current
              ? applyTimedOverride(current, Date.now() + clockOffsetMs.current)
              : current,
          );
        },
        transitionDelayMs(
          boundaryAt + (remaining <= 0 ? 0 : 10),
          Date.now() + clockOffsetMs.current,
        ),
      );
    };
    arm();
    return () => window.clearTimeout(timer);
  }, [state, updateState]);

  useEffect(() => {
    const report = () => {
      const current = startedRef.current ? stateRef.current : null;
      void fetch(`/api/player/${encodeURIComponent(token)}/heartbeat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          health: current?.queue.length ? "playing" : "empty",
          itemId: current?.queue[current.index]?.id ?? null,
        }),
      }).catch(() => undefined);
    };
    report();
    const timer = window.setInterval(report, heartbeatMs);
    return () => window.clearInterval(timer);
  }, [token]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey)
        return;
      if (event.key.toLowerCase() === "d") setDiagnostics((value) => !value);
      if (event.key === "Escape") setDiagnostics(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!started || !itemKey || !timedDurationMs) return;
    const at =
      boundary.current?.key === itemKey
        ? boundary.current.at
        : performance.now() + timedDurationMs;
    boundary.current = { key: itemKey, at };
    const remaining = Math.max(0, at - performance.now());
    const cancelFade =
      overlapStartMs !== null
        ? schedulePlaybackDeadline(at - playerCrossfadeMs, tryStartFade)
        : null;
    const timer = window.setTimeout(() => advance(itemKey), remaining);
    return () => {
      window.clearTimeout(timer);
      cancelFade?.();
    };
  }, [
    started,
    itemKey,
    timedDurationMs,
    overlapStartMs,
    advance,
    tryStartFade,
  ]);

  const onMediaError = useCallback(
    (url: string, key: string, interrupted: boolean) => {
      const current = stateRef.current;
      if (!current || queueItemKey(current) !== key) return;
      failedUrls.current.set(url, Date.now() + failedMediaRetryMs);
      if (mediaRetryTimer.current !== null) return;
      mediaRetryTimer.current = window.setTimeout(() => {
        mediaRetryTimer.current = null;
        advance(key, { url, interrupted });
      }, 1000);
    },
    [advance],
  );
  const finishVideoOnce = () => {
    if (!itemKey || videoAdvanced.current) return;
    videoAdvanced.current = true;
    advance(itemKey);
  };
  const onVideoTimeUpdate = (video: HTMLVideoElement) => {
    if (!itemKey || item?.videoMode !== "once" || videoAdvanced.current) return;
    const remaining = (video.duration - video.currentTime) * 1000;
    if (!Number.isFinite(remaining) || video.seeking) return;
    if (remaining <= 0) {
      finishVideoOnce();
      return;
    }
    if (video.paused || video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA)
      return;
    boundary.current = { key: itemKey, at: performance.now() + remaining };
    if (remaining <= playerCrossfadeMs) tryStartFade();
  };

  const onVideoPlaying = (video: HTMLVideoElement) => {
    if (recoveringVideo.current?.key === itemKey)
      recoveringVideo.current = null;
    onVideoTimeUpdate(video);
  };
  const suspendVideoFade = () => {
    if (videoMode === "once") boundary.current = null;
    setPreload((current) =>
      current?.sourceKey === itemKey && current.started
        ? { ...current, started: false }
        : current,
    );
  };
  const onVideoRecovering = () => {
    if (!itemKey || !item) return;
    recoveringVideo.current = { key: itemKey, url: item.url };
    suspendVideoFade();
  };

  const onIncomingReady = () => {
    setPreload((current) => {
      if (!current || current !== visiblePreload || current.ready)
        return current;
      const remaining = fadeRemaining(current.sourceKey, current.item);
      return {
        ...current,
        ready: true,
        started: remaining > 0,
        fadeMs: remaining,
      };
    });
  };

  const onIncomingFailed = () => {
    if (!visiblePreload) return;
    failedUrls.current.set(
      visiblePreload.item.url,
      Date.now() + failedMediaRetryMs,
    );
    setPreload((current) =>
      current === visiblePreload ? { ...current, failed: true } : current,
    );
  };

  return (
    <div className={classes.stage}>
      {unavailable ? (
        <div className={classes.empty}>Display unavailable</div>
      ) : startupKey && (firstReadyIndex >= 0 || !ready) ? (
        <div className={classes.empty} role="status" aria-label="Loading media">
          <Loader size="lg" color="white" type="oval" />
        </div>
      ) : !item ? (
        <div className={classes.empty}>
          {state && state.index < 0
            ? "Waiting for playable media"
            : offline
              ? "Waiting for cached content"
              : startupKey
                ? "Waiting for playable media"
                : "Waiting for a playlist"}
        </div>
      ) : null}
      {!unavailable && item && (
        <>
          <PlayerMediaLayer
            key={itemKey}
            item={item}
            offline={offline}
            active
            preparing={!started}
            fadingIn={false}
            fadingOut={!!visiblePreload?.started}
            fadeMs={visiblePreload?.fadeMs ?? 0}
            onReady={startPlayback}
            onFailed={(interrupted) => {
              if (started && itemKey) {
                if (interrupted) onVideoRecovering();
                onMediaError(item.url, itemKey, interrupted);
              } else rejectStartupItem();
            }}
            onAudioBlocked={setAudioBlocked}
            onVideoEnded={finishVideoOnce}
            onVideoTimeUpdate={onVideoTimeUpdate}
            onVideoPlaying={onVideoPlaying}
            onVideoBuffering={() => {
              if (videoMode === "once") suspendVideoFade();
            }}
            onVideoRecovering={onVideoRecovering}
          />
          {visiblePreload && (
            <PlayerMediaLayer
              key={visiblePreload.targetKey}
              item={visiblePreload.item}
              offline={offline}
              active={false}
              fadingIn={visiblePreload.started}
              fadingOut={false}
              fadeMs={visiblePreload.fadeMs}
              onReady={onIncomingReady}
              onFailed={onIncomingFailed}
              onVideoEnded={() => undefined}
              onVideoTimeUpdate={() => undefined}
              onVideoPlaying={() => undefined}
            />
          )}
        </>
      )}
      {diagnostics && (
        <PlayerDiagnostics
          state={state}
          currentIndex={unavailable ? undefined : playbackState?.index}
          offline={offline}
          unavailable={unavailable}
          lastFetchedAt={lastFetchedAt}
          clockOffsetMs={clockOffsetMs.current}
          audioBlocked={audioBlocked}
          failedUrls={failedUrls.current}
          onRefresh={() => refreshManifest.current()}
          onClose={() => setDiagnostics(false)}
        />
      )}
    </div>
  );
};

/** Runs public, control-free playback for a display token. */
export const PlayerPage = () => {
  const { token } = useParams<{ token: string }>();
  return <Player key={token} token={token} />;
};
