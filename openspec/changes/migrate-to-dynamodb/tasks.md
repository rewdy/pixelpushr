# Tasks

## 1. Persistence foundations and identity

- [x] 1.1 Document the table keys, versioned collection layout and supported request sizes. Add typed DynamoDB configuration, a local DynamoDB service and isolated test tables. Verify fresh setup and teardown through local and CI test entry points while retaining a PostgreSQL fixture for import rehearsal.
- [x] 1.2 Move owner bootstrap, users, memberships and invitations behind keyed reads and conditional transactions. Verify concurrent bootstrap, subject and normalized-email uniqueness, invite expiry/revocation and single-use acceptance against DynamoDB.
- [x] 1.3 Move encrypted sessions to DynamoDB and preserve Cognito and local login behavior. Verify fixed expiration, lease contention and recovery, bounded refresh retries and logout racing renewal. Document session secret and TTL behavior.

## 2. Content, player and cleanup

- [x] 2.1 Implement bounded immutable content collections and conditional revision publication. Verify that a losing edit returns 409, the admin can reload and retry, and a partial staging failure publishes nothing. Exercise concurrent readers, retries and collection garbage collection.
- [x] 2.2 Port media, tags, playlists, display and schedule operations. Verify 500-item playlist saves, 100 always-on assignments, 100-asset bulk operations, sort/filter totals and complete editor datasets. Verify stale assignment edits and exact media impact confirmation during concurrent changes.
- [x] 2.3 Move manifest and heartbeat persistence to keyed access. Assert that unrelated displays, playlist items, rules and assets add no rows to the manifest read. Verify existing token and media URLs, fixed-time manifest parity, ready-only media and invalid token handling. Run unit, integration and browser coverage for normal rollover, recurring overrides, server clock compensation and offline expiry.
- [x] 2.4 Port staged replacement and media cleanup. Verify retries after a failed S3 deletion, competing publish/cleanup, preservation of media and playlist identities, and the one-day staging and seven-day published-object deadlines. Update the local cleanup and operations instructions.

## 3. AWS target and import rehearsal

- [x] 3.1 Add point-in-time recovery, deletion protection, scoped runtime roles and DynamoDB configuration. Stage the no-VPC Lambdas without removing source infrastructure. Verify Terraform format and validation and inspect clean and additive upgrade plans for shared resource replacements.
- [x] 3.2 Implement the snapshot importer and canonical verification report. Rehearse a retry from interruption, detection of missing or dangling records, and matching record hashes and manifests at fixed times using legacy fixtures. Document the isolated import and backup restore procedures.
- [x] 3.3 Implement and rehearse the maintenance guard, write drain, traffic switch and rollback using a disposable installation. Verify manifest reads during the freeze, retryable responses for blocked writes, one active cleanup writer and application rollback against the live DynamoDB table after writes resume.
- [x] 3.4 Update packaging and GitHub Actions for target deployment and separate retirement approval. Verify the steady-state artifact and workflow have no SQL migration invocation and a routine deploy cannot remove the source. Run lint, typecheck, build, unit, integration and browser suites with DynamoDB.
- [ ] 3.5 Measure request units and latency for the current one-display workload and larger saved playlists/libraries. Record projections with regional rates and a clear estimate of overlap and retained backups. With authorized billing access, record the actual inventory and baseline and agree on freeze, recovery and acceptance thresholds before live cutover.

## 4. Authorized production cutover and retirement

- [ ] 4.1 Under explicit deployment authorization, deploy the target additively. For an existing source, pause writes and cleanup, import the consistent snapshot, reconcile counts, checksums, identities and references, then verify the public route before resuming writes. For a clean environment, verify first-owner setup. In both cases smoke-test Cognito, invites, upload, playlist edits, display playback, heartbeats and cleanup. Record evidence separately from the existing platform task 7.2.
- [ ] 4.2 During the agreed recovery window verify the serving stack, backups and app rollback. Obtain explicit retirement authorization, verify the final RDS backup and dependency inventory, and review the retirement plan. Remove the legacy RDS and SQL migration infrastructure, NAT, Elastic IP and dedicated network. Verify no shared resources are destroyed and repeat production smoke tests.
- [ ] 4.3 Remove remaining steady-state PostgreSQL configuration and dependencies, retaining the isolated restore/import artifact for the agreed period. Verify a clean DynamoDB-only setup following the updated README and operations guide. After billing settles, confirm the retired line items stop accruing and compare actual ongoing costs at equivalent traffic.
