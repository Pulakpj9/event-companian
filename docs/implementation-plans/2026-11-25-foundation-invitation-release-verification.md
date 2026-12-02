# Foundation invitation worker release verification

- **Status** — Implemented in the checkout. Hosted acceptance open.
- **Created / updated** — 2026-11-25
- **Owners** — Platform release and observability, with Identity owning the worker
- **Related decision** — [Rollout evidence](2026-11-25-foundation-rollout-evidence.md)

## Recommendation and requirements

Extend the existing Linux image smoke and Grafana query tests. The release smoke already runs the API and diagnostic worker from the production image against a migrated disposable database. It never starts the opt-in invitation worker. The Grafana test generator proves aggregation of active outcomes and empty input, but does not verify idle counters or failed scrape visibility.

Release operators need to know whether the packaged invitation entry point starts with its runtime dependencies, serves its loopback metrics, and exits cleanly. Monitoring operators need to distinguish an idle worker from an absent or failing scrape. Success is a CI failure when any of those assertions fail. The value is release risk reduction. No direct revenue or measured cost savings have been established.

## Architecture and scope

Keep verification inside the existing CI and observability tooling. Identity continues to own invitation submission and reconciliation. Platform runs the built worker against the same empty CI database used by the image smoke and supplies synthetic configuration. No invitations, real mail, credentials, schema changes, new dependencies, public API changes or deployment changes are needed. The gateway must be unreachable and receive no work. Bound all network probes and wait loops. Treat a missing metrics listener, invalid metric output or failed shutdown as a smoke failure. Verify that Grafana's scrape series preserves a down invitation target and excludes unrelated jobs, and that zero activity remains visible after enough scrapes.

Starting a production worker in staging would prove more but requires an approved gateway and operating environment. Duplicating the local gateway rehearsal in the image smoke adds TLS setup and delivery behavior already covered elsewhere. The narrower empty-queue smoke catches packaging and process lifecycle regressions with the current CI resources. Tests add one ephemeral worker process and fixture series. No production traffic or latency changes.

## Sequence and ownership

| Task | Scope | Exclusive paths |
| --- | --- | --- |
| A | Launch and verify the packaged invitation worker in existing CI smoke | `tools/ci/container-smoke.sh` |
| B | Test idle and failed scrape behavior in the checked-in Grafana queries and clarify panel descriptions | `tools/prometheus/dashboard-tests.mjs`, `ops/grafana/companion-foundation.json` |
| Integration | Update rollout evidence runbook, tracker, and generated Swagger descriptions and verify the public contract | Primary |

Keep tracker statuses open for outstanding rollout acceptance. Keep dashboard layout, interactions, and accessibility behavior intact. Display release evidence through the existing task summary. Swagger continues to describe the same optional HTML and JSON endpoints. The worker listener stays outside public Swagger.

## Verification and rollout

Run shell syntax validation, the Grafana query generator and promtool where available, focused Swagger and tracker contracts, then repository lint, typecheck, build and test suites. Hosted Linux Docker remains the acceptance environment for the full image smoke. Live staging metrics and mail acceptance require the deployed gateway, hosted scrape configuration, and authorized operators. Roll back the smoke, tests and docs independently. Missing live evidence leaves all current rollout gates open. Checkout grants, delivery-time consent integration and privacy fulfillment depend on their existing product and ownership decisions.

## Implementation outcome

OpenCode DeepSeek V4.1 Flash Free extended the image smoke. Devin SWE-2 Flash Medium added Grafana query coverage in parallel. The primary integrated the release evidence, project tracker and generated invitation OpenAPI. The Swagger clarification was placed on the invitation creation operation. It states that the response has no delivery status, preserving the current schema and the existing project-progress contract.

- `npm run lint`, `npm run typecheck` and `npm run build` passed.
- The three focused Swagger, dashboard and Identity contract files passed nine tests. `npm run test:contract -- --maxWorkers=1 --testTimeout=15000` passed 23 tests.
- `npm test -- --maxWorkers=2` passed 244 tests. `npm run test:integration -- --maxWorkers=1` passed 29 tests on PostgreSQL 19. Hosted CI uses PostgreSQL 18.
- Bash syntax validation and staged and unstaged Git whitespace checks passed. Promtool 3.16.0 passed the scrape configuration, six alert rules and all generated Grafana query tests.
- The built API served the exact tracker, dashboard HTML and generated OpenAPI. The built invitation worker started against an empty migrated PostgreSQL database and served all seven zero-initialized outcome counters.

Docker was unavailable locally. Running the Linux image smoke, verifying clean SIGTERM inside the container and collecting hosted release evidence remain open. The local process startup check verifies metrics only. No rollout status was advanced.
