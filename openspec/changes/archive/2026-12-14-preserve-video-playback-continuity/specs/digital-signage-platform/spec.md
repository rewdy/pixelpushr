# Spec Delta

## ADDED Requirements

### Requirement: Public player video playback continuity

Once a video starts playing, the public player SHALL preserve its playback position across manifest refreshes, temporary service or network failures, and connectivity recovery. Queue edits SHALL take effect at rollover while the same queue assignment remains effective, including edits under the same winning override. Following an actual media failure, the player SHALL resume the same media at its last confirmed playback position when possible. If it cannot resume there, the player SHALL skip to another eligible item or wait for a playable queue or schedule change without starting the failed item over. Intentional repeat playback and queue rollover SHALL continue to follow their configured rules. Override activation, expiration, and winner changes SHALL remain authoritative during buffering and recovery.

#### Scenario: Manifest requests fail and recover during play-once playback
- **WHEN** repeated manifest failures and recoveries occur during a play-once video whose current media remains playable
- **THEN** the video continues from its current position without reloading or returning to its first frame
- **AND** a known override still ends at its scheduled time, including while the service is unreachable

#### Scenario: Content changes within the winning override
- **WHEN** a refresh edits or replaces the playing video or other content in the same winning override queue
- **THEN** the current playback continues and the player adopts the edited queue at rollover while that override remains effective

#### Scenario: Source fails after playback begins
- **WHEN** the current video source fails and a playable cached copy of the same file is available
- **THEN** the player resumes from the last confirmed position without showing earlier footage or resetting a repeat-for-duration deadline

#### Scenario: Interrupted video cannot resume
- **WHEN** the current video fails and its recovery cannot reach the last confirmed position within the allowed recovery time
- **THEN** the player advances to other eligible content or waits when none is available
- **AND** repeated refreshes or retry timers do not replay the failed item from the beginning in the same effective queue

#### Scenario: Play-once video buffers near its expected end
- **WHEN** playback stops progressing before a play-once video finishes
- **THEN** the player waits for actual playback progress or handles a bounded media failure
- **AND** elapsed wall-clock time alone does not trigger completion, a crossfade to the next item, or an early queue loop

#### Scenario: Override changes during media recovery
- **WHEN** an override starts, ends, or loses priority while a video is recovering
- **THEN** the player cuts to the newly effective queue at the authoritative boundary and discards any pending result from the interrupted video

#### Scenario: A refresh spans an override boundary
- **WHEN** a manifest response reflects an earlier instant and arrives after a known override boundary has taken effect
- **THEN** the player honors the effective queue at adoption time without reverting playback to the pre-boundary queue

#### Scenario: An intentional loop reaches its boundary
- **WHEN** a repeat-for-duration video reaches the file's end within its configured duration, or a completed play-once video is selected again by normal queue rollover
- **THEN** the player can start that next pass from the beginning under the existing playback rules
