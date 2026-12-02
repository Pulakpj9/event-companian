# Foundation expired invitation delivery cleanup

- **Status** — Implemented
- **Owner:** Identity and Organisations
- **Date:** 2026-11-22
- **Decision:** Provide a bounded, restricted cleanup operation for expired encrypted delivery records.

## Problem and outcome

The optional outbox retains sealed tokens when invitations expire without redemption or revocation. Operators need a safe way to remove those records while preserving invitation and access-audit history. Use a manual operation before introducing a scheduled worker. Measure deleted records per invocation. No revenue claim or provider interaction.

## Design and trade-offs

Add migration 014 with a public schema-qualified SECURITY DEFINER function and fixed search path, following the privacy operator pattern. Revoke PUBLIC execution. Delete only delivery rows whose parent invitation is expired at the PostgreSQL statement timestamp. Cap each transaction at 100 rows, use deterministic expiry and ID order, and lock only selected delivery rows with SKIP LOCKED. Return only a count. Use an expiry-and-ID index on the parent to support eligibility and ordering, and inspect the query against the actual layout. Preserve parent rows, timestamps, memberships, and audit. Redemption or revocation may remove the same row concurrently; cleanup must remain retryable. Do not log recipient details or ciphertext. Grant execute to a dedicated operator role through deployment, with no direct table grants. Use a private Node command following the repository CLI pattern. No HTTP surface, dependency, queue scheduler, expiration SLA, or sending. Adding a scheduled job now would require worker ownership and rollout configuration. Automatic cleanup remains distinct from automated delivery.

## Rollout, verification, and rollback

Apply migration, deploy compiled command, grant only function execution. Disable cleanup by revoking that grant. No changes to existing invitation flows or readiness requirements. Verify expiry boundary, batch cap, nonexpired rows and parent/audit preservation, concurrent calls and restricted role denial on disposable PostgreSQL. Run lint, types, build, and relevant suites. The primary will verify Swagger and close the tracker. No cleanup against configured data is authorized.

## Outcome

Migration 014, the restricted CLI, and the [operator runbook](../runbooks/foundation-invitation-expiry.md) are implemented. Devin SWE-2 Flash Medium owned the migration, command, runbook and integration test after OpenCode was unavailable. Primary review corrected the role prerequisites and clarified that a zero count can include skipped locked rows. The 100-row cap bounds deletions per call. Scan work depends on the volume and distribution of expired invitations and queued deliveries.

Primary verification passed lint, typecheck, build, 95 unit tests, 16 HTTP contracts, dependency audit and 22 PostgreSQL integration tests. The compiled CLI returned `{"deleted":0}` on the drained disposable database, which was dropped after verification. No deployment or provider calls were made. No HTTP contract changed. Automatic cleanup and provider delivery remain open.
