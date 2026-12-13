# Spec Delta

## Purpose

Run Pixelpushr with usage-based database billing and preserve installation data and player continuity during the infrastructure transition.

## ADDED Requirements

### Requirement: DynamoDB deployment topology

The steady-state API and scheduled media cleanup SHALL persist application data in regional on-demand DynamoDB and operate without PostgreSQL or application-managed VPC networking. A fresh deployment SHALL initialize without a SQL migration step.

#### Scenario: Clean environment provisions and runs

- **WHEN** the operator provisions an empty target environment
- **THEN** owner setup, administration, player retrieval and scheduled cleanup work with DynamoDB
- **AND** the stack provisions no RDS instance, NAT gateway or associated public IPv4 allocation

### Requirement: Verified cutover for existing installations

The migration SHALL preserve durable business records, stable identifiers, active sessions and public URLs. While writes are paused, the existing player manifest path SHALL remain available and rejected writes SHALL return a retryable maintenance response. The operator SHALL verify data and playback parity before enabling writes in DynamoDB and have a rehearsed recovery path that preserves acknowledged writes.

#### Scenario: Existing installation passes verification

- **WHEN** the operator imports a consistent PostgreSQL snapshot and checks the target
- **THEN** counts, canonical record contents, relationships and sampled same-time manifests reconcile
- **AND** the existing owner, admin sessions, invite links, player URLs, and published media continue to work subject to existing expiration rules

#### Scenario: Validation fails before DynamoDB writes begin

- **WHEN** the migration or smoke test fails during the write freeze
- **THEN** the operator can resume PostgreSQL operation without losing any acknowledged writes or deleting source infrastructure

#### Scenario: An incident occurs after DynamoDB writes begin

- **WHEN** the target has accepted writes and a recovery is required
- **THEN** the recovery procedure retains those writes and keeps DynamoDB authoritative while reverting to a compatible release or repairing the serving application

### Requirement: Verified infrastructure retirement

The deployment procedure SHALL keep source resources until the agreed recovery window closes and a verified recovery point is retained. The operator SHALL confirm retired RDS, NAT and public IPv4 charges have ceased after billing data settles and compare ongoing costs at comparable traffic.

#### Scenario: Retire the dedicated database network

- **WHEN** the operator approves retirement after the recovery and dependency checks pass
- **THEN** retirement removes the legacy database, NAT gateway and associated public IPv4 allocation
- **AND** the serving stack and retained backups remain available

### Requirement: Concurrent content edits

An edit SHALL publish a complete saved state. If another content edit commits against the same revision first, the later commit SHALL fail with a retryable conflict and leave the saved state intact.

#### Scenario: Another edit saves first

- **WHEN** two content mutations start from the same revision and the first one commits
- **THEN** the second receives a conflict that asks the administrator to reload and retry
- **AND** the player can read the complete committed state
