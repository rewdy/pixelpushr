# Clarify recurrence setup

## Why

The Weekdays field looks like a choice of playback days. Each selected day actually starts another copy of the full window, so a week-long schedule can accidentally overlap itself and other playlists.

## What Changes

- Label the first window and the days that start new windows explicitly.
- Default a new weekly rule to the first start's weekday and show a live summary and draft windows.
- Flag overlapping windows before saving and identify overlapping saved Append playlists.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `digital-signage-platform` gains a draft recurrence preview in the assignment forms.

## Impact

Display assignment drawers and an authenticated read-only preview operation. Existing recurrence and player behavior use the same rules.
