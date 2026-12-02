# Foundation Swagger contract coverage

- **Status:** Implemented and verified locally
- **Date:** 2026-11-21
- **Owner:** Platform HTTP, Identity and Events
- **Decision:** Document the existing route behavior through Fastify response schemas.

## Recommendation and outcomes

Complete Swagger error-contract coverage for Identity and Events. Current handlers expose an observable 401 MFA challenge, validation and authorization responses that are missing from most OpenAPI operations. The outcome is accurate client integration and regression coverage. Track whether generated contracts preserve status, headers and error bodies. There is no standalone revenue case.

## Design and critical review

Keep current routes, middleware, request fields, error messages, and runtime permissions. Use TypeBox response schemas in route declarations. A shared HTTP schema for common bearer challenge errors is acceptable if it avoids coupling application layers. Model 401 as a plain message or a literal MFA_REQUIRED code plus message only where MFA applies. Document WWW-Authenticate with Fastify Swagger response-header support discovered in the installed package. Bodyless responses should stay bodyless. Add realistic operation descriptions for B2B requirements, invitation effects and privacy transitions. Document actual applicable validation, auth, conflict, unavailable and unexpected failures rather than claiming outcomes that do not apply. Existing 401 and other live response bodies must survive response serializers. No data or event changes, migration, new network calls or dependencies. Manual edits to generated JSON would drift and were rejected.

## Sequence, verification and rollback

Delegate source changes only in Identity and Events route files and a narrowly scoped shared HTTP schema if needed. Own a dedicated HTTP contract test and the API contract document. Check generated OpenAPI with Identity and Events registered, response schemas, 401 headers and 204 empty body, and exercise representative ordinary and MFA 401s over HTTP. Run lint, types, build and contract tests. Deployment uses the normal app rollout and the docs opt-in. Revert route metadata if generated clients find a compatibility issue. Phase acceptance depends on reviewing existing response shapes and tests. Update the dashboard only from the primary coordinator after verification.

## Implementation outcome

Devin SWE-2 Flash Medium implemented and revised the route contracts. Primary review identified that Fastify can parse payloads on POST and DELETE without declared body schemas. The follow-up verified and documented 413 and 415 for those handlers and exercised the Events MFA challenge over HTTP. Route behavior was preserved, including empty 204 responses. No schema or migration changes.

Primary verification passed lint, typecheck, build, all 14 HTTP contract tests and all 16 integration tests on disposable PostgreSQL after the revision. The initial full check also passed 48 unit tests and reported zero dependency vulnerabilities. The dashboard item is complete.
