# Foundation invitation adapter lifecycle

- **Status** — Implemented
- **Date** — 2026-11-23
- **Owner** — Identity

## Recommendation

Connect the tested queue state to two provider-neutral application operations. A submission processor takes one eligible invitation through begin, decryption, a trusted adapter, and fenced acceptance. A reconciliation operation can discover and check unresolved attempts after a process crash without retrieving recipient data or ciphertext. Verify the complete flow with an in-process fake provider. This advances delivery without committing to a provider API, a public invitation URL or a deployment schedule.

## Submission

Add `processNextInvitationDelivery(db, sealer, submit)` in `invitation-delivery-processor.ts`. Claim and begin via the existing functions. Return `idle` or `stale` if those steps have no work. After begin commits, open the token via the existing sealer, then call the adapter once with `{ invitationId, submissionToken, email, token, expiresAt }`. The adapter returns `accepted` for definitive provider acceptance or `unknown` otherwise. Give the adapter a ten-second abort signal and require it to honor the signal. Keep external calls outside transactions. A preparation failure returns `preparation_failed` and leaves the row fenced. Adapter rejection or an uncertain result returns `uncertain` without confirmation. An accepted result calls the existing confirmation store and returns `confirmed` or `stale` if the row was removed. Database errors propagate. No retries, network transport, logging, or public output of delivery inputs.

## Reconciliation

Add `listInvitationDeliveryReconciliationCandidates(db, after?)` in `invitation-delivery-reconciliation.ts`. Return up to 50 unresolved rows ordered by invitation UUID, with `invitationId`, `submissionToken` and `startedAt`. Use an optional exclusive invitation UUID cursor. Require a start marker and an exact submission token, exclude confirmed rows, and retain rows until existing cleanup, acceptance or revocation removes them. Legacy rows without a token remain unresolved. Check one candidate via `reconcileInvitationDeliverySubmission(db, candidate, lookup)`. Reread the exact unresolved attempt before calling the adapter. Pass only `{ invitationId, submissionToken }` and a ten-second abort signal. Lookup returns definitive `accepted` or `unknown`. Reuse the same fenced confirmation. Return `confirmed`, `uncertain`, or `stale`. Lookup errors are uncertain. Database failures propagate. A miss, ambiguous response or error must never clear or requeue the attempt.

## Boundaries and alternatives

Both operations use existing PostgreSQL state and no new schema, permissions, endpoints, background scheduling or external calls. The real adapter must handle idempotent provider references, sanitized diagnostics and enforced deadlines before deployment. A crash between begin and provider acceptance is indistinguishable from a crashed accepted call until reconciliation. Retain the fence in both cases. Retention and provider policy remain open. Continuing the probe worker or adding a second queue would duplicate delivery state.

## Ownership and verification

Run two independent implementation slices in parallel. The processor owner changes only `src/modules/identity/invitation-delivery-processor.ts`. The reconciliation owner changes only `src/modules/identity/invitation-delivery-reconciliation.ts`. Primary owns disposable PostgreSQL tests, the operations runbook, dashboard and Swagger verification. Validate send-once behavior, lock release before adapter calls, uncertain result and safe reconciliation, provider acceptance, ciphertext removal, cursor pagination and stale candidates. Rerun lint, typecheck, build, unit and HTTP contract suites. Keep automated delivery open until transport is selected and deployed.

## Implementation outcome

Two Devin SWE-2 Flash Medium agents implemented the submission and reconciliation operations in parallel. Primary review made reconciliation refuse an active transaction and hold the same attempt identity across an asynchronous lookup.

Lint, typecheck, build, 150 unit tests, 21 HTTP and Swagger contract tests, and 28 integration tests passed. Disposable PostgreSQL tests used in-process provider adapters to verify visible start state, row-lock release, successful confirmation and ciphertext clearing, refusal to resend after ambiguity, recovery by definitive lookup, wrong key handling, stale rows, and UUID pagination. The tests confirmed legacy rows without a lookup token are skipped and retained until normal cleanup.

The public HTTP contract is unchanged. Both operations depend on their adapters honoring the abort signal. Provider transport, provider-specific outcome lookup and deployment scheduling remain open.
