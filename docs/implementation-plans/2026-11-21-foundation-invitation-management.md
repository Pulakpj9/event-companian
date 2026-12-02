# Feature Implementation Plan for pending team invitation management

- **Status:** Implemented and verified locally
- **Author:** Codex
- **Created and updated:** 2026-11-21
- **Owner:** Identity and Organisations
- **Related decision:** [Identity and teams](./2026-11-20-foundation-identity-teams.md) and [attendee/business clients](../architecture/10-attendee-business-clients.md).

## 1. Executive recommendation

Give authorised B2B team managers a token-free pending invitation list and an idempotent revoke command. Keep stable invitation UUIDs separate from the bearer token hashes used during acceptance.

## 2. Problem statement and context

The current pilot flow returns a shareable link credential when creating an invitation. An owner or delegated administrator who misaddresses a link has no way to find and revoke it before the expiry window. The invitee must still sign in with the matching verified email. The product goal is to let a manager find pending invitations and withdraw a specific link without altering existing memberships. Measure time to find and revoke a link and invitation completion rate during the pilot. Reduction in manual support effort is an unverified hypothesis. Direct revenue is outside this scope.

## 3. Existing architecture and codebase findings

`createIdentityService` serializes invite, accept and team access changes with the organisation row lock. Open tokens use the hash as a primary key. Access changes already delete affected pending invitations, and acceptance re-reads the invitation after locking. The B2B HTTP plugin enforces allowed client IDs and uses UUID keyset pagination on team routes. CI targets PostgreSQL 18 with Node.js 24.

## 4. Domain-Driven Design analysis

The Identity and Organisations context owns invitation lifecycle, membership and audit. Pending means unaccepted and unexpired. A revoked invitation no longer grants access and is removed from the redeemable inventory. The organisation lock coordinates identity authorization and the concurrent membership or invitation decisions. Other contexts receive no data or events from this adapter change.

## 5. Proposed solution and technical design

Add a stable ID with a PostgreSQL UUID default and uniqueness. Backfill existing invitations through the additive migration. Index the pending list by organisation and ID for keyset access, and exclude expired records at read time. Add an optional audit invitation ID so new issuance, redemption and explicit revocations can be correlated. Audit events keep the identifier after the redeemable row is removed.

Add `GET /organisations/{id}/invitations?after={uuid}` and `DELETE /organisations/{id}/invitations/{invitationId}` under `/api/v1`. Listing uses the existing team management permission and returns up to 50 rows with ID, email, access and expiry. It hides expired and accepted rows and never returns a token or hash. Creation adds `id` to the existing response. Revocation checks current team authority and requires the owner for privileged grants. It returns 204 for a pending ordinary invitation removed by a manager, and the same response for missing, expired, already withdrawn or other-workspace IDs. A previously accepted invitation returns 409 after the same permission check. A successful redemption may have created a membership. Removing that membership is a separate team action. No shared notification or reissue policy is required for this slice.

Implement revoke as deletion under the existing lock and record an audit row in the same transaction. A failed audit rolls back the deletion. If revoke wins, acceptance returns unavailable. If acceptance wins, revoke returns 409 and leaves the membership and accepted record in place. No additional runtime connection or queue is needed. Use current HTTP response and latency metrics and the correlated audit action for operational checks. API responses use the existing authenticated no-store policy.

## 6. Alternatives and critical trade-off analysis

Email delivery alone would increase distribution without giving owners a way to withdraw an incorrect invitation. A revocation flag would preserve the whole pending record, but older API binaries would still redeem it unless rollout added coordination or expiry were rewritten. Deleting the bearer record preserves existing version behavior and removes the intended recipient address from that record. The audit preserves actor, organisation, invitation ID and time. Keep existing duplicate issuance semantics because automatic replacement requires a separate product decision.

## 7. Delegation

Implement directly. Schema, access decisions, routes and PostgreSQL tests are one cohesive slice.

## 8. Implementation sequence

Add migration 012, update Identity and readiness, expose the two B2B routes, add real PostgreSQL HTTP tests and document the interface for the team management client.

## 9. Testing strategy

Verify manager and owner rules, personal-client rejection, cross-workspace isolation, bounded cursor pages, accepted and expired filtering, repeatable revocation, unchanged member permissions, single audit row and concurrent accept/revoke. Verify a fresh migration run and upgrade with a pre-existing invitation. Run the repository lint, types, build, unit, HTTP contract, PostgreSQL integration and audit checks.

## 10. Rollout, migration and rollback

Apply migration 012 before deploying the new API. Older binaries can continue issuing and redeeming invitations because the ID is generated in the database. Revoked links remain unusable after rollback because their redeemable rows were removed. Preserve the new columns and audit rows when rolling back application code. The backfill rewrites the invitations table. Schedule against observed migration contention if the table has grown beyond pilot size.

## 11. Risks, assumptions and open questions

Existing authorised team managers can see pending invite metadata inside their workspace, including email addresses. The owner-only restriction for changing privileged invitations still applies. Old expired rows can accumulate and should be measured before introducing a retention job. Automated delivery, resend, and provider MFA are separate decisions. There is no new UI in this backend slice.

## 12. Definition of done

An authorised manager can find and remove an outstanding link without exposing tokens. PostgreSQL tests prove tenant boundaries, privilege checks and race outcomes. The API contract and migration guidance reflect shipped behavior.

## 13. Implementation outcome

Migration 012 adds stable invitation IDs and optional audit correlation. The B2B API exposes pending invitation listing and revocation. Pre-existing invitations gained IDs during a disposable 011-to-012 upgrade. Their original tokens remained redeemable, and inserts shaped like those from an old binary continued to work. No migration was applied to the configured development database.

- `npm run lint`, `npm run typecheck`, `npm run build`, and `git diff --check` passed.
- `npm test` passed 48 tests, `npm run test:contract` passed 10, and `npm run test:integration` passed 16.
- `npm audit --audit-level=high` reported zero vulnerabilities.
- Implemented directly without delegation.
