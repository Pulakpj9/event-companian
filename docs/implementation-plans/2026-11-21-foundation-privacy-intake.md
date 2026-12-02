# Foundation privacy request intake

- **Status:** Implemented for intake
- **Owner:** Identity and Organisations
- **Parent:** [Backend plan](./2026-11-20-companion-backend-architecture.md)
- **Related decision:** [Privacy and consent](../architecture/05-security-scalability.md#4-privacy-and-consent)

## Recommendation and boundaries

Give both clients authenticated self-service intake and status for export and deletion requests. The user sees that the request awaits review. Track submission success and time awaiting review once Operations owns fulfillment. Keep the existing bearer identity and derive ownership from the authenticated principal. Store only request kind, source client, timestamps and status. The intake does not grant access to an export or authorize deletion.

## Design and trade-offs

Use one open request per principal and kind, enforced by a partial unique index. Serialize submission and cancellation on the principal row, so concurrent retries return the existing request. A canceled request remains visible by ID and a later submission can create a new request. Keep terminal state and timestamp consistent. A small dedicated table gives durable status without a generic case engine. Automatically exporting or deleting data would require approved retention, identity verification, scoped delivery and cross-domain handling.

## Implementation and verification

Apply additive migration 010, extend the Identity plugin, and verify ownership, duplicate submissions, cancellation, resubmission and migration behavior against PostgreSQL. Run the standard lint, type, build, unit, contract and integration checks. No new external dependencies. Roll back the binaries and retain request records. Production fulfillment still requires Operations review tools, verified requester identity, retention decisions, and domain-specific export and deletion handlers.

## Outcome

Implemented authenticated submission, open-request listing, lookup by ID and idempotent cancellation. Cancellation records a timestamp, and status is derived from that timestamp. No user data is released or deleted by intake.

Lint, type-check, build, 47 unit tests, 9 HTTP contract tests and 14 PostgreSQL integration tests passed. The dependency audit reported zero vulnerabilities. Migration 010 was tested on a fresh disposable database. The configured development database and hosted deployment were outside this validation.
