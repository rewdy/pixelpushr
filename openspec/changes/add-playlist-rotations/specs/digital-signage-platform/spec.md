## ADDED Requirements

### Requirement: Rotate playlists on a display

An administrator SHALL be able to save an ordered rotation of two or more distinct playlists on one display with a first local start and a positive whole number of weeks per playlist. The rotation SHALL cycle in order from the first start and contribute one playlist at a time to the normal queue alongside existing Always-on and active Append playlists.

#### Scenario: Rotate three weekly playlists
- **WHEN** a Monday rotation lists Bios 1, Bios 2 and Bios 3 with one week per playlist
- **THEN** those playlists take successive full local weeks in order and the fourth week begins Bios 1 again

#### Scenario: Preview draft handoffs
- **WHEN** an administrator configures or reorders a rotation
- **THEN** the editor previews the next handoffs with playlist names, local boundaries and the workspace timezone before publishing

#### Scenario: Resolve an override during a rotation
- **WHEN** an Override starts and ends during a rotation
- **THEN** Override playback retains its exact boundaries and normal playback resumes with the rotation member effective at expiration

#### Scenario: Edit an existing rotation
- **WHEN** an administrator updates the order or cadence
- **THEN** the rotation updates atomically and the preview shows the effect of using the saved or newly chosen anchor before publishing

#### Scenario: Preserve local handoffs across daylight saving time
- **WHEN** the offset changes during a rotation
- **THEN** the next handoff uses the configured local weekday and time in the organization timezone
