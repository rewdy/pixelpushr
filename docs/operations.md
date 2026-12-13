# Operating pixelpushr

## Local browser-window walkthrough

Install Bun 1.3+ and Docker, then follow the [local development commands](../README.md). Copy `apps/api/.env.example` to `apps/api/.env`, initialize the DynamoDB table and Floci bucket, and start `bun run dev`. Open `http://127.0.0.1:5173` in a desktop browser. Register the first account (email confirmation is required with Cognito, but not local auth), then create the single organization. This first account becomes the owner. The timezone selector starts with the browser's zone; search by city, IANA identifier, or UTC offset and choose a result. The displayed **Current UTC offset** can change with daylight saving time, so use the zone identifier—not today's offset—when planning future schedules. The owner can change the zone later in **Workspace settings**; other administrators can view it but not edit it. The selected zone affects schedules only after **Create workspace** or **Save changes**.

To invite another administrator, open **People & access**, choose **Create invitation**, and enter their email address. The link appears as soon as the invitation is saved. Use **Copy link** before leaving or reloading the page. Choose **Send email** if you also want Pixelpushr to email the same link. **Email submitted** means the mail provider accepted the send request. If email could not be confirmed, the link is still available to share directly. In local development, check Mailpit at `http://127.0.0.1:8025` for submitted emails. The recipient must sign in with the invited email address and can redeem the link once within seven days. Recipients creating a new Cognito account must also complete the separate account email-confirmation step.

If you lose a pending invitation link or need to invalidate it, select **Revoke** next to that invitation and confirm. The old link stops working immediately. Use **Create invitation** to issue a new link for the same email address.

On **Media**, select several images and videos with **Upload media**, or drop files anywhere on the Media page. The upload queue shows each file as queued, uploading, ready, or failed, with a reason for failures. Up to two files upload at once; a failed or unsupported file does not stop the others. These are status labels, not byte-level progress. The status list is page-local and clears when you leave Media; completed assets remain in the library. Then create or open a playlist on **Playlists**. Choose **Add media** to open the searchable thumbnail panel (a drawer on smaller screens); each **+** appends a new draft item, including when that asset is already in the playlist. Use item checkboxes to delete several items or apply one duration to selected images and repeat-for-duration videos; **Deselect all** clears the checkboxes without changing the draft. Play-once videos are not changed by bulk duration. Images use a duration. Videos can play once or repeat for a duration. **Play audio** defaults to on for each video item, including existing items. Clear it to mute that copy of the video. Reorder with the arrow buttons. All these edits remain local until **Save playlist**. **Show preview** plays the current unsaved draft in a compact loop; it is not a synchronized view of any running display and does not publish edits.

Reusable tags are case-insensitive; both the library and **Add media** picker match any selected tag, narrowed further by name search. Replacing a ready image or video accepts only the same kind, publishes after validation, and keeps its name, tags, playlist uses, order, and timing. A failed replacement leaves the current file playable. A replacement video remains ready if its still-frame poster cannot be created. Before deleting media used by saved playlists, the confirmation lists each affected playlist and item count. Confirming removes those item instances permanently; it does not unassign playlists from displays. If uses change while the dialog is open, deletion stops and the dialog refreshes for another review.

In the Media library, click an asset name or its **Edit** row action to open the side drawer. Save its name or tags there, or replace a ready file with one of the same kind. **Delete** remains in the row and opens the single-asset impact review. Select individual row checkboxes or **Select all visible** to work with the current filtered listing; changing the search or tag filter clears the selection. At most 100 assets can be selected in one operation. **Add tags** adds each entered tag to every selected asset while retaining each asset's existing tags. For example, adding “Campaign” to an asset tagged “Summer” and another tagged “Weekly” leaves them tagged “Summer, Campaign” and “Weekly, Campaign,” respectively. A tag limit or inaccessible asset rejects the entire batch.

**Delete selected** opens one review naming every selected asset and the saved playlist item count for each affected playlist. Confirming removes all selected assets and only their saved playlist item instances in one transaction; unrelated items retain their position and display assignments stay in place. If an asset or saved use changes after the review, deletion stops and refreshes the impact for another confirmation. Every deleted published file and poster remains available for the seven-day player handoff described below.

The Media, Playlists, and Displays administration lists show 25 records per page. Their authenticated API routes (`GET /admin/media`, `GET /admin/playlists`, and `GET /admin/displays`) accept optional `page` and `pageSize` query parameters. Either parameter opts in to paging: `page` defaults to 1, `pageSize` defaults to 25 and is capped at 100. Both must be positive whole numbers. For example, `GET /admin/media?page=2&pageSize=25&search=Lobby` returns `{ "assets": [...], "page": 2, "pageSize": 25, "total": N }`, with `total` counting all organization assets whose names contain “Lobby” before paging. `tags=ID1,ID2` matches either tag and combines with name search. Playlist and display responses use `playlists` and `displays` instead of `assets` with the same paging metadata. Requests without `page` or `pageSize` continue to return the complete array without paging metadata for editor and Overview consumers.

Register a display on **Displays**, open **Assign playlists**, then choose **Add playlist**. In the drawer, select a playlist and **Always-on** to append it after existing always-on playlists. For a timed assignment, choose **Scheduled**, then **Append** to add it to the normal queue with a start, end, and optional daily, weekly, or monthly repeat, or **Override** to displace normal playback with a start or **Activate now**, explicit expiration, and priority. Times use the workspace timezone. For a weekly rule, each day under **Start a new window on** opens another copy of the full window. For a Monday-to-Monday playlist, select Monday only. The draft summary shows the cadence, upcoming windows, and overlapping Append assignments before saving. The display page lists every assignment with its mode and timing; use the remove action on its row, or reorder always-on rows and save their order. **Preview effective queue** checks a chosen local time without publishing anything. Copy the public player URL and open it in a separate browser window. The player needs no sign-in and starts automatically. Use `d` on the player keyboard to view diagnostics, then `d` or Escape to close. The panel shows the last successful manifest fetch, the current slide, thumbnails for loaded and pending queues, and known Append and Override windows in the workspace timezone. **Check for updates** fetches the manifest again while preserving normal rollover rules. A heartbeat updates the display's last-seen timestamp in the console.

**Overview** shows a **Simulated preview** for each registered display. It loops the currently resolved public manifest locally, using still frames for videos to limit playback work; it is not synchronized with the physical player and never sends a heartbeat. Cards refresh while visible about every 30 seconds and at known override transition times, then pause offscreen or when the tab is hidden. An empty or unavailable preview does not mean the device is offline. **Device last seen** and **Device-reported health** below each preview come from actual player heartbeats and are separate from simulation activity. Use **Manage display** to change assignments. Scheduling and overrides are managed per display, not from separate sidebar pages.

## Scheduling and override semantics

Always-active playlists appear first in the normal queue, in their configured order. All currently active additive schedules follow in schedule position order. Their items cycle as one combined queue. Normal manifest changes wait until the existing queue finishes; an empty player starts a newly assigned queue immediately. The player polls every 15 seconds by default and fetches again when the page becomes visible or connectivity returns. Schedule changes use fresh manifests without a full page reload. Reload the player after deploying a new frontend build to pick up the new application code. A new schedule may therefore be observed up to one polling interval after its boundary, then begins at queue rollover.

Schedule entry uses local date and time in the organization's IANA timezone. One-time windows include their start and exclude their end. In **Add playlist**, choose Scheduled, then Append or Override, and select **Repeat**: one-time, daily, weekly, or monthly. Set the repeat interval; weekly schedules require one or more weekdays, while monthly schedules use either a numbered date (1–31) or an ordinal weekday (first through fifth, or last). Months missing a numbered date, such as February 31, are skipped; a fifth weekday is skipped when absent. Optionally set a **Last occurrence date**, inclusive of starts on that date even if their window ends later. For three campaigns that rotate one per week, make three seven-day windows starting on consecutive weeks, each repeating every 3 weeks. The first always-on branding playlist remains active alongside each campaign. The **Preview effective queue** control shows the normal queue or winning Override for a chosen local time. Use **Edit** on an assigned Append or Override playlist to change its window, recurrence, or Override priority without changing its playlist or mode. The form uses the assignment's saved timezone even if the organization setting has since changed; fields you leave untouched retain their exact saved values, including seconds from **Activate now**. **Save settings** is disabled when nothing has changed, and **Cancel** makes no write. If another administrator changes the assignment first, the save reports a conflict; close the form, reload the assignment, review the latest values, and retry. After a successful edit, the assignment summary and schedule preview refresh, and returning to **Overview** fetches the latest simulation. Changing the organization timezone preserves each recurring window's entered wall-clock date/time in the new zone; one-time windows remain fixed absolute instants. Ambiguous fall-back times use Temporal's default earlier-offset interpretation, and nonexistent spring-forward times shift forward.

An override has an explicit start, expiration, and priority. Repeating Overrides require a first start/end and cannot use **Activate now**; selecting a repeat disables that option. While active, only the highest-priority override playlist plays; ties resolve deterministically by assignment ID. Start, end, and winner changes interrupt the current item immediately. **Activate now** is one-time only: it uses the server's current time as the start but still requires an explicit expiration. The next player manifest activates it. The manifest carries absolute transitions and server time so the browser can compensate for clock drift. Clock synchronization on the player device is still recommended. The player receives a rolling 14-day set of future Override windows plus any currently active window's full known end. Offline, it honors only the fetched occurrences; later repeats require an online refresh. A long cached Override still ends at its known time even when the device is offline.

Within a stable normal or override queue, the public player crossfades to the next item over the final 500 ms of an image or repeat-for-duration video's configured time. This overlap counts within that duration, so a 10-second item still advances at 10 seconds; repeat-video loops inside its duration do not trigger a fade. A play-once video fades during its final 500 ms when its remaining time is known. If duration is unavailable or the next asset cannot be prepared, the player makes a direct cut or skips the unavailable item rather than extending playback or leaving a stale overlay. Override start, expiration, and winner changes never fade: they cut at the server-adjusted effective time, including during an item fade or while offline with a cached override window.

## Media and offline behavior

Accepted MIME types are JPEG, PNG, WebP, GIF, MP4, and WebM. The API checks file signatures, upload size, and basic browser preview metadata before publishing. It does not transcode or deeply inspect video codecs. An H.264 MP4 fixture is covered by the Chromium browser tests. Validate audio codecs on the playback device. If the browser blocks autoplay with sound, the player continues muted and shows the reason in diagnostics. Configure unattended kiosks to allow audible autoplay for the signage origin. See [Chrome autoplay policy](https://developer.chrome.com/blog/autoplay). Verify other codecs on the actual playback browser and hardware. GIFs display as the browser animates them and advance at the configured image duration. Defaults are 20 MB per image and 500 MB per video, configurable through API environment variables.

After a video becomes ready, the browser attempts to capture an early frame and upload a JPEG poster through the authenticated API. The poster is limited to 1 MB. If extraction or upload fails, the video stays ready and the media library and playlist editor show a video fallback icon; older videos without posters behave the same way. To retry with the current UI, upload the video again. The API also accepts a JPEG poster for an existing ready video at `PUT /admin/media/:id/thumbnail` for a future dedicated retry control; pass the current asset's `contentVersion` as the `x-media-version` header so a late poster cannot attach to a replacement. Local development stores posters in Floci beside the original video (or in `.local-media` with local storage); Mailpit is only for invitation email. To check the full local path, start Compose and `storage:init` as in the README, upload a playable MP4, and confirm its still image appears in the Media library. A failed poster should not prevent adding that video to a playlist.

The reference player is a current desktop Chromium browser, tested with Playwright in a separate browser window. The Raspberry Pi Zero W is a future hardware target, not yet performance- or codec-validated. The player keeps the last valid manifest in local storage and prefetches normal and override media into browser Cache Storage. At startup, a white spinner stays on the dark screen while the player prepares the currently effective queue. Images decode and videos buffer enough to begin playback. If an asset fails or exceeds the startup wait, the player starts with the available items in order. If none are playable, the player waits and retries automatically. A failed refresh leaves current playback running; on reload during an outage, cached media can play if the browser retained it. Known override expiration still returns to the cached normal queue offline. Browser storage is best-effort and may be evicted; do not treat it as durable emergency delivery. Each item with an advertised `Content-Length` above 500 MB is skipped by the prefetcher. For deployments, test the actual kiosk browser's cache quota, autoplay behavior, network recovery, and sleep settings.

When media is replaced or deleted, the old published object and poster remain available for seven days so recently issued player manifests can finish their normal queue handoff. This is not indefinite offline retention. A replacement first uploads to a temporary key; the server validates and copies it to a separate, non-writable public key before publication, so reusing the original upload URL cannot change what players see. The scheduled AWS media-cleanup Lambda runs daily; locally, run `bun run --filter '@pixelpushr/api' media:cleanup` with the same API environment settings. Cleanup expires abandoned and successful temporary uploads and failed final copies after one day. Run it again after a failure; it is safe to retry. The versioned S3 media bucket expires noncurrent versions eight days after they become noncurrent, so underlying versions do not accumulate indefinitely after a key is retired.

## AWS deployment

The Terraform root is `tf/`, with infrastructure in `tf/modules/platform/`. It creates two private and two public subnets across two availability zones, a single NAT gateway, private RDS PostgreSQL with an RDS-managed master secret, an HTTP API backed by Hono Lambda, S3 buckets for the SPA and media, one CloudFront distribution routing `/api/*` and `/media/*`, a Cognito user pool, SES sender identity, and CloudWatch log groups. Private Lambda access to Cognito, SES, S3, Secrets Manager, and public key discovery goes through NAT. A single NAT is economical for the MVP but is not highly available across availability zones. RDS and the NAT gateway incur ongoing charges even when idle.

Production configuration lives in [tf/main.tf](../tf/main.tf). The site is `https://pixelpushr.app` in `us-east-1`, with `invites@pixelpushr.app` as the invitation sender. The domain must already delegate to its public Route 53 zone. Terraform requests the ACM certificate in **us-east-1**, creates the DNS validation record in that zone, and waits up to 30 minutes during apply for ACM to issue it before creating CloudFront.

Terraform creates an SES domain identity and publishes its three Easy DKIM CNAME records in Route 53. In SES in **us-east-1**, confirm the domain is verified and DKIM is successful before testing invitations. Request transactional production access in that region so SES can deliver to unverified recipients. AWS reviews that request separately from Terraform. The From address can send through the verified domain without an inbox.

Set `initial_owner_email` in [tf/main.tf](../tf/main.tf) to the mailbox that should claim a new workspace. Register with that address, complete Cognito email confirmation, sign in, and select **Create workspace**. The API checks the signed-in account's current verified email before granting ownership. Changing this setting after setup does not transfer ownership.

The backend in [tf/versions.tf](../tf/versions.tf) stores state at `s3://drewmey--devops-tf-state/pixelpushr/production.tfstate`. It is configured for `us-east-1` and AWS account `390847857761`. Both roles need access to the adjacent `pixelpushr/production.tfstate.tflock` object for locking. The plan role reads state and the deploy role also writes it. For local formatting and validation without AWS access, use `terraform -chdir=tf fmt -check -recursive`, `terraform -chdir=tf init -backend=false`, and `terraform -chdir=tf validate`.

### GitHub Actions

Pull requests and pushes to `main` run lint, type checking, production builds, Lambda packaging, Terraform validation, and all three test suites. A same-repository PR also runs Terraform plan using the `pixelpushr-github-plan` OIDC role with read-only infrastructure and state permissions. Its trust policy uses the repository's `pull_request` subject. Fork PRs run the verification job without AWS credentials.

A passing push to `main` deploys through the GitHub `production` environment using the `pixelpushr-github-deploy` OIDC role. Its trust policy uses the repository's `environment:production` subject. Restrict the environment to `main`. Before applying a plan, the deploy job checks that the required session encryption secret has an active version. The deploy role needs `secretsmanager:DescribeSecret` on that secret. After applying the plan and running the migration Lambda, the job verifies API health before publishing the SPA. It checks the site and API again after invalidating the CloudFront HTML entry. The operator still needs to complete the browser walkthrough for the first deployment.

After GitHub Actions reports a successful deployment, open the production site
and follow the browser-window walkthrough. The API returns HTTP 503 from
`/api/health` when the serving database is unavailable. CloudWatch receives
structured request and dependency errors. CloudFront disables API caching and
caches media for up to a day.

### Administrator sessions

Signing in creates a seven-day session that survives closing and reopening the browser. The API renews short-lived Cognito access credentials as administrators use the console. Renewal preserves the original sign-in deadline. Signing out revokes the application session and attempts to revoke the Cognito refresh credential. A Cognito-side account change or token revocation outside of pixelpushr can take up to the remaining 15-minute access credential lifetime to be observed during ordinary console use. The API checks workspace membership on every admin request and requires the current verified email for Cognito invitation redemption.

Before deploying the session change, provision a Secrets Manager secret named `pixelpushr-production-us-east-1/session-encryption` in the production account and region. Set its string value to a random 32-byte key encoded as 64 hexadecimal characters using your normal secret-management workflow. The API and cleanup Lambda load the key at startup and the key value stays out of Terraform state. Deploy the database migration, API, and web build as a coordinated release. Existing users sign in again once. If replacing the encryption key, invalidate the existing application sessions and restart the Lambda execution environments with the new value. In Cognito-backed local development, set `SESSION_ENCRYPTION_KEY` directly in the API environment. The local identity provider needs no session encryption key.

Use the configured `PUBLIC_WEB_URL` origin to access the console. The API checks this origin on write requests and sends the session credential in a host-only, HTTP-only cookie with SameSite=Lax and Secure on HTTPS. The CloudFront API behavior uses the all-viewer-except-host origin request policy, which forwards cookies and the Origin header. API caching is disabled and private responses also specify `Cache-Control: no-store`. The scheduled cleanup and the local `media:cleanup` command remove expired session rows. When verifying a deployed release, check sign-in, automatic renewal after the Cognito access credential expires, logout, and the original session deadline through the CloudFront origin.

Cognito applies its authentication and confirmation quotas and the app client suppresses login user-existence errors. Once the workspace exists, the registration API requires an active invitation for the supplied address. These checks do not provide an application-level rate limit on login, registration or confirmation. The Cognito client permits self-sign-up for the app-owned registration flow, so direct provider calls are subject to Cognito's controls. Console access still requires a registered application user and current workspace membership.

### DynamoDB session settings

The DynamoDB auth routes use the existing session-encryption key and digest
encryption context. Keep the same key when moving active sessions. A session's
original expiration remains authoritative through refresh and import. In the
DynamoDB deployment, enable TTL on the `ttl` attribute to collect expired rows.
The API verifies expiration when it reads the session, so access expires even
while an expired row is waiting for TTL cleanup. A conditional refresh lease
prevents competing requests from publishing different provider credentials.

### PostgreSQL to DynamoDB cutover

The production phase is tracked in Terraform state. All production applies
run through GitHub Actions. After merging the migration PR, use
**CI and deploy → Run workflow → main → stage-dynamodb** to provision the
staging resources. This operation keeps PostgreSQL serving and checks that
the plan leaves the API and cleanup routes in place. Set the GitHub
repository variable `PIXELPUSHR_DATABASE_PHASE` to `stage` after staging
succeeds so routine deployments use the deployed phase.

Routine deployments reject deletions, replacements and database phase changes.
The `import-dynamodb` operation enters maintenance, waits out the legacy
API and cleanup invocation timeouts, and verifies the import. Both databases
stay read-only afterward, with player traffic on PostgreSQL. Use
`resume-postgres` to abort or end the maintenance window. Run these operations
from `main` only, during a scheduled maintenance window. Traffic switching,
write enablement and rollback are separate GitHub workflow operations.
Restore and retirement require follow-up workflow operations.

| Phase      | API and cleanup target                                                              | PostgreSQL and VPC          |
| ---------- | ----------------------------------------------------------------------------------- | --------------------------- |
| `postgres` | PostgreSQL                                                                          | Serving                     |
| `stage`    | PostgreSQL. The DynamoDB API is read-only and a private import Lambda is available. | Serving or frozen           |
| `dynamodb` | DynamoDB. Keep maintenance on through read-only checks.                             | Retained with writes frozen |
| `retired`  | DynamoDB                                                                            | Absent                      |

Build the legacy and DynamoDB artifacts with `bash scripts/package-lambda.sh`.
A fresh installation can provision the `retired` topology with
`allow_legacy_retirement=true` after reviewing the plan and checking that it
has no source resources. For an existing installation, follow this order.

1. Record the deployed Terraform state and database inventory, source version,
   30-day billing baseline and expected maintenance window. Verify backups and
   dependency ownership. Build the same release for the source and target.
2. Run the `stage-dynamodb` workflow to add the staging resources. Confirm the plan leaves the serving stack in place
   and the target uses the original session key, Cognito pool, domain and media
   bucket. Rehearse the import against a disposable target first.
3. Run `import-dynamodb`. The workflow verifies that the production write
   guard is returning HTTP 503 and waits for in-flight API and cleanup
   invocations to drain before importing. Player manifests remain available.
   Avoid out-of-band PostgreSQL writes while maintenance is active.
4. Review the workflow summary and download the `dynamodb-import-report`
   artifact. The report contains the source digest, per-collection counts and
   the number of display manifests compared at a common time. If the import
   fails, PostgreSQL remains frozen. Retry against the same frozen source or
   run `resume-postgres` to restore normal operation. If the source changes
   after an import attempt, use a fresh target for the next attempt.
5. Run `switch-to-dynamodb`. It requires a verified import and keeps both
   databases in maintenance while routing the API and cleanup to DynamoDB.
   The workflow compares the public manifests to the frozen source at the
   server timestamps returned by the live player endpoint.
6. Once the read-only check succeeds, run `enable-dynamodb-writes`. It repeats
   the public manifest checks before enabling writes and scheduled cleanup.
   Test owner login, invitations, upload, replacement, playback and heartbeat.
   Set `PIXELPUSHR_DATABASE_PHASE` to `dynamodb` after verification so routine
   deployments use the deployed phase. If the read-only checks fail or the
   window expires before enabling writes, run `rollback-to-postgres` and then
   `resume-postgres`. Resuming PostgreSQL invalidates the import verification.
   The enablement workflow records DynamoDB write authority before applying
   the change. If that apply is interrupted, retry enablement after reviewing
   the failure. PostgreSQL stays frozen once this record exists.
7. After DynamoDB accepts writes, roll back to a DynamoDB-compatible application
   artifact with the current table. For table recovery, restore to a new table,
   verify its keys, table permissions, TTL, deletion protection and point-in-time
   recovery, then configure `dynamodb_restore_table_name` through the operator
   deployment path. Set `PIXELPUSHR_DYNAMODB_RESTORE_TABLE_NAME` to the active
   override once verified. Record the recovery point and any writes after it
   before opening the restored table for writes.
8. After the recovery window and explicit retirement approval, verify the final
   RDS snapshot and dependency list. Use a separate reviewed `dynamodb` plan
   with `allow_legacy_retirement=true` to disable RDS deletion protection, then
   review the `retired` plan for legacy-only deletion. Test the serving app and
   verify charges for RDS compute, NAT and its IPv4 allocation stop after billing
   settles. Track retained snapshots separately.

#### Local DynamoDB capacity estimates

With DynamoDB Local, run `bun scripts/measure-player-dynamodb.ts`. In one
20-request sample per case, a display used 7 read units for a 1-item playlist,
32 for 25 distinct assets, and 536 for 500 distinct assets. All fixtures included
500 unrelated assets and playlist items. The respective local p95 manifest
latencies were 9, 39, and 155 ms. A heartbeat used 3 read units and 1 write unit.

At 15-second polling and 30-second heartbeats, the estimated 30-day DynamoDB
request charges for one continuously active display are roughly **$0.24, $0.78,
and $11.66** for those cases in US East (N. Virginia). This calculation uses
$0.125 per million reads and $0.625 per million writes. Storage, point-in-time
recovery, admin edits, API Gateway, Lambda, logging, S3, CloudFront, and migration
overlap are separate charges. The measurements use local fixtures and do not
represent the live playlist or a production latency measurement.
[AWS standard DynamoDB pricing](https://aws.amazon.com/dynamodb/pricing/)

Compare these projections with average and peak live playlist sizes and billed
request units. Include retained RDS snapshot GB-months and any overlap days at
the existing RDS/NAT/IPv4 daily rate. Record the current line items before
retirement and the same set after the next full billing interval.

#### Current production inventory and staging plan

The 2026-12-11 read-only inventory found one Single-AZ PostgreSQL
`db.t4g.micro` with 20 GB of gp2 storage, one NAT gateway and one public IPv4
allocation in US East (N. Virginia). All three PostgreSQL-era Lambda functions
are VPC-attached. The production `stage` Terraform plan proposed no deletion or
replacement. The existing RDS, NAT, IP, network and shared serving resources
were retained. The legacy Lambda packages update in place.

| Retirable usage              | Public on-demand rate | Estimated 30-day cost |
| ---------------------------- | --------------------- | --------------------- |
| PostgreSQL instance          | $0.016/hour           | $11.52                |
| 20 GB gp2 storage            | $0.115/GB-month       | $2.30                 |
| NAT gateway                  | $0.045/hour           | $32.40                |
| One public IPv4 address      | $0.005/hour           | $3.60                 |
| **Estimated fixed subtotal** |                       | **$49.82**            |

These rates came from the AWS Price List API. At those rates, keeping the source
for a seven-day recovery window adds about $11.62 of legacy fixed cost.
NAT processing is an additional $0.045/GB. Snapshot storage, other usage, and
account discounts are outside the subtotal. The `Project` billing tag is
inactive, so the subtotal is a list-price estimate from the live inventory.
A project-attributed invoice baseline and the cutover acceptance window
remain open.
[AWS RDS for PostgreSQL pricing](https://aws.amazon.com/rds/postgresql/pricing/) ·
[Amazon VPC pricing](https://aws.amazon.com/vpc/pricing/)
