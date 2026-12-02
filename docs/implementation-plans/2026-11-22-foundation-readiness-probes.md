# Foundation enabled-module readiness probes

- **Status:** Implemented and verified locally
- **Owner:** Platform HTTP
- **Date:** 2026-11-22

## Recommendation and scope

Make GET /health/ready reflect whether PostgreSQL has the relations and key migration-added columns needed by enabled API modules. Today it checks a subset of them, so some incomplete deployments can pass readiness. Keep the response and liveness behavior. Success is a missing enabled relation producing a sanitized 503, with disabled features imposing no feature-specific readiness requirement.

## Design and trade-offs

Move the API bootstrap probe into a focused Platform adapter if helpful. Verify Identity organisation, membership, invitation, audit, personal settings and privacy relations; Events and revision relations; Discovery public documents and the consumer inbox when Events is enabled; provider inbox when enabled; baseline platform outbox. Prefer the existing Kysely lightweight SELECT ... LIMIT 0 probes, or one bounded statement that genuinely verifies those relations and access. Keep configurable features isolated, use current pool and statement timeouts, and describe readiness limitations: no IdP/provider reachability or write probes. Do not change migrations, roles, metrics or dependencies. Metadata-only existence checks can miss access problems. A production startup auto-migration defeats the existing deploy sequence. Swagger should describe both status responses and PostgreSQL/schema-readiness semantics. Rollback is code-only.

## Sequence and verification

Delegate API composition, Platform readiness/health declaration, focused tests and only health-related API docs if needed. Prove enabled vs disabled checks and sanitized 503 without production DB. Existing integration outbox test file belongs to Commerce. Primary owns progress tracker, review and independent test runs. No new endpoints or schema migrations.

## Implementation outcome

Devin SWE-2 Flash Medium implemented this slice. The API now checks the baseline and enabled feature tables and columns. Swagger documents the existing 200 and sanitized 503 responses. A compiled HTTP smoke test on disposable PostgreSQL confirmed all-enabled readiness and checked that missing enabled relations and columns fail while disabled features remain ready. Each relation uses a bounded SELECT; provider reachability and write readiness are outside this check.

Primary verification passed lint, typecheck, build, 73 unit tests, 16 HTTP contract tests with one worker, all 18 PostgreSQL integration tests on a disposable database, and the dependency audit with zero reported vulnerabilities.
