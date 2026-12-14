import type { ManifestItem } from "@pixelpushr/contracts/manifest";
import { useEffect, useRef, useState } from "react";
import { offlineMediaUrl } from "../../helpers/playerCache";
import { playerMediaTimeoutMs } from "../../helpers/playerStartup";
import classes from "./PlayerPage.module.css";

type Props = {
  item: ManifestItem;
  offline: boolean;
  active: boolean;
  preparing?: boolean;
  fadingIn: boolean;
  fadingOut: boolean;
  fadeMs: number;
  onReady: () => void;
  onFailed: (interrupted: boolean) => void;
  onAudioBlocked?: (blocked: boolean) => void;
  onVideoEnded: () => void;
  onVideoTimeUpdate: (video: HTMLVideoElement) => void;
  onVideoPlaying: (video: HTMLVideoElement) => void;
  onVideoBuffering?: () => void;
  onVideoRecovering?: () => void;
};

const seekToleranceSeconds = 0.05;

/** Owns one player's media URL, cached fallback, and decoder lifecycle. */
export const PlayerMediaLayer = ({
  item,
  offline,
  active,
  preparing = false,
  fadingIn,
  fadingOut,
  fadeMs,
  onReady,
  onFailed,
  onAudioBlocked,
  onVideoEnded,
  onVideoTimeUpdate,
  onVideoPlaying,
  onVideoBuffering,
  onVideoRecovering,
}: Props) => {
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  // A keyed video layer carries its selected source through crossfade promotion.
  const [preferCachedVideo] = useState(offline);
  const preferCached = item.kind === "video" ? preferCachedVideo : offline;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fallbackTried = useRef(false);
  const hasPlayed = useRef(false);
  const checkpoint = useRef(0);
  const resumeAt = useRef<number | null>(null);
  const terminal = useRef(false);
  const stallTimer = useRef<number | undefined>(undefined);
  const recoveryTimer = useRef<number | undefined>(undefined);
  const [recovery, setRecovery] = useState<
    "loading" | "resuming" | "failed" | null
  >(null);
  const objectUrl = useRef<string | null>(null);
  const requestGeneration = useRef(0);
  const onFailedRef = useRef(onFailed);
  const onReadyRef = useRef(onReady);
  const handleErrorRef = useRef<() => void>(() => undefined);
  const endedRef = useRef(onVideoEnded);
  onReadyRef.current = onReady;
  onFailedRef.current = onFailed;
  endedRef.current = onVideoEnded;

  useEffect(() => {
    const generation = ++requestGeneration.current;
    fallbackTried.current = false;
    setSourceUrl(preferCached ? null : item.url);
    if (preferCached) {
      void offlineMediaUrl(item.url)
        .catch(() => null)
        .then((url) => {
          if (requestGeneration.current !== generation) {
            if (url) URL.revokeObjectURL(url);
            return;
          }
          if (url) objectUrl.current = url;
          setSourceUrl(url ?? item.url);
        });
    }
    return () => {
      requestGeneration.current++;
      window.clearTimeout(stallTimer.current);
      window.clearTimeout(recoveryTimer.current);
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      objectUrl.current = null;
    };
  }, [item.url, preferCached]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (preparing || (!active && !fadingIn)) {
      if (hasPlayed.current) video.pause();
      window.clearTimeout(stallTimer.current);
      stallTimer.current = undefined;
      return;
    }
    if (!sourceUrl || recovery === "loading" || recovery === "failed") return;
    if (hasPlayed.current && video.ended) {
      if (active && item.videoMode === "once") endedRef.current();
      return;
    }
    let cancelled = false;
    const wantsAudio = active && item.audioEnabled !== false && !recovery;
    video.muted = !wantsAudio;
    void (async () => {
      try {
        await video.play();
        if (!cancelled) onAudioBlocked?.(false);
      } catch (error) {
        if (cancelled) return;
        if (
          wantsAudio &&
          error instanceof DOMException &&
          error.name === "NotAllowedError"
        ) {
          video.muted = true;
          onAudioBlocked?.(true);
          await video.play();
        } else {
          throw error;
        }
      }
    })().catch((error: unknown) => {
      if (
        cancelled ||
        (error instanceof DOMException && error.name === "AbortError")
      )
        return;
      handleErrorRef.current();
    });
    return () => {
      cancelled = true;
    };
  }, [
    item.audioEnabled,
    item.videoMode,
    sourceUrl,
    active,
    fadingIn,
    preparing,
    onAudioBlocked,
    recovery,
  ]);

  const stopStallTimer = () => {
    window.clearTimeout(stallTimer.current);
    stallTimer.current = undefined;
  };

  const fail = () => {
    if (terminal.current) return;
    terminal.current = true;
    requestGeneration.current++;
    stopStallTimer();
    window.clearTimeout(recoveryTimer.current);
    if (hasPlayed.current) {
      videoRef.current?.pause();
      setRecovery("failed");
    }
    onFailedRef.current(hasPlayed.current);
  };

  const handleError = () => {
    if (terminal.current) return;
    if (sourceUrl?.startsWith("blob:")) {
      fail();
      return;
    }
    if (fallbackTried.current) return;
    fallbackTried.current = true;
    stopStallTimer();
    const video = videoRef.current;
    if (video && hasPlayed.current) {
      resumeAt.current = Math.max(checkpoint.current, video.currentTime);
      video.pause();
      video.muted = true;
      setRecovery("loading");
      if (active) onVideoRecovering?.();
      recoveryTimer.current = window.setTimeout(fail, playerMediaTimeoutMs);
    }
    const generation = ++requestGeneration.current;
    void offlineMediaUrl(item.url)
      .catch(() => null)
      .then((url) => {
        if (requestGeneration.current !== generation) {
          if (url) URL.revokeObjectURL(url);
          return;
        }
        if (!url) {
          fail();
          return;
        }
        requestGeneration.current++;
        if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
        objectUrl.current = url;
        setSourceUrl(url);
      });
  };
  handleErrorRef.current = handleError;

  const completeSeek = (video: HTMLVideoElement) => {
    if (
      recovery === "loading" &&
      video.currentSrc === objectUrl.current &&
      resumeAt.current !== null &&
      !video.seeking &&
      Math.abs(video.currentTime - resumeAt.current) <= seekToleranceSeconds
    )
      setRecovery("resuming");
  };

  const seekToCheckpoint = (video: HTMLVideoElement) => {
    if (
      resumeAt.current === null ||
      video.currentSrc !== objectUrl.current ||
      recovery !== "loading"
    )
      return;
    try {
      video.currentTime = resumeAt.current;
      completeSeek(video);
    } catch {
      fail();
    }
  };

  const handleEnded = () => {
    if (resumeAt.current !== null || terminal.current) return;
    if (item.videoMode === "repeat") {
      if (active || fadingIn) {
        const video = videoRef.current;
        if (video) {
          const generation = requestGeneration.current;
          checkpoint.current = 0;
          video.currentTime = 0;
          void video.play().catch((error: unknown) => {
            if (
              generation === requestGeneration.current &&
              !(error instanceof DOMException && error.name === "AbortError")
            )
              handleErrorRef.current();
          });
        }
      }
    } else if (active) onVideoEnded();
  };

  const style = {
    opacity: preparing || fadingOut ? 0 : active || fadingIn ? 1 : 0,
    visibility: preparing || recovery ? ("hidden" as const) : undefined,
    transition: fadingIn || fadingOut ? `opacity ${fadeMs}ms linear` : "none",
  };

  return item.kind === "image" ? (
    <img
      src={sourceUrl ?? undefined}
      alt=""
      className={classes.media}
      style={style}
      data-player-layer={active ? "current" : "incoming"}
      data-player-item={item.id}
      onLoad={({ currentTarget }) => {
        if (!preparing) {
          onReady();
          return;
        }
        const generation = requestGeneration.current;
        void currentTarget.decode().then(
          () => {
            if (generation === requestGeneration.current) onReadyRef.current();
          },
          () => {
            if (generation === requestGeneration.current) handleError();
          },
        );
      }}
      onError={handleError}
    />
  ) : (
    // biome-ignore lint/a11y/useMediaCaption: The player displays uploaded media with any captions embedded by the author.
    <video
      ref={videoRef}
      src={sourceUrl ?? undefined}
      preload="auto"
      playsInline
      className={classes.media}
      style={style}
      data-player-layer={active ? "current" : "incoming"}
      data-player-item={item.id}
      onCanPlay={() => {
        if (!recovery) onReady();
      }}
      onEnded={handleEnded}
      onLoadedMetadata={(event) => seekToCheckpoint(event.currentTarget)}
      onSeeked={(event) => completeSeek(event.currentTarget)}
      onWaiting={() => {
        if (active) onVideoBuffering?.();
        if (
          (active || fadingIn) &&
          hasPlayed.current &&
          !terminal.current &&
          resumeAt.current === null &&
          stallTimer.current === undefined
        ) {
          stallTimer.current = window.setTimeout(() => {
            stallTimer.current = undefined;
            handleErrorRef.current();
          }, playerMediaTimeoutMs);
        }
      }}
      onTimeUpdate={(event) => {
        const video = event.currentTarget;
        if (!hasPlayed.current || resumeAt.current !== null || terminal.current)
          return;
        if (!video.seeking && video.currentTime > checkpoint.current) {
          checkpoint.current = video.currentTime;
          if (
            !video.paused &&
            video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
          )
            stopStallTimer();
        }
        if (active) onVideoTimeUpdate(video);
      }}
      onPlaying={(event) => {
        if (terminal.current || recovery === "loading") return;
        hasPlayed.current = true;
        stopStallTimer();
        if (recovery === "resuming") {
          resumeAt.current = null;
          window.clearTimeout(recoveryTimer.current);
          setRecovery(null);
        }
        if (active) onVideoPlaying(event.currentTarget);
      }}
      onError={handleError}
    />
  );
};
