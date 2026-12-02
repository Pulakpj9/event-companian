# Foundation invitation confirmation and alert rule preflight

- **Status** — Implemented
- **Date** — 2026-11-23
- **Owners** — Identity and Platform Operations

## Recommendation and outcome

Allow a future trusted provider adapter to confirm that it accepted an invitation submission. Fence confirmation to the exact attempt and erase its queued ciphertext atomically. Add an opt-in collector acceptance check for the six Foundation alert rules. The local success criteria are replay-safe confirmation and fixed count-only diagnostics for missing or unhealthy rules. Provider selection, actual sends, hosted monitoring and paging remain open.

## Invitation confirmation

Migration 017 adds nullable `submission_token` UUID and `submission_confirmed_at` timestamptz to the encrypted queue. Relax ciphertext nullability with a check enforcing that it is absent exactly when confirmation is recorded. Require a start marker for a submission token and both a start and token for confirmation. Preserve older started rows with null submission tokens as unresolved. Claim/expiry rules remain unchanged and a marked row never becomes claimable again.

Beginning a submission persists the consumed lease UUID as the submission token and returns it with the existing private payload. Add `confirmInvitationDeliverySubmission(db, { invitationId, submissionToken })` returning boolean. A trusted adapter calls it only after definitive provider acceptance for this attempt. One guarded statement sets confirmation time once and erases ciphertext. Exact confirmation replay returns true and keeps the first timestamp. Wrong tokens, missing rows and pre-upgrade started rows return false. Never requeue an uncertain submission. No provider IDs, transport calls, grants, or HTTP surface. Redemption, revocation and expiry retain existing removal behavior. Update the existing restricted snapshot function in place so confirmed rows no longer count as pending or expired. Its return columns and ACL remain intact.

Apply migration first. Do not enable a worker until provider reconciliation is in place. The additive schema and relaxed constraint allow current manual flows to continue. A rollback must retain confirmation states and the inability to reclaim marked rows. Tests cover exact tokens, replay, legacy markers and ciphertext erasure on disposable PostgreSQL.

## Alert rule preflight

Opt in with `PROMETHEUS_VERIFY_FOUNDATION_RULES=true`. Accept only literal `true` or `false` when set. Reuse base URL handling and the bounded JSON reader against `/api/v1/rules?type=alert`. Require exactly one group named `companion-foundation` and one alerting rule for each of its six checked-in names. Each required rule must have health `ok`. Ignore unrelated groups and additional rules. An absent group or duplicate name fails the check. Malformed API responses fail with fixed diagnostics. Preserve default CLI requests and output. In opt-in mode print only required, observed and healthy counts and exit nonzero on any failed check. This proves collector rule health at a point in time and says nothing about Alertmanager delivery, alert state or Grafana import.

## Parallel ownership

Identity owns migration 017, the queue table type, delivery claims store and invitation operations runbook. Operations owns the two existing monitoring preflight source files, its own unit tests and the monitoring runbook. Primary owns migration registration, PostgreSQL tests, provider and collector smoke checks, dashboard and Swagger. No shared source writes across agents, new dependencies, or API changes. Verify lint, types, build, unit, HTTP contract and PostgreSQL suites.

## Implementation outcome

Two Devin SWE-2 Flash Medium agents implemented the independent slices in parallel. Primary review tightened opt-in parsing and excluded recording rules with matching alert names. The primary also wired migration 017 and verified definitive confirmation against the exact attempt.

Lint, typecheck, build, 150 unit tests, 21 HTTP and Swagger contract tests, and 26 PostgreSQL integration tests passed. The 016 to 017 upgrade preserved an unresolved legacy marker, ciphertext, and an existing status-report grant. PostgreSQL tests exercised wrong tokens, replay, removal from the live queue report and cleanup. The disposable databases and test role were removed.

Prometheus rule tests passed. The compiled preflight accepted all six alert rules from local Prometheus with synthetic scrape targets. Loopback failure fixtures verified unhealthy and duplicate rules, invalid opt-in values, and unchanged default requests. The dependency audit reported zero vulnerabilities. Provider transport, reconciliation of uncertain submissions, hosted monitoring and paging remain open. The public HTTP contract is unchanged.
