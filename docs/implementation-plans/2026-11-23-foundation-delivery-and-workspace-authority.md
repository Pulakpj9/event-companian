# Foundation invitation claims and workspace authority

- **Status** — Implemented
- **Date** — 2026-11-23
- **Owner** — Identity

## Recommendation

Prepare invitation delivery for a future adapter by separating a short-lived reservation from an irreversible start-of-submission marker. A crashed reservation can be reclaimed. A crashed submission may already have produced a provider effect and requires reconciliation before any retry. Give checkout a narrow authoritative workspace check from the same transaction and membership rules that already protect Events. No new provider, permissions, client surface or revenue assumption.

## Invitation preparation state

Migration 016 extends the encrypted invitation queue with nullable `lease_token` UUID, `lease_expires_at` timestamptz and `submission_started_at` timestamptz. Require both lease fields together. A submission marker requires a cleared lease. Preserve existing queue rows, acceptance, revocation and cleanup behavior. New fields default to null. No migrations modify invitation or audit records.

The Identity store exposes two internal operations:

- `claimInvitationDelivery(db)` returns `{ invitationId, leaseToken }` or undefined. In a short transaction choose one unaccepted, unexpired queue row whose lease is absent or expired and whose submission marker is null. Order by queue time then ID. Lock the delivery row only with `FOR UPDATE SKIP LOCKED`, then claim for 30 seconds using the database clock and a new random token. Return no recipient or token material.
- `beginInvitationDeliverySubmission(db, lease)` returns `{ invitationId, email, sealedToken, expiresAt }` or undefined. Lock the matching delivery row, then recheck the exact lease, current unexpired invitation, unaccepted parent and absent submission marker using the database clock after acquiring the lock. Set `submission_started_at` and clear the lease atomically. Return only the data a future delivery adapter needs once the transaction commits. Never reclaim a marked submission. Existing expiry cleanup removes its ciphertext, and redemption or revocation still removes the row.

The begin operation does not send or decrypt. No provider calls, worker wiring, automatic retries, direct table grants or production access. Acceptance or revocation after begin may invalidate a submission already in flight. Keep claims opt-in in a future worker and require provider idempotency or reconciliation before enabling actual sends. Do not reuse the diagnostic queue with its probe foreign key. Roll back unused code first and keep the additive fields for forward compatibility.

## Workspace permission check

Expose `authorizeOrganisationPermission(tx, organisationId, actor, permission)` from the existing Identity service. Lock the organisation and check active membership, the exact permission and existing privileged MFA rules in order. Return only `{ organisationId, userId, permission }` after success. Preserve current 404, 403 and MFA behavior. The existing Events seam `requireOrganisationPermission` delegates to this same check and retains its void result. Future Commerce callers must supply the server-resolved workspace and resource permission, use the result inside the same transaction, and independently check participant grants. Do not invent access mappings or grant storage before checkout owns the transaction. No HTTP behavior change. Roll back by returning the current Events seam to its prior implementation.

## Implementation and validation

Invitation worker owns migration 016, the delivery queue fields in `tables.ts`, a new `invitation-delivery-claims.ts` store and an invitation operations runbook update. Workspace worker owns `service.ts` and a short update to the prior workspace policy plan. Primary owns the migration registry, disposable PostgreSQL tests, dashboard and Swagger. Test concurrent claims, lease takeover, stale begin, irreversible begin, terminal queue cleanup and revocation. Test exact workspace permission, absence, denial, MFA and revoked membership. Run lint, types, build, unit, contract and PostgreSQL integration checks. Live workers, transport and checkout remain separate activation steps.

## Implementation outcome

Two Devin SWE-2 Flash Medium agents implemented the invitation and workspace slices in parallel. Primary review added a partial index for unstarted work and made the guarded submission update return the provider input from its own statement snapshot. The workspace result uses the existing permission checks and transaction lock. Future checkout callers use PostgreSQL `READ COMMITTED` so the membership read observes changes committed while waiting for the lock.

Primary verification passed lint, typecheck, build, 142 unit tests, 21 HTTP and Swagger contract tests with one worker and a 30-second timeout, and 26 PostgreSQL integration tests on disposable databases. The compiled migration preserved an existing revision-015 encrypted row on upgrade to 016 and reran as a no-op. The integration suite verified competing claims and submissions, expired lease takeover, revocation and cleanup, and workspace scoping, permission denial, MFA and revoked membership. Provider delivery, outcome reconciliation, deployment scheduling, grant persistence and checkout wiring remain open. No HTTP contract changes were required.
