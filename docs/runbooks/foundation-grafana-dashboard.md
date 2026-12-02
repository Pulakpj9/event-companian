# Foundation Grafana dashboard runbook

Operational guide for the importable dashboard at `ops/grafana/companion-foundation.json`. It visualizes API, diagnostic worker and optional invitation worker metrics documented in `docs/runbooks/foundation-monitoring.md`.

## Scope and assumptions

- **Use one dashboard per deployment.** Import the dashboard once per environment and choose a Prometheus data source that scrapes the jobs for that deployment. A shared data source spanning multiple environments mixes their traffic.
- **Job names are pinned.** The queries select `companion-api`, `companion-worker`, and the optional `companion-invitation-worker`. Use these names in the collector configuration.
- **No hosted dependency.** The dashboard is a portable JSON artifact. Hosting Grafana, SSO, alert routing, and SLO tuning are deployment-specific and out of scope.
- **Scrape interval alignment.** Panels use `$__rate_interval`, which Grafana sizes from the dashboard time range and scrape interval. Keep the Prometheus scrape interval for both jobs consistent (for example 15–30s) and set the dashboard refresh (`1m` by default in the JSON) to at least roughly twice the scrape interval. If you change the scrape interval significantly, verify `$__rate_interval` still covers several samples.

## Import

1. In Grafana, go to **Dashboards → New → Import** (or **Import** from the dashboard list).
2. Upload `ops/grafana/companion-foundation.json`, or paste its contents into the JSON import box.
3. When prompted for the **Prometheus** data source input, select the data source for this deployment. The JSON declares a classic `__inputs` datasource placeholder named `DS_PROMETHEUS`; Grafana substitutes the chosen data source UID into every panel and query at import time. Choose the data source whose Prometheus instance scrapes this deployment only.
4. Click **Import**. The dashboard opens on a `now-6h` window with a `1m` refresh.

If the dashboard already exists in the target Grafana instance, import creates a copy rather than overwriting the original.

## Panels and interpretation

Layout runs top to bottom: scrape health, API signals, PostgreSQL pool, worker queue, invitation delivery outcomes.

| Panel | Query intent | Reading it |
| --- | --- | --- |
| Scrape status by target | `up{job=~"companion-api\|companion-worker\|companion-invitation-worker"}` per instance | `1` = healthy scrape, `0` = failing target. A **missing series** means the job/target is absent from discovery — treat as "we cannot see this component," matching the `*ScrapeJobMissing` alerts. The `companion-invitation-worker` job is **optional**: it stays absent until `INVITATION_WORKER_METRICS_PORT` is set and the scrape job is uncommented, so a missing series there is expected configuration, not an incident. The missing-job alerts and preflight cover only `companion-api` and `companion-worker`. |
| Request rate by route | `rate()` of the request counter per route, summed across API instances | Non-health throughput. Health probes and `unmatched` routes are excluded, same as the alert rules. Use the table legend's `max`/`lastNotNull` to spot hot routes. |
| 5xx share of requests | 5xx `rate()` ÷ all non-health `rate()` × 100, gated on a positive denominator | Healthy traffic with no 5xx series shows **0%**. An empty graph means there was no positive measured request rate. Check scrape status and request rate to distinguish idle traffic from missing telemetry. |
| p95 request duration | `histogram_quantile(0.95, sum by (le) (rate(..._bucket ...)))` | 95th-percentile latency across non-health routes. Buckets top out at 10s; sustained values near the top mean the histogram ceiling is being hit. |
| Pool connections by state | `max by (state) (companion_db_pool_connections)` | Worst-replica `idle`/`busy`/`limit` per API process pool. `max` is applied per state independently, so the `busy` peak and the `limit` line may come from different replicas — they are not guaranteed to describe the same pool instance. `busy` approaching `limit` plus waiting clients means pool exhaustion. |
| Pool waiting clients | `companion_db_pool_waiting_clients` per instance | Clients blocked waiting for a pool connection. Deliberately **not** aggregated — one saturated replica matters even if others are fine. Sustained `> 0` warrants investigation. |
| Queue jobs by state | `max by (state) (companion_worker_queue_jobs)` | Diagnostic outbox depth by `ready`/`leased`/`delayed`/`dead`. `max` is correct because every worker replica reports the same shared queue — `sum` would multiply it. |
| Oldest claimable job age | `max(companion_worker_queue_oldest_ready_age_seconds)` | Seconds since enqueue of the oldest `ready` job, including elapsed retry backoff. Queue wait time, not proof of a stalled worker. Red threshold at 300s mirrors `CompanionDiagnosticQueueStalled`. |
| Invitation delivery outcomes | `sum by (operation, outcome) (rate(companion_invitation_delivery_outcomes_total{job="companion-invitation-worker"}[$__rate_interval]))` | Observed invitation worker outcomes per second across replicas, split by `operation` (`submission`, `reconciliation`) and `outcome` (`confirmed`, `stale`, `preparation_failed`, `uncertain`). `rate()` runs per replica before `sum`, so a restarted worker's counter reset does not produce a spike. A `confirmed` outcome means the mail gateway **accepted** the invitation — not that the recipient's mailbox received it. All seven `operation`/`outcome` pairs are seeded at zero, so every series appears once the job is scraped; an idle worker reads `0`. |

## No-data semantics

- Grafana renders "No data" when Prometheus returns no series. The 5xx panel can be empty when there are no request series or when the measured request counters are flat. A `0%` reading requires a positive observed request rate.
- **Absent series vs. zero.** Scrape panels show nothing at all when a job disappears from discovery; a `0` line means the target exists but scrapes are failing. The alert rules distinguish these the same way.
- **Stale worker.** If only worker panels go blank while API panels stay populated, check the `companion-worker` scrape job first — the queue gauges come from the worker's own `/metrics` endpoint.
- **Invitation outcomes absent.** Enable the listener with `INVITATION_WORKER_METRICS_PORT`, then enable the scrape job in `ops/prometheus/companion.local.yml`. Check `up{job="companion-invitation-worker"}` to distinguish a missing target from a failed scrape. The rates need at least two samples in the rate window.

## Query contract tests

`tools/prometheus/dashboard-tests.mjs` (Node standard library only, no install step) extracts every time-series panel expression verbatim from `ops/grafana/companion-foundation.json` — no PromQL is duplicated in the test — substitutes Grafana's `$__rate_interval` with a fixed `5m`, and prints a promtool test spec as JSON (promtool accepts it because YAML is a JSON superset). The spec is generated at test time and never committed, so the dashboard JSON stays the single source of truth.

The spec asserts:

- **Parse/evaluate:** every extracted expression evaluates cleanly against empty input — this catches syntax errors and evaluation failures in any panel, including ones without dedicated semantic assertions.
- **5xx share, idle traffic.** Panel 3 (`5xx share of requests`, refId `A`) returns no sample for a flat request counter, even while health endpoints receive traffic.
- **5xx share, healthy traffic:** with steady 200s on `/api/v1/search` plus 503s confined to `/health/live`, `/health/ready`, and `unmatched`, the panel reports exactly `0` — health-route failures must not leak into the share.
- **5xx share, mixed traffic:** a 40/min 200 vs 10/min 500 mix reports exactly `20`.
- **Queue deduplication:** panel 7 (`Queue jobs by state`, refId `A`) reports each `state` once even when two `companion-worker` replicas export identical gauges — `max by (state)` semantics; a regression to `sum` would double the value and fail.
- **Invitation outcome aggregation:** panel 9 (`Invitation delivery outcomes`, refId `A`) sums per-replica `rate()` values grouped by `operation` and `outcome` across two `companion-invitation-worker` replicas, and excludes the same metric exported under an unrelated `job` label.
- **Idle invitation worker:** panel 9 shows zero-valued rates for the seven initialized counters after enough samples.
- **Optional invitation scrape:** panel 1 (`Scrape status by target`, refId `A`) shows a failed scrape as zero, excludes unrelated jobs, and omits the optional invitation series when its target is absent.

Panels 1, 3, 7, and 9 are referenced by their stable dashboard IDs and refIds. If the export is restructured, the generator requires those references to be updated.

### Reproduce locally

```sh
dashboard_spec=$(mktemp)
node tools/prometheus/dashboard-tests.mjs > "$dashboard_spec"
docker run --rm \
  -v "$dashboard_spec":/tmp/dashboard-tests.json:ro \
  -w /tmp --entrypoint promtool prom/prometheus:v3.16.0 \
  test rules dashboard-tests.json
rm "$dashboard_spec"
```

With promtool installed locally, use `promtool test rules "$dashboard_spec"` in place of the Docker command. The expected output is `SUCCESS`.

In CI this runs in the `prometheus-rules` job of `.github/workflows/observability.yml`: `actions/setup-node` provisions the `.node-version` runtime (no `npm install` — the script uses only `node:` builtins), the spec is written to `$RUNNER_TEMP`, and the pinned `prom/prometheus:v3.16.0` image executes `promtool test rules` against it mounted read-only.

### Limits

- **Fixed interval.** `$__rate_interval` is pinned to `5m`; the tests do not exercise Grafana's adaptive interval sizing. Keep dashboard ranges wide enough that `5m` windows stay meaningful.
- **No Grafana validation.** Import behavior, panel layout, datasource binding, and rendering are not covered — only the PromQL semantics of the extracted expressions.
- **Partial semantic coverage.** Scrape health, 5xx share, queue depth, and invitation outcomes have value assertions. The other panels are evaluated against empty input.
- **Exact float comparison.** promtool compares sample values without tolerance, so fixture increments were chosen to produce exact expected percentages; changing them may require re-verifying the expected value.

## Updating and removal

- **Update:** edit `ops/grafana/companion-foundation.json`, re-import. Grafana treats it as a new dashboard; delete the old copy manually to avoid duplicates.
- **Remove:** delete the dashboard in the Grafana UI (**Dashboards → Companion Foundation — Operations → Delete**). No collector, application, or Prometheus configuration is affected — the dashboard is read-only over existing metrics.
- To retire the repository artifact, remove its CI query check and generator along with the dashboard JSON.

## Verification done at authoring time

- JSON parses cleanly and every panel's PromQL was syntax-checked with the official Prometheus Lezer parser (`@prometheus-io/lezer-promql`).
- The 5xx-share expression was evaluated semantically with `promtool test rules` (Prometheus 3.16.0 `promql_expr_test`) against synthetic series: healthy traffic with no 5xx series returns `0`, absent request telemetry returns no sample, and mixed 200/500 traffic returns the expected share.
- The datasource binding uses the standard classic-export `__inputs`/`__requires` mechanism (same shape Grafana produces for "Export for import elsewhere"), confirmed against upstream Grafana documentation and examples; panel `uid: "${DS_PROMETHEUS}"` references resolve to the data source chosen at import.
- Metric names, label names, and job selectors were checked against `src/platform/metrics.ts` and `ops/prometheus/companion.rules.yml`.
- No live Grafana import was performed; import behavior is documented for the operator to verify against their Grafana version.
- The query contract is enforced in CI: `tools/prometheus/dashboard-tests.mjs` regenerates the promtool spec from the dashboard JSON on every push/PR and `promtool test rules` (Prometheus 3.16.0) must report `SUCCESS` — see [Query contract tests](#query-contract-tests).
