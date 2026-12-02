# Foundation operations safeguards

- **Status** — Implemented
- **Created** — 2026-11-23
- **Owners** — Identity and Platform Operations

## Recommendation and outcomes

Give a deployment scheduler a bounded cleanup command using the existing Identity function, and put the actual Grafana dashboard queries under the existing pinned Prometheus test workflow. The current CLI requires a fresh process for every 100 deleted rows. The earlier dashboard query check used temporary fixtures, so later edits could regress the no-traffic and replica semantics without triggering CI. Acceptance is a capped cleanup invocation with a verified count and reproducible promtool checks that fail on query regressions. No production backlog size, revenue impact or scheduling SLA is assumed.

## Identity command

Keep `npm run invitations:cleanup` with no arguments as one batch and keep its successful JSON shape `{"deleted": n}`. Accept one optional argument, `--max-batches=N`, with canonical integer 1–10. Validate before reading the database config. Run the existing restricted cleanup statement sequentially in separate autocommit transactions. Stop at the first zero or the cap. Sum completed deletions. If a batch throws, stop, preserve the original sanitized error classification and exit nonzero. Report the aggregate only on success. Document that previously completed batches remain committed and a zero count can reflect locked rows. Retry on the next scheduler invocation. The database bounds each statement to 100 deletions and the pool has a five-second statement timeout. The application adds a ten-statement ceiling, with at most 1,000 deletions per run. No guarantee of scan work, wall time, scheduling cadence or delivery.

Use the existing Kysely cleanup function and add a small unit-tested batch loop with a one-batch callback boundary. Test no-argument compatibility and validation in the compiled CLI, and loop behavior with bounded positive results, zero, and partial failure. The existing PostgreSQL suite already tests the underlying restriction, concurrency, and data preservation. Document scheduler command, effective privileges, bounded retries and deployment-owned cadence in the existing runbook. A runtime timer would couple the worker to credentials and maintenance policy. A deployment scheduler can invoke the CLI with the existing restricted role. Roll back by returning scheduler invocations to the no-argument command.

## Grafana contract

Extract the real panel expressions from `ops/grafana/companion-foundation.json` with a small Node standard-library script. Emit a promtool test file as JSON, accepted as YAML by promtool. Detect missing queries for the tested panels and evaluate all time-series targets with empty input to catch syntax errors. Substitute only Grafana's `$__rate_interval` with `5m`. Assert the 5xx share has no sample without eligible traffic, yields zero for healthy traffic with health-route failures excluded, and gives the expected nonzero share for mixed traffic. Assert queue depth uses one database count even across two worker replicas. Use stable panel and query identities already in the export. Add the check to the existing observability CI job with pinned Prometheus and document its local command. Avoid duplicating PromQL in test fixtures, replacing the dashboard artifact, or adding a Grafana dependency. Deploy nothing. Roll back by reverting the check independently.

## Parallel work and verification

Run two Devin SWE-2 Flash Medium workers with disjoint paths. Identity owns the cleanup CLI, module, focused tests, and expiry runbook. Operations owns the Grafana test generator, observability workflow, and Grafana runbook. Primary owns dashboard tracking, final integration verification, and this plan. Both slices preserve HTTP behavior, and the full Swagger contract suite will run. Apply no migrations, set no schedules and assume no hosted service. Record primary validation and deployment follow-ups below.

## Implementation outcome

Two Devin SWE-2 Flash Medium agents handled the disjoint work in parallel. Primary review simplified the cleanup loop to a single batch callback and moved compiled CLI checks out of the unit suite after repeated subprocess startup exceeded the unit timeout. It also added a flat-counter Grafana fixture and corrected the panel description for idle traffic.

Lint, typecheck, build, 114 unit tests, 21 HTTP and Swagger contracts using one worker and a 30-second timeout, and 23 integration tests on disposable PostgreSQL passed. The compiled CLI removed 1,000 of 1,005 expired intents at the ten-batch cap. A default run removed the remaining five and preserved all parent invitations and the live delivery. A forced second-batch failure kept only the first batch committed, emitted the sanitized error and recovered on retry. Invalid arguments failed before reading database configuration. The scratch databases were removed.

Prometheus 3.16.0 passed config validation, alert rule syntax and behavior, and the generated dashboard query cases. A temporary dashboard copy that summed shared queue gauges failed the regression test. The dependency audit reported zero vulnerabilities. Hosted Grafana import, the actual CI runner, and maintenance scheduling remain unverified. No HTTP route or schema changes were required.
