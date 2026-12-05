## Context

Add and Edit share recurrence inputs and the API already resolves calendar occurrences. The display preview currently reads saved settings at a chosen instant.

## Goals / Non-Goals

Explain starts, duration and repetition in both forms, then preview the unsaved rule. Keep existing save and playback semantics.

## Decisions

- Default the weekly weekday when selecting Weekly or supplying the first start to a weekly draft with no selections. Preserve explicit and saved selections.
- Send valid drafts to an authenticated, display-scoped preview endpoint after a short debounce. Reuse recurrence validation and expansion, with the saved timezone as the edit anchor and the organization timezone for evaluation.
- Look up to 90 days ahead from the later of now and the first start. Show up to three resolved windows. Check strict overlap so windows sharing a boundary are allowed. Compare enabled Append assignments by name and exclude the assignment being edited.
- Keep expiry and one-time Activate now controls available. An explicit first start is needed for draft preview.

## Risks / Trade-offs

Overlap notices cover the stated preview period. Network errors stay in the preview panel and saving can still run through normal validation.
