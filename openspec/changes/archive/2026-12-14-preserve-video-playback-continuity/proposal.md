# Proposal

## Why

A failed schedule-manifest request can switch a playing video to its cached copy. The next successful request can switch it back. Both source changes restart the video, even in Play once mode, while the override still ends at its scheduled cutoff. Two simulated failures and recoveries reproduced four restarts in Chromium.

## What Changes

- Keep a video playing on its selected source throughout the current playback attempt when schedule requests fail or recover. Apply refreshed queue contents at rollover while the same override remains in effect.
- If the video source itself fails after playback begins, resume the same file from the last confirmed playback position when possible. If recovery fails, skip to other eligible content or wait without replaying the interrupted attempt from the beginning.
- Use the video's actual progress to determine play-once completion. Keep intentional repeat playback, queue rollover, offline startup, and exact-time override cutovers.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `digital-signage-platform` gains an explicit video continuity and recovery requirement for the public player.

## Impact

The public player's media layers, queue reconciliation, completion timing, diagnostics, and browser regression tests are affected. The change uses existing manifests and cached media and requires no API, database, or infrastructure changes.
