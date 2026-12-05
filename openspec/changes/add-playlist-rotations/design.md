## Context

Normal playback combines Always-on and active Append assignments. Independent weekly rules can imitate a rotation, but editors have to update their offsets and cadence individually.

## Goals / Non-Goals

Manage one sequence as a unit and reuse normal queue rollover. This proposal covers equal-length whole-week slots and leaves existing assignments in place.

## Decisions

- Store a display-scoped rotation with its ordered members, first local anchor and slot length. Apply create, reorder and timing edits atomically with version checks.
- Resolve the current member on the server using elapsed local calendar weeks since the anchor and modulo the member count. Convert exact local slot boundaries through the existing timezone policy.
- Include the member after Always-on and ordinary Append assignments, with deterministic ordering across rotations. An empty member still owns its slot and contributes zero slides.
- Share the resolver with unsaved handoff previews and saved display previews. Preserve existing Override precedence and normal queue rollover. Expose references in playlist deletion impact handling to prevent dangling members.

## Risks / Trade-offs

Changing order or cadence can immediately change the effective member because the calculation uses the anchor. Show the current and upcoming members in the draft preview so the operator can shift the anchor deliberately.
