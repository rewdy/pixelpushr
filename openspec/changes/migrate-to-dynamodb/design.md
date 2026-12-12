# Design

## Context

The operator reports one user and one display. The current single-organization app uses Drizzle directly in auth, media, playlists and displays. PostgreSQL enforces unique keys, serializes session refresh and backs multi-record changes. The player performs manifest reads every 15 seconds and heartbeats every 30 seconds. Terraform attaches the API, SQL migration and scheduled cleanup Lambdas to two private subnets, with one NAT gateway and a `db.t4g.micro` RDS instance.

## Goals / Non-Goals

**Goals**

- Fit the current installation and retain supported input sizes, saved ordering, authorization and playback behavior.
- Keep the data model, cutover and recovery small enough for one operator to run.

**Non-Goals**

- Multi-region deployment, continuous replication, automatic conflict merging or a permanent second persistence adapter.

## Decisions

### Use one on-demand table and one conditional content commit

Keep separate key prefixes for workspace identity, sessions, invitation digests, player token hashes, heartbeat state and versioned content. Use base-table keys for authoritative reads. Build repositories around domain operations so the existing route validation, schedule resolver and response contracts carry over. Use direct keyed reads and small DynamoDB transactions for owner bootstrap, unique normalized email and subject claims, invite acceptance/revocation, membership and token claims. Keep session digests, encrypted Cognito credentials, deadlines and expiry checks. Serialize refresh with a short conditional lease and fenced update on the session item. A conflicting refresh can retry, and a late refresh must never recreate a logged-out session.

Store content as immutable, versioned collections and publish through one workspace revision pointer. Split media, playlists and their ordered items, displays and their assignments/rules, tag links and retirement records into size-bounded items keyed by generation and collection. The initial implementation can rewrite affected collections and reuse untouched versions. Stage and verify all new items before a conditional pointer update. A losing write returns a shared-envelope HTTP 409 with a reload-and-retry message. Readers pin one revision, and a delayed collector deletes only unreachable drafts and old versions after in-flight reads can no longer reference them. A display token mapping is published or validated against the active display revision so a staged or deleted display cannot authorize reads. Heartbeats and session renewals use their own keys and do not contend with content edits.

This avoids a transaction per item for wholesale edits. Current routes permit 500 playlist items, 100 always-on playlist assignments and bulk operations on 100 media assets. Items and requests must fit DynamoDB size and transaction limits without reducing those API limits. Strongly consistent keyed reads provide read-after-write; DynamoDB GSIs are eventually consistent. [DynamoDB limits](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Constraints.html) · [Read consistency](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.ReadConsistency.html)

### Preserve query and cleanup behavior

| Access pattern | DynamoDB path |
| --- | --- |
| Player manifest and admin preview | Resolve the display, read its assignments and full rule fields, then hydrate the referenced ordered playlist items and ready asset metadata for one revision. Deduplicate repeated reads and preserve tie-breaking, server-time and override behavior. |
| Admin lists | Query the relevant workspace collection through all result pages, preserve normalized name and ID sort, filter literal substring and any selected tag before totals and slicing. Keep the existing page-number API and complete editor datasets. Benchmark this simple path against a seeded larger library. |
| Deletion and replacement | Derive references from the pinned workspace revision at the current scale. Recompute impact before commit and condition publication on that revision. Publish asset changes, affected playlist changes and retirement records together. Preserve S3 staging validation and record abandoned copies for cleanup if publication fails. |
| Scheduled cleanup | Query workspace cleanup metadata for due candidates, including migrated retirement rows. Recheck eligibility and conditionally claim before removing S3 objects. Keep retryable records until deletion succeeds and prevent claimed keys from becoming published. Retain the one-day staging and seven-day published-object handoffs. |
| Heartbeats | Resolve the current token and conditionally update its display health item. Preserve last-seen and health semantics. |

Use paginated Query and bounded batch reads with retry of unprocessed keys. Handle authorization and session expiry at read time. DynamoDB TTL can collect expired sessions later. Keep the scheduled worker responsible for S3 removal and confirmation. Store active media only in S3 and retain object and thumbnail keys during import.

### Remove application networking in its own phase

Add DynamoDB with point-in-time recovery and deletion protection. Give API and cleanup roles only the table and service permissions each consumes. Keep the existing Cognito pool/client, Secrets Manager session key, SES identity, S3 buckets and delivery routes. Start the new API and cleanup without VPC attachment. Default Lambda networking has connectivity to AWS services. Leave the legacy VPC and its IAM permissions available for temporary migration and rollback until retirement. Use the existing private database access path for the importer, with narrowly scoped temporary permissions. [Lambda networking](https://docs.aws.amazon.com/lambda/latest/dg/troubleshooting-networking.html)

Separate additive provisioning and traffic switching from destructive retirement. Ensure the push-to-main workflow cannot run retirement automatically. Review Terraform plans for unintended replacement of shared resources and confirm exclusive ownership of the VPC and its dependencies before deleting them. Remove the SQL migration Lambda, its deploy step/output, RDS CA bundle, DB env/secret access, legacy test services and package dependencies from steady state. Retain an isolated import artifact and restore documentation until the backup retention period ends.

## Risks / Trade-offs

- **Request fan-out** → At continuous operation, one display generates about 172,800 manifest requests and 86,400 heartbeat requests per 30 days. Measure consumed read and write units per request at current and representative larger playlist sizes, including item rounding, consistency, staging writes and retries. Optimize measured hot reads while preserving manifest refresh timing.
- **Larger workspaces** → Collection-level reads and writes trade amplification for a simpler schema. Measure both before cutover and compare latency with the source. Record the data size or traffic at which the design needs revisiting.
- **Cost uncertainty** → Use actual billed RDS compute/storage/backups, NAT hours/bytes, public IPv4 and database secret costs as the baseline. Compare estimated and actual DynamoDB request units, storage and recovery, temporary overlap and retained snapshots. Include API Gateway, Lambda, CloudWatch and media delivery in the total comparison. Use a 30-day bill or a normalized shorter observation window. Confirm AWS rates for the deployment region and compare before and after using equivalent traffic. [DynamoDB pricing](https://aws.amazon.com/dynamodb/pricing/) · [VPC pricing](https://aws.amazon.com/vpc/pricing/) · [RDS pricing](https://aws.amazon.com/rds/postgresql/pricing/)
- **Backup recovery** → Exercise restoring to a new DynamoDB table and switching the configuration. Record the measured recovery time and possible data loss for table-level recovery separately from an application rollback on the live table.

## Migration Plan

1. With operator authorization, inventory the live state, dependencies, charges and data. Agree on a short maintenance window, maximum freeze duration, recovery window, data retention and measurable cost and latency criteria. If no source database or data exists, provision the clean target and run the fresh-install smoke tests.
2. For an existing installation, rehearse on an isolated table using a restored or seeded PostgreSQL snapshot. Import organizations, users, memberships, pending invites and active sessions, assets/tags/replacements/retirement state, playlists/items, displays/health and assignments/recurrence rules. Preserve IDs, hashes, timestamps, encryption context and S3 paths. Keep the source schema version with the export. Use deterministic keys, resumable batches, a run manifest and an isolated target so retries or older rehearsal rows cannot affect the final comparison.
3. Provision the target additively. Freeze admin writes, session creation/rotation, heartbeats and cleanup against the source. Drain in-flight work, including S3 finalization. Keep the existing manifest read path live. Stage the target with writes disabled, take a consistent source snapshot, import it and compare canonical counts, record checksums and references, key claims and sampled manifests at a fixed time. Treat an expired session or invite according to its existing deadline.
4. Route through the target and run read-only checks via the existing domain while writes remain paused. Revert traffic and unfreeze PostgreSQL if parity, smoke checks or the agreed freeze deadline fails. Once ready, enable DynamoDB writes and the DynamoDB cleanup worker, then verify auth, invite, upload, replacement, playback and heartbeat on the real route. Keep only one write authority throughout.
5. Once DynamoDB accepts writes, retain it as the source of truth. Recover application failures by restoring a rehearsed DynamoDB-compatible release or fixing forward on the same table. The PostgreSQL snapshot reflects the pre-cutover state. Track errors, latency, throttling, auth and cleanup through the agreed recovery window.
6. Verify the retained restorable backup and obtain explicit retirement authorization. Disable RDS deletion protection in a reviewed phase, create or verify the final snapshot and retire the DB, SQL Lambda and unused database credentials. Detach legacy VPC consumers, allow Lambda ENIs to release, then remove the dedicated NAT, Elastic IP, routes, subnets, security groups and VPC. Run final smoke and billing checks and record remaining backup charges.

## Table key layout

The table has string keys `pk` and `sk`. Key suffixes use stable IDs or
digests. Store timestamps as UTC values, with a separate epoch-seconds field
for session TTL.

| Records | Partition key | Sort key |
| --- | --- | --- |
| Singleton workspace | `WORKSPACE` | `IDENTITY` |
| Users and unique claims | `USER#<id>`, `SUBJECT#<digest>`, `EMAIL#<digest>` | `META` |
| Memberships and invitation list | `ORG#<id>` | `MEMBER#<userId>`, `INVITE#<id>` |
| Invitation and session lookup | `INVITE#<digest>`, `SESSION#<digest>` | `META` |
| Player token and health | `PLAYER#<digest>`, `DISPLAY#<id>` | `META`, `HEALTH`, respectively |
| Content revision pointer | `ORG#<id>` | `CONTENT` |
| Versioned collection | `COLLECTION#<orgId>#<type>#<version>` | `META`, `ROW#<id>` |

Stage collection rows in batches and atomically publish the references through
the revision pointer. Within these partitions, assignments use `ROW#<displayId>#<assignmentId>` and playlist items use `ROW#<playlistId>#<itemId>`. Manifest reads query only the matching parent prefixes, then batch-get referenced assets and rules by exact key. Both reads use the pinned workspace revision and the base table. Use ordered position fields where consumers require a
saved order and page any query through its last evaluated key. The pointer
contains one version reference per collection type. Keep each row below 400 KiB and
bound batch writes to 25 items. A single pointer update publishes edits to sets
as large as the existing 500 playlist items, 100 always-on assignments and
100 selected media assets.
