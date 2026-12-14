# pixelpushr

Open-source digital signage with an administrator console and a public browser player. The production build is under `apps/`; the approved static visual study remains under `prototype/`.

## Local development

Requires Bun 1.3+ and Docker. Run `bun install` and
`docker compose up -d dynamodb mailpit floci`. Copy `apps/api/.env.example` to
`apps/api/.env`, then initialize DynamoDB and the local S3-compatible bucket.

```sh
bun run --filter '@pixelpushr/api' db:dynamo:init
bun run --filter '@pixelpushr/api' storage:init
bun run dev
```

The admin and player SPA is at `http://127.0.0.1:5173`, API health at
`http://127.0.0.1:3000/health`, and captured invitations at
`http://127.0.0.1:8025`. Use `bun run dev:web` or `bun run dev:api` to start
them separately. For disk-backed development media, set `MEDIA_STORAGE=local`
and `LOCAL_MEDIA_DIR=../../.local-media` and skip `storage:init`.

For legacy PostgreSQL development or migration rehearsal, start the
`postgres` service, configure `DATABASE_URL`, leave `DYNAMODB_TABLE_NAME`
unset, and run `bun run --filter '@pixelpushr/api' db:migrate`.

## Full local check

From the repository root, install dependencies and Playwright Chromium once, then start the local services and initialize the media bucket:

```sh
bun install
bunx playwright install chromium
docker compose up -d
bun run --filter '@pixelpushr/api' storage:init
```

Run every check explicitly:

```sh
bun run check
bun run typecheck
bun run build
bun run test:unit
bun run test:integration
bun run test:browser
```

`check`, `typecheck`, `build`, and unit tests do not need Docker. Integration and browser tests use DynamoDB, PostgreSQL and Floci; the browser flow also uses Mailpit. Test defaults are defined in `tests/config.ts` and match `compose.yaml`, so no environment variables or running app servers are required. Integration and browser tests create and migrate disposable databases; Playwright starts the web server and the real-flow test starts its own API. Stop any existing `bun run dev:web` or `bun run dev` process before browser tests so Playwright can use port 5173 with its test API proxy. Run `storage:init` after creating or resetting the Floci volume. To target different test services, override `TEST_DATABASE_ADMIN_URL` and/or `TEST_S3_ENDPOINT`. Use the explicit test scripts rather than `bun test`, which does not run Playwright correctly. The player route is `/player/:token` and needs no admin login.

## Operations and AWS deployment

See [docs/operations.md](docs/operations.md) for the browser-window MVP walkthrough, playback and media behavior, and the GitHub Actions and manual deployment steps. Production settings for `pixelpushr.app` are committed in [tf/main.tf](tf/main.tf) and passed to the reusable `tf/modules/platform/` module. The module defines the production DynamoDB, Lambda, S3, Cognito, and CloudFront resources. Review production infrastructure changes as Terraform diffs and deploy them through the regular GitHub Actions workflow.

For contributors: [architecture and product decisions](docs/architecture.md), [approved UI direction](docs/design-system.md), and [TypeScript conventions](docs/conventions.md). The latest archived [UI navigation and previews change](openspec/changes/archive/2026-09-29-refine-ui-navigation-and-previews/tasks.md) records the completed refinement; the active [platform change](openspec/changes/build-digital-signage-platform/tasks.md) still tracks live AWS verification.
