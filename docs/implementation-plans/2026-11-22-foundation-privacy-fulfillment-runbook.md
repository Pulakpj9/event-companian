# Foundation privacy fulfillment operator runbook

- **Status** — Implemented
- **Owner:** Identity, Operations, Legal
- **Date:** 2026-11-22
- **Decision:** Document intake and triage and define the gates for later fulfillment.

## Problem and outcome

Requesters can open and cancel export or deletion requests, and operators can acknowledge triage through private PostgreSQL functions. Acknowledgement does not start fulfillment. Operators need precise escalation and evidence requirements to avoid releasing data or destructively deleting records without an approved process. The pilot can measure time to triage, aged open requests, and handoff gaps. No production SLA or legal determination is assumed.

## Design, boundaries, and trade-offs

Document the implemented states and exact CLI behavior, operator grants, cancellation race, retry outcomes, and the minimum sanitized escalation record. Identify decisions owned by Legal, Product, Security, and owning domains before enabling verification, exports, or deletion. Cover scope inventories, legal holds, immutable finance/audit exceptions, delivery, recovery/backup and audit evidence as decisions and acceptance tests. Keep raw profile/contact information and tokens out of case records. State explicitly that no artifact delivery, deletion, status mutation beyond triage, background processing, or approval automation is implemented. A policy engine requires approved requirements and is premature. A runbook is reviewable and can evolve without migrations or dependency changes.

## Acceptance and rollback

Verify each operational command, authorization assumption, and state against current code and focused tests. Document human escalation and rollback by revoking review grants. No live privacy data, provider calls, API changes or new schema. Primary reviews and keeps fulfillment pending on the dashboard.

## Outcome

The [operator runbook](../runbooks/foundation-privacy-fulfillment.md) covers requester states, restricted operator commands and deployment grants, cancellation races, evidence handling and the approval gates for export and deletion. Devin SWE-2 Flash Medium drafted and corrected the runbook after OpenCode was unavailable. Primary review checked the corrected guidance against the Identity routes, the operator CLI and migration 011. Triage notes are limited to sanitized identifiers and timestamps, and pending-review age is the only age measure available to the reviewer.

Primary verification passed 16 HTTP contracts and 22 disposable PostgreSQL integration tests, including requester cancellation and restricted operator review. No API or schema change was required. Legal and product approval, verification, export delivery, retention and coordinated deletion remain open.
