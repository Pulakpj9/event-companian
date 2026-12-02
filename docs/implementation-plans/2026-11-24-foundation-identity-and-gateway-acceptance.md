# Foundation principal and invitation gateway acceptance

- **Status** — Implemented and verified locally
- **Created** — 2026-11-24
- **Owners** — Identity and invitation delivery operations
- **Related plans** — [Staging acceptance checks](2026-11-24-foundation-staging-acceptance-checks.md), [Invitation gateway worker](2026-11-23-foundation-invitation-gateway-worker.md), [Foundation closeout](2026-11-23-foundation-closeout.md)

## Recommendation and outcome

Make two manual staging checks repeatable. Identity integrators need to detect principal splits between client registrations. Invitation operators need to verify the configured HTTPS gateway can reconcile a known synthetic attempt before worker activation. Useful acceptance is a pass or fixed failure diagnostic without printing account IDs, attempt references, tokens or provider payloads. Staging provisioning, provider delivery and operating policy remain owned by their existing rollout tracks. There is no revenue or volume claim.

## Principal continuity

Add `npm run smoke:identity-principal` using `IDENTITY_SMOKE_API_URL`, `IDENTITY_SMOKE_B2C_TOKEN` and `IDENTITY_SMOKE_B2B_TOKEN` injected via process environment. Reuse the MFA smoke URL and token validation where practical while preserving its behavior. Send exactly two sequential authorized GETs to `/api/v1/me` under the configured base path. Require each successful response to carry a UUID `userId` and compare the returned IDs. Reuse the bounded JSON preflight reader for a five-second timeout, 1 MiB cap and redirect refusal per call. Stop at the first request or schema failure. Keep raw inputs and outputs out of all diagnostics. The operator obtains tokens from the intended client registrations for the same pre-provisioned synthetic person. The response shows principal continuity. Fixture provenance establishes the client classes, and the request can provision a principal for an unseen valid token subject.

## Gateway lookup

Add `npm run preflight:invitation-gateway` using the normal gateway URL and bearer settings plus `INVITATION_GATEWAY_PREFLIGHT_INVITATION_ID` and `INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN` for a known synthetic attempt accepted by the staging provider. Validate both as canonical lowercase UUIDs before any request. Call only the existing HTTPS adapter's lookup with the two references. It supplies the standard five-second deadline, 1 MiB cap, redirect refusal and exact accepted-response validation. A matching acceptance prints a fixed success and every other outcome exits nonzero with a fixed diagnostic. Perform no POST, queue mutation, database access or send. Operators continue with the transport and mailbox acceptance checklist after this lookup.

## Boundaries and critical trade-offs

Both tools exercise existing contracts and keep validation at the operator boundary. No schema, public API behavior, permissions, dependency, or external event changes. Keep the existing manual procedures for fixture preparation and evidence. Reusing the worker adapter checks its real network path. A generic gateway health endpoint could succeed even if authenticated reconciliation is broken. Comparing local JWT claims could miss a split in persisted principals. Avoid automated fixture creation or provider sends in these commands. One invocation issues at most three requests across both commands, with bounded response resources and no retry. Safe to rerun on the same provisioned fixtures.

## Sequence, delegation and verification

Copilot owns the principal CLI, its module, focused tests, Identity runbook and any narrow reuse within the MFA smoke module. OpenCode owns the invitation gateway check, its entrypoint, focused tests and invitation runbook. The primary owns package scripts, README, tracker, Swagger and final integration. Verify invalid configuration, malformed responses, mismatched IDs, failed acceptance, no second read on a failed first read and GET-only behavior with synthetic fixtures. Run focused tests, lint, typecheck, build, unit and contract suites, then compiled loopback or local HTTPS smoke checks. Roll back each CLI and its documentation independently. Track local verification separately from hosted rollout evidence.

## Implementation outcome

GitHub Copilot Auto implemented principal continuity while OpenCode DeepSeek V4.1 Flash Free implemented the invitation gateway preflight. Primary review shared the existing Identity smoke validation between the two Identity commands and normalized UUID casing before comparison. OpenAPI now documents cross-client principal resolution and first-use provisioning on `GET /api/v1/me`. The tracker records both local checks and carries forward the six open rollout and product gates.

- `npm run lint`, `npm run typecheck`, `npm run build` and both Git whitespace checks passed.
- The focused Vitest run passed 47 tests. `npm test` passed 244 tests and `npm run test:contract` passed 21 tests.
- `npm run test:integration` passed 29 tests on disposable PostgreSQL 19. CI targets PostgreSQL 18.
- Compiled loopback checks passed for matching and split principals using the Fastify route with synthetic verifier and service fixtures. A locally trusted HTTPS fixture verified authenticated, bodyless gateway lookups and rejection of a non-accepted result. The served dashboard, tracker and generated OpenAPI passed.
- `npm audit --audit-level=high` reported zero vulnerabilities.

Hosted acceptance still requires the intended issuer tokens, staging API and a provisioned synthetic person, and a deployed invitation gateway with a known accepted synthetic attempt. Record mailbox delivery independently before worker activation.
