# Foundation PostgreSQL upgrade regression

- **Status:** Implemented and verified locally
- **Date:** 2026-11-22
- **Owner:** Platform persistence
- **Decision:** Exercise the previous schema revision in the existing PostgreSQL integration suite.

## Recommendation and evidence

Foundation requires both fresh install and upgrade. The suite currently exercises fresh apply and repeat. The prior manual drill proves restore but does not give CI a reproducible forward-upgrade regression. Use the existing disposable TEST_DATABASE_URL and Kysely migrator. Verify an invitation created at revision 011 is assigned a stable ID and continues to work after revision 012. This protects client continuity and migration rollout without introducing new infra.

## Design, alternatives and risk

Modify the first existing integration test to migrate only through revision 011 using a scoped test migration provider or the existing provider with an optional target if truly needed. Prefer keeping the production migrator unchanged. Seed one synthetic organisation, membership and pending token hash before revision 012, apply the production migrateDatabase path, verify stable ID and original redemption behavior and verify rerun as no-op. Maintain existing fresh install coverage by retaining a separate fresh-package smoke where feasible without creating extra DBs unsupported by CI. At minimum the test begins on an empty CI DB and applies the whole chain in order. Prevent cross-test fixture interference. No route, DB schema, dependency, or CI workflow changes. Document any assumptions about ordering and fixture retention. Rollback removes the test only.

## Acceptance

Run lint, typecheck and the integration suite on a fresh disposable PostgreSQL. The primary will verify coverage and tracker completion. The upstream migration remains immutable. Swagger has no contract changes from this slice.

## Implementation outcome

Devin SWE-2 Flash Medium implemented the regression and review follow-up. The test seeds an invitation at revision 011, applies revision 012 and any later registered migrations through the production runner, confirms stable ID, redemption and audit, and verifies a no-op rerun. The migration registry is read-only. The original fresh database precondition remains. No schema or Swagger changes were needed.

Primary verification passed lint, typecheck, build, 66 unit tests, 16 HTTP contract tests with --maxWorkers=1, 17 PostgreSQL integration tests on a fresh disposable database, and npm audit --audit-level=high (zero reported vulnerabilities).
