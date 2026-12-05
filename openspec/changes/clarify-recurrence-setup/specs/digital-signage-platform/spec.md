## ADDED Requirements

### Requirement: Understand a draft schedule before saving

Scheduled Append and Override create and edit forms SHALL identify the first window and distinguish weekly occurrence starts from playback days. A new weekly selection SHALL default to the weekday of the first start when available. Editing a saved weekly rule SHALL show its saved selections.

#### Scenario: A full-week playlist repeats on Mondays
- **WHEN** an administrator enters a Monday start and following Monday end and selects weekly repetition every three weeks
- **THEN** Monday is the default start weekday and the summary describes the seven-day window and three-week repeat

#### Scenario: Read a draft preview
- **WHEN** an authenticated administrator enters a valid draft window
- **THEN** the form previews up to three current or upcoming resolved windows using the server's scheduling rules and indicates the bounded review period without writing assignments

#### Scenario: Spot overlapping windows
- **WHEN** the draft's occurrences overlap or an Append draft overlaps another enabled saved Append on the display in the preview period
- **THEN** the form warns before saving, identifies matching saved playlists and an overlap window, and allows intentional overlaps

#### Scenario: Edit an existing assignment
- **WHEN** the administrator previews an edit
- **THEN** its earlier saved version is excluded from overlap comparisons and preview uses the stored schedule timezone and workspace timezone as production does
