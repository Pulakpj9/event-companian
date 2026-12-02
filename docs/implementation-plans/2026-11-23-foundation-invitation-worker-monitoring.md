# Feature implementation plan: Invitation worker monitoring

- **Status:** Implemented and verified locally
- **Author:** Codex
- **Created and last updated:** 2026-11-23
- **Request:** Continue Foundation implementation and maintain the dashboard and Swagger
- **Ownership:** Identity delivery outcomes, Platform metrics transport and operational dashboards
- **Decision record:** This plan extends the existing loopback metrics architecture

## Recommendation and product value

Expose aggregate submission and reconciliation outcomes through the existing loopback metrics server. Operators currently have fixed log lines and a separate queue snapshot. Neither gives the existing Grafana dashboard a time series of ambiguous submissions and subsequent confirmations across replicas. Success is a working scrape and a query that sums worker rates by operation and outcome. The benefit is diagnosis during deployment rehearsal. Live incident frequency, traffic, support cost and revenue impact are unknown.

Logs remain the recovery detail for individual processes. A scrape-time database query would add load and permissions and would measure backlog rather than outcomes. A new hosted monitoring dependency is unnecessary. Defer paging and thresholds until a deployment has a working collector and representative traffic.

## Design and failure behavior

Reuse the Identity worker observer and the existing Platform metrics listener. Set optional `INVITATION_WORKER_METRICS_PORT` using the existing port parser. Start after the migration check, bind to 127.0.0.1 and close the listener before destroying the pool. Make pool destruction unconditional even if listener shutdown fails. Configuration and startup errors use the existing sanitized failure path. Metrics use a process-local registry and make no database or gateway calls. No new schema, grants, dependencies, queue processing behavior, or public endpoint.

Increment `companion_invitation_delivery_outcomes_total{operation,outcome}` once per observed outcome. The seven series are submission `confirmed`, `stale`, `preparation_failed`, `uncertain`, and reconciliation `confirmed`, `stale`, `uncertain`. Seed each valid pair at zero. Idle iterations emit no outcome. Keep identifiers, addresses, tokens and exception text out of metrics. A confirmation represents gateway acceptance, not mailbox delivery. Counters reset on process restart; rates are calculated per replica before summing.

Grafana places a full-width invitation outcome time series after the diagnostic queue panels, retaining the existing datasource and spacing. Use outcome rates in operations per second and label the legend by operation and outcome. Missing optional targets produce no data, while a scraped idle worker shows zero after enough samples. Add the optional worker to the scrape-health query, leaving the two required jobs and alert/preflight contracts unchanged. Example scrape config keeps the new job commented out by default.

Refresh the generated invitation-creation Swagger description and API contract to distinguish queueing from worker processing and gateway acceptance. The HTTP status, response body and auth contracts remain compatible. The progress dashboard records the locally verified slice and leaves live activation open.

## Implementation and verification

1. Worker agent owns the metrics module, worker entrypoint and a focused listener test. Dashboard agent owns the Grafana export, query generator and Grafana runbook.
2. Primary owns configuration example, monitoring documentation, Swagger source and contract assertion, tracker and integrated review.
3. Verify metric pairs, zero initialization, increments and loopback wire response. Run promtool against the scrape configuration, rules and generated Grafana query fixtures, including two replicas and an unrelated job. Run lint, typecheck, build, unit and generated OpenAPI contract tests. Confirm the tracker reports the completed slice and leaves activation open.

Configure a distinct worker metrics port and opt in to scraping during rehearsal. Roll back by removing the optional scrape job and unsetting the worker metrics port on restart. A live Grafana import and hosted scrape remain deployment checks.

## Outcome

Two Devin SWE-2 Flash Medium subagents implemented the worker listener and Grafana query in parallel. Used the configured fallback after the earlier OpenCode provider failure. The primary integrated the collector example and updated the Swagger description, operations documentation and project tracker. No material design deviation.

- `npm run lint`, `npm run typecheck`, and `npm run build` passed.
- `npm test` passed 197 unit tests. `npm run test:contract` passed 21 tests. `npm run test:integration` passed 29 tests against disposable loopback PostgreSQL.
- The compiled worker started against a freshly migrated disposable database, served seven zero counters, then exited cleanly and closed the listener. The focused listener test also covered each observed outcome and rejected unrecognized pairs.
- Prometheus 3.16.0 validated the default and opt-in scrape configurations, the Foundation rules and the generated Grafana query tests. The invitation fixture rejected replacing replica summation with a maximum.
- The Foundation tracker marks local monitoring complete and keeps live activation pending. Hosted scrape, live Grafana import and gateway activation require the deployment environment.
