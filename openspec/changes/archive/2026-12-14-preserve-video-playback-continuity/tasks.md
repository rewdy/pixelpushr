# Tasks

## 1. Keep active media and queue identity stable

- [x] 1.1 Pin a started video layer to its source across failed and recovered manifest requests and across incoming-layer promotion. Add a Chromium regression that alternates healthy and failed manifest responses during play-once playback, checks the video element and source stay stable, and verifies playback time increases and the override expires while offline. Verify cached startup still works.
- [x] 1.2 Defer same-winner override content edits to rollover and reconcile fresh and delayed manifests against effective server-time boundaries. Add queue unit tests for same-winner edits, rollover, a late pre-boundary response, and backward clock correction. Verify in Chromium that an override video continues through a same-winner refresh and still cuts for a real winner change.

## 2. Recover from media failures without replay

- [x] 2.1 Track confirmed playback positions and implement one bounded, concealed seek to the same cached file after a source error or prolonged stall. Verify in Chromium that the first presented frame after recovery is at the checkpoint within seek precision, that actual playback resumes, and that the repeat-for-duration deadline stays fixed.
- [x] 2.2 Route failed recovery to the next eligible item or the waiting state and cancel stale recovery on an override cut. Verify missing cache and unseekable cache paths, including a single-video queue that stays out of a replay loop across polls and retry intervals, recovery to new content, and a late recovery result that cannot displace an expired override. Update the operator walkthrough to describe continuity, recovery, and the waiting behavior.
- [x] 2.3 Gate play-once completion and near-end crossfades on actual media progress. Verify in Chromium that a stall across the original completion estimate causes neither premature advancement nor an early loop, and that real completion and intentional repeat still advance as configured.

## 3. Verify the playback flow

- [x] 3.1 Run `bun run check`, `bun run typecheck`, `bun run build`, and `bun run test:unit`. Run the integration and browser suites with the documented local services and verify manifest compatibility, offline expiry, startup, and crossfades.
- [x] 3.2 Run a five-minute play-once override with a five-minute fixture on Chromium. Alternate manifest failures and successes after playback starts, verify that the same video advances through the window without replaying earlier footage, and verify that normal playback resumes at the scheduled cutoff.
