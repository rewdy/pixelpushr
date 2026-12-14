# Design

## Context

See [the proposal](proposal.md) for the reproduced incident. `PlayerPage` passes manifest availability to both instances of `PlayerMediaLayer`. The layer resets its source whenever that flag changes. It also replaces a failed network source with an unpositioned blob. Separately, the queue helper can reset playback when a refresh changes the contents of the winning override, and the play-once completion fallback can advance when its original wall-clock estimate elapses during buffering.

## Goals / Non-Goals

**Goals**

- Preserve the current attempt from the first presented playback through actual completion or an authorized transition.
- Keep the configured wall-clock deadline for repeat-for-duration playback and the server-adjusted timing of overrides, including offline expiry.
- Bound resource use and recovery attempts on unattended displays.

**Non-Goals**

- Resuming across a full page reload, browser or device restart, or a new player session.
- Guaranteeing uninterrupted video or audio when the device cannot read the file. Recovery may briefly pause playback and may skip an unreadable item.

## Decisions

1. **Pin the media source for each playback attempt.** In `PlayerMediaLayer`, use manifest availability as a source preference when preparing a fresh layer. Keep the chosen source after a video starts, including a video already playing in the incoming crossfade layer when it is promoted. A manifest result or browser connectivity event can update diagnostics and future source selection. Only an actual media failure can trigger recovery for an active video. Both sources remain available through the existing startup and cache paths. Leave the existing cache prefetch model in place so playback can begin without a full download of a large file.
2. **Preserve position through bounded recovery.** Track the last confirmed media time for the current pass, advancing it from playback progress. Reset it when a repeat-for-duration video intentionally loops at the file's end. On actual media error or prolonged buffering, try the existing cached copy of the exact media URL once. Keep the recovery layer hidden and muted until metadata is loaded, the seek has completed at the checkpoint within browser precision, and playback can start. A stream that recovers before the buffering deadline continues on the same element. Reuse the existing bounded preparation timeout for recovery and guard asynchronous results with the playback key and source generation. Cancel obsolete work and release blob URLs when the attempt ends. Seeking only after the replacement starts would expose the beginning of the file.
3. **Make an unrecoverable attempt terminal.** Check the latest effective queue when recovery fails. Skip the interrupted file to another eligible item when possible, including a distinct replacement file at a valid rollover. If every candidate is unavailable, show the existing waiting state and keep accepting manifest and override transitions. A failed in-progress file stays excluded from automatic replay while the same effective queue has no other playable item, even after a retry cooldown or a refresh with the same file. A newly effective schedule occurrence or a separately configured playback pass after other playable content may start at zero. Startup failures before any footage is presented continue to use the existing automatic startup retry.
4. **Reconcile the queue independently of the active media layer.** In `playerQueue.ts`, hold updates to the same effective override for rollover, as with normal queue updates. Start a newly playable queue immediately when the previous queue was empty or waiting and the new content is eligible. Keep a unique playback key across actual attempts so delayed callbacks cannot act on a new item, including when a different assignment uses the same file. Resolve manifests carrying override windows against the server-time estimate at adoption, including when a request spans a boundary. Keep already crossed boundaries from reopening due to backward clock corrections. Use the latest valid windows so actual schedule and priority edits still take effect. Check the effective winner before rollover or recovery can promote an item. A definitive unavailable display response continues to stop playback.
5. **Measure completion on the media clock.** Use `ended` and actual progression near the end of the file for play-once completion. Any fallback callback must re-check the live element, its playback key, and actual completion before advancing. Suspend or recompute near-end fade timing while stalled or seeking. Cancel pending fades when a source failure or override invalidates them. Keep repeat-for-duration timing on its existing wall-clock deadline and keep known override cutoffs independent of all media events.

## Risks / Trade-offs

- Some browsers cannot seek a cached copy to the checkpoint. Treat a failed or out-of-tolerance seek as an unrecoverable attempt before showing the replacement.
- A late cache result or media event can race a queue rollover or override cutoff. Check both playback key and source generation before applying it and clean up resources if its attempt has ended.
- A single-video display can show its waiting state for the remainder of an occurrence if the file becomes unreadable. This keeps the interrupted video from playing again from the beginning while honoring the original cutoff.
- A successful seek restores media position even though buffering time may leave less time before an override ends. The cutoff takes precedence over finishing the file.

## Migration Plan

Deploy the frontend through the existing workflow. Reload long-running player tabs outside active playback to pick up the new build. Existing cached manifests and media remain compatible. Rollback uses the previous frontend release.
