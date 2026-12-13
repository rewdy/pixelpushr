# Proposal

## Why

The production Terraform defines a PostgreSQL RDS instance, a NAT gateway and an Elastic IP to support VPC-attached Lambdas. These create recurring charges even during periods of light usage. Move application data to on-demand DynamoDB and remove the dedicated database network so database charges track usage more closely.

The repository's AWS verification task is still open. The operator reports one user and one display. Confirm the live inventory and billing before scheduling the migration and estimating savings.

## What Changes

- Replace PostgreSQL runtime persistence with regional on-demand DynamoDB for administration, player data and scheduled media cleanup.
- Support both clean deployment and migration of an existing installation. Rehearse a short write freeze with player reads available and retain a verified rollback point before accepting DynamoDB writes.
- Run the API and cleanup Lambda without the application VPC attachment. Retire RDS, NAT, the public IPv4 allocation and dedicated networking after cutover verification.
- Update Terraform, CI, Lambda packaging, local development and operator documentation. Measure expected and observed spend at comparable traffic levels.
- Allow one content edit to commit at a time. Return a retryable conflict if another edit wins.
- Preserve API contracts, Cognito identities, player URLs, media URLs and playback semantics. Keep CloudFront, API Gateway, S3, Cognito and SES in the target architecture.

## Capabilities

### New Capabilities

- `dynamodb-persistence` defines the operating topology, cutover guarantees, recovery and cost verification.

### Modified Capabilities

None. The existing digital signage requirements continue to apply.

## Impact

The changes span Hono persistence, auth and cleanup, the Compose/test harness, Terraform and production deployment workflows. An existing installation requires operator agreement on the write freeze, recovery window and retirement of billable resources. The savings estimate depends on account usage, player polling, read fan-out and backup retention.
