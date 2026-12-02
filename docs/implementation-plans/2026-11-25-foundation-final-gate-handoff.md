# Foundation final gate handoff

- **Status** — Handoff implemented. Seven Foundation gates remain open.
- **Owners** — Platform, Identity, Commerce and product policy owners
- **Related plans** — [Closeout](2026-11-23-foundation-closeout.md), [Rollout evidence](2026-11-25-foundation-rollout-evidence.md)

## Recommendation and acceptance

The seven open tracker rows need live acceptance evidence or owning product decisions. Advance operator readiness and clarify the existing public contracts. The operator should be able to tell what closes a gate, where to record evidence and how to stop a failed invitation canary. Measure readiness by coverage of all seven rows with a concrete closure signal. No evidence supports a revenue claim. Starting server-side fulfillment, grant issuance or marketing delivery now would force unresolved ownership and policy choices.

## Scope and implementation

Platform owns deployment evidence for release, identity, monitoring and invitation activation. Identity owns privacy intake and consent decisions. Commerce owns transaction participant or grant authority alongside checkout. Entry points and authority remain unchanged. Use existing runbooks, commands and API schemas. Keep staging and policy gate statuses open until accepted. The public tracker should identify prerequisites without containing operator records, credentials or personal data.

| Track | Owned paths | Acceptance |
| --- | --- | --- |
| A | `docs/runbooks/foundation-invitation-expiry.md` | An operator can stage a controlled invitation canary, record independent outcomes, stop on failure, and preserve unresolved attempts |
| B | `docs/runbooks/foundation-closeout-gates.md` | Map exactly seven tracker rows to the existing verification commands, owners and required decisions or evidence |
| Integration | Tracker, Swagger route metadata and contract checks, this plan | Local dashboard serves revised summaries and OpenAPI describes the applicable user-facing semantics |

## Alternatives, security and rollout

Reuse the operator commands and drill artifacts already in the repository. A new orchestration pipeline is premature without the deployment platform and identity configuration. Live or destructive actions require approved fixtures and operator access. Keep tokens, mailbox contents and privacy records out of shared evidence. Ambiguous invitation attempts need provider reconciliation and should retain their state if a canary stops. Roll back this documentation independently. No database, API payload, event, metrics or capacity change.

## Validation and closeout

Run focused contract checks, build and lint. Verify the running dashboard and generated Swagger and review the proposed evidence map against the seven tracked tasks. Record actual checks and remaining gates here.

- `npm run build`, `npm run lint`, and `npm run typecheck` passed.
- `npm run test:contract -- --maxWorkers=1 --testTimeout=15000` passed 23 tests, including the dashboard summary metadata and privacy intake descriptions.
- `npm test -- --maxWorkers=2` passed 244 tests.
- `npm run test:integration -- --maxWorkers=1` passed 29 tests against disposable PostgreSQL 19. Hosted CI uses PostgreSQL 18.
- Rebuilt and restarted the local API from the existing configuration. Readiness, dashboard HTML, Swagger UI and generated JSON returned HTTP 200. The live tracker shows 51 of 58 Foundation tasks complete. All seven open statuses were preserved.
- The local API does not have Identity configured. Its Swagger describes the enabled routes. The Identity-enabled contract test verifies the privacy operation description.

Hosted release, identity, monitoring and gateway checks require the respective deployment environments. The checkout, production sender and approved privacy policies remain external prerequisites. No live provider or mailbox checks were run.

OpenCode DeepSeek V4.1 Flash Free delivered the [staged invitation canary](../runbooks/foundation-invitation-expiry.md#staged-invitation-canary). Primary review clarified the lookup evidence required after an ambiguous submission. The invitation delivery gate remains open.

Devin SWE-2 Flash Medium delivered the [seven-gate handoff](../runbooks/foundation-closeout-gates.md) in parallel. Primary review aligned the closure criteria with the tracker and linked the runbook from the README.
