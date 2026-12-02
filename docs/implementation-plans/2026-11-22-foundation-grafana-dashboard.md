# Foundation Grafana operational dashboard

- **Status:** Implemented and verified offline
- **Date:** 2026-11-22
- **Owner:** Platform Operations
- **Decision:** Ship a portable Grafana dashboard artifact sourced from the existing Prometheus series.

## Recommendation and outcomes

Give operators an importable single-deployment dashboard that answers whether API and worker telemetry are present, whether API latency and errors are rising, and whether PostgreSQL pool or diagnostic queue pressure needs attention. Deployment-specific hosting, access, alert routing and SLO tuning are separate. Measure operator ability to identify an incident during the pilot. No revenue forecast applies.

## Design, boundaries and trade-offs

Create a classic Grafana dashboard JSON under ops/grafana and a short import and panel interpretation guide under docs/runbooks. Prompt for an existing Prometheus data source on import, pin job selectors already documented as companion-api and companion-worker, and scope one data source to one deployment. Use maintained Grafana core panel types only. Include scrape health by instance, request throughput, 5xx percentage with no-data distinguished from zero, p95 using histogram_quantile with le aggregation, waiting clients per API instance, diagnostic queue by state with max across worker replicas, and oldest-ready age with max. Match rule exclusions for HTTP panels, calculate rates before aggregation, and avoid treating no samples as healthy. Use Grafana rate interval consistent with scraper configuration and label units. UI hierarchy starts with scrape status and API signals, then pool and worker. Keep labels and legends readable. No app changes, dependencies, DB, network deployment or API routes. A hosted vendor integration would add configuration and credentials. A new custom endpoint would duplicate existing metrics.

## Implementation, verification and rollout

Delegate only ops/grafana and a new dashboard runbook. Validate JSON structure, panel IDs, datasource references, metric labels and PromQL using the existing promtool or safe offline syntax parsing. If possible check dashboard import in a disposable offline environment, otherwise record that limitation explicitly. Document how to import, choose a deployment-scoped source, align the scrape interval, and remove the dashboard. Do not introduce hosting or credentials. Primary reviews and verifies unaffected Swagger, then updates project tracker. Keep overall hosted monitoring rollout in progress.

## Implementation outcome

Devin SWE-2 Flash Medium delivered the dashboard and runbook and addressed primary review findings. The 5xx panel now distinguishes measured zero errors from idle or missing data, and the classic Grafana export uses a Prometheus datasource input. The primary reviewed the final JSON and checks passed for eight PromQL expressions, including synthetic healthy, idle, missing, and failing traffic evaluated with promtool 3.16.0. The initial strict expected-value assertion differed by one floating-point rounding unit and passed with promtool fuzzy comparison. All 14 HTTP contract tests passed, including Swagger and the progress dashboard. No HTTP routes changed.

The tracker marks the artifact complete and hosted monitoring in progress. A live Grafana import and hosted monitoring are unverified.
