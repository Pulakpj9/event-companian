# Foundation release regressions

- **Status** — Implemented and verified locally
- **Created** — 2026-11-24
- **Owners** — Identity persistence and Platform API contracts
- **Related plans** — [PostgreSQL upgrade regression](2026-11-22-foundation-upgrade-regression.md), [Invitation confirmation](2026-11-23-foundation-delivery-confirmation-and-rule-preflight.md), [Foundation closeout](2026-11-23-foundation-closeout.md)

## Recommendation

Put the previously manual 016-to-017 upgrade proof into the existing PostgreSQL CI suite. Operators need evidence that existing unresolved work stays fenced and a restricted queue status grant survives an upgrade. Also guard the opt-in documentation and dashboard contract used by integrators to see which modules are available. The acceptance measure is a reproducible migration and contract test under existing CI commands. Live rollout and policy approvals still require separate evidence.

## PostgreSQL

Extend the existing first integration case to start at revision 011, seed the existing invitation, migrate to 016, then create revision-016 fixture state for an unresolved encrypted delivery with a start marker. Grant queue status execution to a synthetic no-login role. Apply revision 017 through the production migration runner and verify the encrypted row and marker survive, new attempt and confirmation fields are null, the legacy attempt can neither be reclaimed nor confirmed by an unrelated UUID, and the explicit grant survives. Verify the second run is a no-op and the original acceptance and audit assertions still pass. Keep the following empty-queue test independent of fixture leftovers. Clean up the synthetic role and fixture state using the existing disposable database conventions. Read and write only a disposable test database. Add no migration.

## Dashboard and Swagger

Test that the generated OpenAPI reflects actually enabled modules and that the dashboard and feed remain opt-in. Assert the generated tracker response schema describes the status values its wire payload uses and compare the served data against the checked-in source without pinning task IDs or counts. Use the existing Fastify contract harness. Keep public HTTP behavior and dashboard UI unchanged, and clarify status meanings in generated route metadata if needed. Runtime work and staging credentials stay outside this regression slice.

## Alternatives, integration and rollout

A manual upgrade drill remains useful for releases, but it can miss regressions between drills. Extending the existing migration test keeps one database lifecycle and requires no new runner or credential. A static Swagger copy would risk describing routes a deployment did not register. Both regressions use synthetic fixtures, leave production runtime behavior intact, add no dependency, and run in the existing CI suites. The primary owns tracker, plan, API metadata and final verification. Copilot owns the PostgreSQL integration test and OpenCode owns the HTTP contract tests, with disjoint file ownership. Run focused tests before lint, typecheck, build, unit, contract and PostgreSQL integration. Revert either test independently if necessary.

## Implementation outcome

GitHub Copilot Auto extended the migration test while OpenCode DeepSeek V4.1 Flash Free added the Swagger contract cases. Primary review preserved the earlier acceptance checks, verified status access as both a granted operator and an unprivileged role, and limited role cleanup to the fixture grant and roles. The stronger Swagger assertion showed that TypeBox emitted the enum without an explicit type, so the route now declares the existing values as strings. The tracker updates the existing task summaries and keeps all six open rollout and product statuses.

- `npm run test:integration -- -t revision-011` passed the focused 011-to-016-to-017 upgrade regression. `npm run test:integration` passed all 29 tests on a separate fresh database on disposable PostgreSQL 19. CI targets PostgreSQL 18.
- The focused Swagger and dashboard run passed four tests. `npm run test:contract` passed 23 tests and `npm test` passed 244 tests.
- `npm run lint`, `npm run typecheck`, `npm run build` and the compiled documentation and dashboard smoke check passed.
- `npm audit --audit-level=high` found zero vulnerabilities. Promtool 3.16.0 validated the local configuration and passed the alert rule and generated Grafana query tests.

These changes add coverage to the existing CI commands. The hosted CI run and staging rollouts still need their own evidence.
