# Foundation expired invitation delivery runbook

Operator procedures for the encrypted invitation delivery queue: `npm run invitations:status`, a read-only backlog report, and `npm run invitations:cleanup`, a bounded cleanup of expired delivery records. They exist so operators and a deployment scheduler can observe and remove `organisation_invitation_deliveries` rows whose parent invitation expired without redemption or revocation, while preserving invitation and access-audit history. Neither is a sender or delivery mechanism. The same runbook documents the read-only gateway acceptance preflight below; it performs no queue or database work.

## What the operation does

- Runs `public.cleanup_expired_invitation_deliveries()` once per batch and prints `{"deleted": <count>}` — the total number of delivery rows removed across all completed batches. The count is printed only when every attempted batch succeeded; on failure nothing is printed to stdout.
- Each batch deletes at most **100 rows**, ordered by parent `expires_at, id` among the rows it can lock. Batches run sequentially, each in its own autocommit transaction, so every completed batch stays committed even if a later batch fails.
- Without arguments the command runs **one batch** (unchanged legacy behavior). With `--max-batches=N` it runs up to `N` batches, where `N` is a canonical integer from 1 to 10 — at most 10 batches and 1,000 deletions per invocation. The loop stops early when a batch deletes `0` rows or when a batch throws.
- A row is eligible only when its parent `organisation_invitations` row is unaccepted (`accepted_at IS NULL`) and `expires_at <= statement_timestamp()` at the moment the statement runs. Parent invitation rows, timestamps, memberships, and `organisation_access_audit` rows are never touched.
- Uses `SKIP LOCKED` on delivery rows, so cleanup skips rows already locked by another transaction. Redemption or revocation can briefly wait behind cleanup if it needs a row cleanup locked first. A removed row is counted at most once.
- The database bounds each statement to 100 deletions and the pool applies a five-second statement timeout. The application adds a ten-statement ceiling per run. No guarantee of scan work, wall time, scheduling cadence or delivery is made.

## Safety rules

- Run only where cleanup is authorized. Do not run it against a database outside the intended environment, and never log recipient details or ciphertext — the command prints only a count.
- The only accepted argument is a single optional `--max-batches=N` with `N` an integer from 1 to 10 (no leading zeros, no extra arguments). Anything else is rejected before the database configuration is read.
- Grant `EXECUTE` on the function and the database and schema access needed to invoke it. The cleanup role requires zero table grants.

## One-time role setup (deployment)

The migration revokes `PUBLIC` execution and grants nothing. Create a dedicated NOLOGIN role and grant only function execution:

```sql
CREATE ROLE companion_invitation_cleanup NOLOGIN;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_invitation_deliveries() TO companion_invitation_cleanup;
```

Point `DATABASE_URL` at a login with the privileges of `companion_invitation_cleanup`. If deployment revoked the defaults, grant the login effective `CONNECT` on the target database and `USAGE` on the `public` schema.

## Procedure

From the repository root, with `DATABASE_URL`/`DB_POOL_SIZE` configured for the target database:

```powershell
npm run build
npm run --silent invitations:cleanup
npm run --silent invitations:cleanup -- --max-batches=5
```

Expected output: a single JSON line such as `{"deleted": 37}`. Exit code `0` means every attempted batch completed; the count may be `0`.

To drain a backlog manually, repeat with `--max-batches=10` until `deleted` is `0`. A zero count means the statement found no eligible rows it could lock — locked rows can make a nonzero backlog report `0`, so if other transactions were active, retry after they finish before treating the backlog as drained.

## Invitation delivery queue status

`npm run invitations:status` runs `public.invitation_delivery_queue_status()` once and prints a single JSON object:

```json
{"pending":"12","expired":"3","oldestPendingAgeSeconds":"841"}
```

- `pending` and `expired` are decimal strings for the two `bigint` counts; `oldestPendingAgeSeconds` is a decimal string or `null` when the pending queue is empty. An empty queue is a success, not an error.
- The report counts unaccepted invitations with unconfirmed submissions. A row counts as `expired` when the invitation reaches its expiry. Other unconfirmed rows count as `pending`. Provider-accepted submissions are excluded from both counts.
- `oldestPendingAgeSeconds` is the age in whole seconds, floored with a zero lower bound, of the longest-waiting pending row measured from its `queued_at` to the same statement timestamp used for the expiry split. It is an operator-only aggregate: the statement may scan the queue and inherits the pool's five-second statement timeout.
- The command accepts no arguments; any argument is rejected before the database configuration is read. It emits fixed diagnostics on failure and prints no per-row data, PII, or key material.
- Do not call it on the API readiness or scrape path.

The status function needs its own restricted login. Migration 015 revokes `PUBLIC` execution and grants nothing:

```sql
CREATE ROLE companion_invitation_status NOLOGIN;
GRANT EXECUTE ON FUNCTION public.invitation_delivery_queue_status() TO companion_invitation_status;
```

Point `DATABASE_URL` at a login with the privileges of `companion_invitation_status`, with the same database `CONNECT` and `public` schema `USAGE` caveats as the cleanup role. This role requires zero table grants.

```powershell
npm run --silent invitations:status
```

Expected output is one JSON line like the example above; exit code `0` means the report was produced, including an all-zero report.

## Delivery claim and submission start (internal)

Migration 016 adds the lease pair and submission start time. Migration 017 adds the attempt token and confirmation time. Confirmation requires both a start marker and an attempt token and clears the live ciphertext. Started rows from before migration 017 keep a null token and remain unresolved. The invitation worker uses three internal store operations.

- `claimInvitationDelivery(db)` returns `{ invitationId, leaseToken }` or `undefined`. In a short transaction it selects one queue row whose parent invitation is unaccepted and unexpired, whose lease is absent or expired, and whose submission marker is null — ordered by `queued_at` then `invitation_id`, locking the delivery row only with `FOR UPDATE SKIP LOCKED` — then sets a 30-second lease using the database clock and a fresh random token. It returns no recipient address, sealed token, or invitation token material.
- `beginInvitationDeliverySubmission(db, lease)` returns `{ invitationId, submissionToken, email, sealedToken, expiresAt }` or `undefined`. It locks the matching delivery row, then rechecks the exact lease token, an unexpired lease, a current unexpired and unaccepted parent invitation, and an absent submission marker — all against the database clock after the lock is held — and atomically sets `submission_started_at`, persists the consumed lease UUID as `submission_token`, and clears the lease. The returned `submissionToken` is the only value that can later confirm this attempt. The returned material exists only after that transaction commits; nothing is returned beforehand, and the operation never decrypts, sends, or retries.
- `confirmInvitationDeliverySubmission(db, { invitationId, submissionToken })` returns `true` for a matching attempt after recording definitive provider acceptance. The update sets `submission_confirmed_at` once and removes the ciphertext from the live row. Repeating the exact confirmation keeps the first timestamp and returns `true`. A wrong token, a missing row, or a pre-upgrade started row with a null `submission_token` returns `false`. The status records provider acceptance only. A confirmed row is excluded from subsequent claims and the queue report.

A crashed claim becomes reclaimable when its lease expires. Once `submission_started_at` is set, the outcome is uncertain until the provider can confirm it. The claim operation skips marked rows. The backlog report still counts all unexpired, unaccepted, unconfirmed delivery rows as pending, including leased or marked rows.

Acceptance, revocation, and expiry cleanup still remove the delivery row and any remaining ciphertext. Revocation or expiry can invalidate an invitation while a submission is in flight. Provider idempotency or reconciliation is required before real sends are enabled. Remove unused callers to roll back and retain the additive schema.

## Provider adapter lifecycle

`processNextInvitationDelivery` processes one queued invitation. It commits the start marker before opening the sealed token and calling the supplied adapter. Only definitive provider acceptance triggers confirmation. An ambiguous or failed call leaves the attempt unresolved. A decryption failure also leaves the row fenced and returns `preparation_failed` without contacting the adapter. If the row disappears before local confirmation, the result is `stale`. Treat that result as a missing local row, including when the adapter already accepted the submission.

`listInvitationDeliveryReconciliationCandidates` returns up to 50 unresolved attempts ordered by invitation UUID. Pass the last UUID as the exclusive cursor for the next page. The results contain only attempt IDs and start times. `reconcileInvitationDeliverySubmission` uses a non-transactional database connection to recheck the exact unresolved attempt before calling the lookup adapter. A miss or a lookup failure leaves the attempt unresolved. The lookup confirms only definitive provider acceptance for that attempt.

Both operations run adapter calls outside database transactions and provide a ten-second abort signal. Keep plaintext tokens and submission identifiers out of operational output.

## Start the invitation worker

Apply through migration 017 and build the package. Configure the separate invitation worker with `DATABASE_URL`, the same `INVITATION_DELIVERY_ENCRYPTION_KEY` used to queue deliveries, `INVITATION_GATEWAY_URL`, and `INVITATION_GATEWAY_BEARER_TOKEN`. The gateway URL must be HTTPS and may contain a base path. Provide a bearer token of up to 4,096 characters through deployment secrets. The worker waits one second between cycles and checks one reconciliation candidate at most every five seconds.

```powershell
npm run start:invitation-worker
```

Set `INVITATION_WORKER_METRICS_PORT` to a distinct port to expose submission and reconciliation counters on loopback. The optional `companion-invitation-worker` collector job uses port 9102 in the local example. [Monitoring setup](foundation-monitoring.md)

Give its database login effective `CONNECT` and schema `USAGE` plus these column privileges. This worker does not need access to the cleanup and backlog report functions.

```sql
CREATE ROLE companion_invitation_worker NOLOGIN;
GRANT SELECT (id, email, expires_at, accepted_at)
  ON public.organisation_invitations TO companion_invitation_worker;
GRANT SELECT (invitation_id, queued_at, sealed_token, lease_token, lease_expires_at,
              submission_started_at, submission_token, submission_confirmed_at),
      UPDATE (lease_token, lease_expires_at, submission_started_at, submission_token,
              submission_confirmed_at, sealed_token)
  ON public.organisation_invitation_deliveries TO companion_invitation_worker;
```

### Gateway contract

The worker addresses `/v1/invitation-submissions/{submissionToken}` under the configured base path. Both methods authenticate with a bearer header. POST sends `{ invitationId, email, token, expiresAt }` as JSON and sets the UUID as `Idempotency-Key`. The gateway uses that UUID to deduplicate the attempt and to resolve its outcome with the mail provider. GET performs a read-only lookup with no body.

Return a successful JSON object with exactly two fields, the matching `submissionToken` and `"status": "accepted"`, only after definitive provider acceptance. The worker leaves every other result unresolved. The HTTP adapter disables redirects and bounds each response to five seconds and 1 MiB. Keep credentials, recipient details, message contents and attempt references out of gateway request logs.

The worker exits nonzero on the first decryption failure to limit the impact of an incorrect key. Pause automatic restarts while checking the key or resolving the fenced attempt. Stop the invitation worker to roll back. Deployment still needs an approved gateway, provider account, and delivery configuration.

### Gateway acceptance preflight

`npm run preflight:invitation-gateway` checks that the configured gateway can reconcile a known synthetic attempt before worker activation. It reuses `INVITATION_GATEWAY_URL` and `INVITATION_GATEWAY_BEARER_TOKEN` and adds two fixture references accepted by the staging provider:

- `INVITATION_GATEWAY_PREFLIGHT_INVITATION_ID` — the invitation UUID that produced the attempt.
- `INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN` — the attempt UUID the gateway accepted.

Both references must be canonical lowercase UUIDs. The command validates all four settings before any network access; an uppercase, braced, dashed-differently, or otherwise non-canonical UUID is rejected without a request. Inject the bearer token through the deployment secret mechanism so its value stays out of shell history, command arguments and files.

```powershell
npm run build
npm run --silent preflight:invitation-gateway
```

The command performs exactly one authorized `GET /v1/invitation-submissions/{submissionToken}` under the configured base path and sends no body. It inherits the worker adapter's five-second deadline, 1 MiB response cap, redirect refusal, and exact acceptance check: the response must be a JSON object with exactly `status: "accepted"` and the matching `submissionToken`. It performs no POST, queue mutation, database access, decryption, or send, and it issues no retry. It is safe to rerun against the same fixtures.

Exit 0 prints `Invitation gateway preflight passed.` Any other outcome exits 1 with a fixed diagnostic. Output omits response bodies, tokens and attempt references. Run the [staged invitation canary](#staged-invitation-canary) before enabling the worker; it records creation, gateway acceptance, controlled mailbox arrival and lookup-only reconciliation separately.

## Staged invitation canary

Run this canary once per staging release before enabling automated delivery. It produces independent evidence for creation, gateway acceptance, mailbox arrival and reconciliation. It does not authorize a production send; fixture approval and operator access are prerequisites.

### Preconditions

- **Isolated fixture workspace.** Use an organisation and workspace created only for this canary, and send to one mailbox controlled by the operator. Do not use a customer workspace, distribution list or personal mailbox. No queued delivery for any recipient outside the approved fixture may exist in the target database: the worker submits every eligible unconfirmed row, not only the canary.
- **Exact release.** Record the full 40-character source commit or the immutable image digest started in staging, the migration names through `20261123-017-invitation-delivery-confirmation`, and the role names whose grants were verified. A mutable tag is not a release identifier. [Container release evidence](foundation-release-container.md)
- **Exact grants.** Verify the worker login has the `CONNECT`/`USAGE` and column privileges listed under [Start the invitation worker](#start-the-invitation-worker), and that the status login has only its function grant if used. Do not give the worker the status or cleanup functions.
- **Accepted preflight fixture.** The two `INVITATION_GATEWAY_PREFLIGHT_*` references must identify a synthetic attempt the staging provider has already accepted. Take them from the fixture record, never from a customer send. A preflight pass is a prerequisite, not canary evidence.

### Activation order

The API queues a delivery intent only while `INVITATION_DELIVERY_ENCRYPTION_KEY` is set and complete `AUTH_*` settings are present; the API refuses to start with the key but incomplete Identity configuration. The worker needs the same key, `INVITATION_GATEWAY_URL` and bearer secret, and its startup query fails without migration 017.

1. Apply migrations through 017 with the migration role and build the candidate.
2. Create the fixture workspace and controlled mailbox. Run `npm run --silent invitations:status` with the status login and require `{"pending":"0","expired":"0",...}`. If either count is nonzero, stop and identify those rows under authorized database access; the aggregate report does not establish row ownership.
3. Configure the gateway URL and bearer secret for the preflight and run `npm run --silent preflight:invitation-gateway`. Stop unless it prints `Invitation gateway preflight passed.`
4. Enable `INVITATION_DELIVERY_ENCRYPTION_KEY` on the API. Configure the worker with the same key, gateway URL, bearer secret and optional `INVITATION_WORKER_METRICS_PORT`. Do not start the worker yet.
5. Create the canary invitation through the API as the fixture B2B owner, with the controlled address and least access. Require HTTP 201. The response contains a one-time token and no delivery status; keep the token private and out of the record. Run the status report again and require the canary as the only pending row (`pending` 1, `expired` 0).
6. Start `npm run start:invitation-worker` with automatic restarts disabled for the canary window. A nonzero exit or any submission outcome other than `confirmed` ends the canary; follow [Pause and rollback](#pause-and-rollback).
7. Record the evidence below, then pause the worker and decide whether to keep delivery enabled.

### Evidence

Record these outcomes separately; passing one does not imply another.

- **Creation** — HTTP 201 and the UTC time. A non-201 stops the canary.
- **Gateway acceptance** — one submission outcome of `confirmed` in the worker log, corroborated by one increment of `companion_invitation_delivery_outcomes_total{operation="submission",outcome="confirmed"}` and, from the authorized gateway or provider console, a sanitized record that the exact attempt was accepted. `uncertain`, `stale` or `preparation_failed` is not acceptance.
- **Mailbox arrival** — the controlled mailbox received exactly one message for the canary invitation, at a recorded UTC time. Record only pass or fail; do not record the address, subject, body, link or token. Any additional canary message is a failure.
- **Reconciliation** — if submission was `uncertain`, pause as described below and verify the exact attempt through gateway lookup before proceeding. During an approved reconciliation rehearsal, record the worker's `reconciliation confirmed` outcome, verify the provider observed one submission, and verify the controlled mailbox contains exactly one canary message. `invitations:status` then excludes the confirmed row. If the canary had no ambiguous attempt, record `not exercised` and complete the reconciliation check separately before rollout.

### Pause and rollback

To pause, stop the worker through the deployment's normal shutdown (SIGTERM) and disable automatic restart before investigating. An interrupted POST leaves the row fenced by `submission_started_at` and `submission_token`; it is not claimed again and remains an unresolved reconciliation candidate. In that state:

- Leave the invitation, delivery row and encryption key in place. Revoking the invitation or clearing the queue deletes the attempt immediately; `invitations:cleanup` deletes it once the parent invitation expires. Either destroys the evidence.
- Do not rotate or discard the key; the worker requires the same key to restart. Reconciliation uses the stored attempt reference and does not decrypt or send.
- Resolve an ambiguous attempt by lookup. If it cannot be resolved, keep it unresolved and record that rather than resending.

To roll back, keep the worker stopped, unset `INVITATION_DELIVERY_ENCRYPTION_KEY` on the API and restart it to stop new intents, and remove the worker's gateway secrets or grant if delivery is being withdrawn. Retain migrations 013–017, roles and unresolved rows. Existing queued rows remain and would be submitted by a later worker start, so do not restart one until the rollback decision is recorded. Confirmed attempts are never resubmitted. If reverting the image, confirm the earlier digest tolerates the additive schema. Expiry cleanup may later remove an expired unresolved row; treat that as data loss, not a successful pause.

### Record

Keep the sanitized record in the authorized operator system. Include the environment, release commit or digest, migration head, verified role names, UTC timestamps, operator, preflight exit status, creation HTTP status, submission outcome, mailbox pass or fail, reconciliation outcome or `not exercised`, and the pause or rollback decision. Retain raw fixture references separately under restricted access if they are needed for correlation.

Never include the encryption key, bearer token, database URL, invitation/submission/lease UUIDs, recipient address, message content, provider payloads or raw API responses in the record. Do not put canary evidence in the public tracker.

## Deployment scheduler

A deployment scheduler may invoke the built CLI on a fixed cadence using the restricted role's credentials:

```powershell
npm run --silent invitations:cleanup -- --max-batches=10
```

Cadence, environment, credentials, and alerting are owned by deployment; this repository sets no schedule. A zero count can reflect rows locked by concurrent transactions rather than an empty backlog, so schedule retries rather than treating one `0` as proof of completion. On partial success — a batch fails after earlier batches committed — the process exits nonzero with no aggregate output; the committed deletions remain applied and the next scheduled invocation resumes cleanup. Roll back by returning scheduler invocations to the no-argument command.

## Failure modes

| Symptom | Meaning | Action |
| --- | --- | --- |
| `Use invitations:cleanup with at most one --max-batches=N argument...` (exit 1) | An option was malformed or out of range, or extra arguments were supplied | Pass one `--max-batches=N` option with `N` an integer 1–10, or omit it |
| `Invitation cleanup permission denied.` (exit 1) | The login lacks a required database, schema, or function privilege (SQLSTATE 42501) | Verify the grants above |
| `Invitation cleanup failed. Check database settings and migrations.` (exit 1) | Connection, configuration, missing migration 014, or a failed batch after earlier batches committed | Check `DATABASE_URL`, `DB_POOL_SIZE`, and that `npm run db:migrate` has applied `20261122-014-invitation-delivery-cleanup`; committed batches stay applied and the next run resumes |
| `Invitation queue status permission denied.` (exit 1) | The login lacks a required database, schema, or function privilege (SQLSTATE 42501) | Verify the `companion_invitation_status` grants above |
| `Invitation queue status failed. Check database settings and migrations.` (exit 1) | Connection, configuration, missing migration 015, or statement timeout | Check `DATABASE_URL`, `DB_POOL_SIZE`, and that `npm run db:migrate` has applied `20261123-015-invitation-queue-status`; retry — the report is read-only |
| `Invitation gateway preflight configuration is missing or invalid.` (exit 1) | A gateway URL, bearer token, or fixture reference is missing or invalid, or either UUID is not canonical lowercase | Set `INVITATION_GATEWAY_URL`, `INVITATION_GATEWAY_BEARER_TOKEN`, `INVITATION_GATEWAY_PREFLIGHT_INVITATION_ID`, and `INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN`; re-read the exact UUIDs from the fixture record |
| `Invitation gateway preflight did not observe a definitive accepted attempt.` (exit 1) | The gateway did not return the exact two-field accepted response for this reference — provider not accepted, wrong fixture, auth failure, redirect, timeout, oversized or malformed body | Confirm the synthetic attempt is accepted in the provider, the bearer token and base path match the worker, and both UUIDs identify the same attempt; the command is read-only, so retry after correcting the fixture |
| `Invitation gateway preflight failed.` (exit 1) | An unexpected runtime failure outside the fixed preflight diagnostics | Check the build and Node runtime, then rerun with the same fixtures |
| Repeated nonzero counts | A backlog remains or new invitations are expiring while cleanup runs | Continue bounded calls or let the scheduler keep invoking |

## Rollback / disable

Cleanup is additive. To disable it, revoke the grant:

```sql
REVOKE EXECUTE ON FUNCTION public.cleanup_expired_invitation_deliveries() FROM companion_invitation_cleanup;
REVOKE EXECUTE ON FUNCTION public.invitation_delivery_queue_status() FROM companion_invitation_status;
```

No data migration or application rollback is needed; undelivered expired rows simply remain until cleanup is re-enabled and the status report is unavailable until its grant is restored. Redeemed and revoked invitations already remove their delivery rows through the existing invitation flows and are unaffected by these operations.

The gateway acceptance preflight is read-only and separate from the worker. Unset its two fixture variables or stop invoking it to disable the check; it changes no schema, queue row, or provider state.
