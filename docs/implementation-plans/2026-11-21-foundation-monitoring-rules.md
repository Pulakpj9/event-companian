# Feature implementation plan for Foundation monitoring rules

- **Status:** Implemented and verified locally
- **Created and updated:** 2026-11-21
- **Owner:** Platform Operations
- **Related decision:** [Observability baseline](../architecture/05-security-scalability.md#10-observability) and [runtime instrumentation](./2026-11-21-foundation-observability.md).

## 1. Executive recommendation

Provide deployable Prometheus alerting rules, synthetic rule tests, and an operator runbook for the existing runtime signals. Keep alert delivery and dashboards tied to the future hosted deployment.

## 2. Problem statement and product outcomes

The existing scrape listeners emit data but offer no tested starting point for detecting degradation. Operators need to distinguish unavailable scrapes, sustained API failures and a stalled worker queue. First value is the ability to verify rules offline and identify the first diagnostic checks without needing production traffic. Pilot metrics are alert noise, time to detect and recover, and actionable incidents. Thresholds are starting values and no business savings or SLA is assumed.

## 3. Codebase and service boundary

The Platform owns existing loopback API and worker listeners. The API histogram has route, method and status labels. The worker queue gauges have shared PostgreSQL state for the diagnostic queue. Read the existing series and keep tenant and customer identifiers out of labels. No runtime dependency, schema, auth behavior, or public API change is needed.

## 4. Technical design

Add checked-in Prometheus rule YAML and promtool fixture YAML under ops/prometheus. Standardize documentation and rule selectors on companion-api and companion-worker scrape jobs. Detect per-target down scrapes for five minutes and globally missing job series for five minutes separately so a relabel/configuration mistake is visible. Detect API 5xx rate above 5 percent over five minutes, with an aggregate traffic floor of 60 observations in the same window and ten minutes sustained. Exclude health and unmatched routes with verified existing route labels and avoid division by zero. Aggregate counter rates after calculating them per time series. Detect diagnostic oldest-ready age over 300 seconds for five minutes, using max over worker replicas. Define explicit labels, actionable annotations and runbook guidance. Thresholds are pilot warnings, not production SLOs. Diagnostic lag only covers the current diagnostic worker.

Verify with promtool check rules and test rules. Cover pre-threshold and firing times, a low-traffic denominator, replica-duplicated queue gauges, healthy and absent/down scrapes. Use bounded rule signals, aggregate HTTP and worker alerts within one deployment, and document stale-target semantics. Add a hosted-independent CI rule check with a pinned Prometheus container version compatible with the fixture; limit CI file permissions to existing read-only. Keep scrape endpoints on loopback and document local collectors and routing requirements. Roll back by removing the rule file from the collector and reloading Prometheus. No new Swagger paths are expected. Verify existing Swagger contract tests and record this explicitly. Update the project tracker with a separate completed rule and runbook task after validation while leaving the parent monitoring rollout in progress.

## 5. Critical review and alternatives

Manual PromQL snippets alone cannot be checked consistently or provide continuous detection. A dedicated application polling job duplicates the monitoring platform and increases app failure coupling. A full Grafana stack and paging policy requires hosting and operator ownership. Ship provider-portable rules and tests now. Treat missing data as a scrape or telemetry incident, never as proof of healthy API traffic.

## 6. Implementation sequence, testing and ownership

Use one coding worker with disjoint ownership from the primary reviewer. Implement rule and test files, CI and runbook, then update README and the tracker. The primary model reviews expressions against actual metric labels, examines CI trust and failure behavior and runs verification. Run promtool checks and npm run test:contract, and run lint/typecheck/build if any application source is changed. No database migration or new dependency is required.

## 7. Rollout and open work

The hosted collector, dashboard, alert routing, operator ownership and pilot threshold tuning are open. Configure route labels and job names exactly as documented. Keep environments isolated or use separate rule evaluation scopes. No release gate or production status changes from this slice alone.

## 8. Implementation outcome

Devin SWE-2 Flash Medium implemented the rules, fixtures, read-only CI workflow, runbook, and tracker update after OpenCode's CLI health check timed out. A separate Devin assignment resolved the primary review findings about queue age, scrape staleness, runbook links, aggregation, and regression coverage for excluded routes. The primary model reviewed the final files and made no application code changes.

- Promtool 3.16.0 passed rule syntax validation for six alerts and all seven synthetic scenarios. Docker Hub returned HTTP 200 for the pinned image manifest. The GitHub Actions workflow itself was not run locally.
- The HTTP contract suite passed 11 tests, including Swagger and the dashboard. Lint, type check, build, tracker status and unique ID checks, runbook anchor checks, and the whitespace diff check passed.
- No new or modified API contract required a Swagger update. The tracker marks the rules and runbook complete and retains the monitoring rollout in progress.
- Hosted collection, dashboards, paging, external monitoring of the collector, and pilot threshold tuning remain open. API documentation traffic is included in the 5xx rule when enabled. This rule does not measure public API availability during low traffic.
