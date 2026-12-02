# Foundation monitoring runbook

Operational guidance for the Prometheus alert rules in `ops/prometheus/companion.rules.yml`. These rules cover the Foundation runtime only: the API process, the diagnostic worker, PostgreSQL pool pressure signals, and the diagnostic outbox queue. Thresholds are pilot starting values, not production SLOs. Tune them against an observed pilot baseline before treating them as budgets.

## Scope and semantics

- Scrape jobs are named `companion-api` and `companion-worker`. The API listener (`API_METRICS_PORT`) and worker listener (`WORKER_METRICS_PORT`) are loopback-only; a local collector or sidecar must scrape them. Metrics ports must never appear in public ingress.
- `up{job="..."}` reports scrape health per target. An unreachable but still-configured target stays `up=0` and fires `CompanionApiScrapeTargetDown` / `CompanionWorkerScrapeTargetDown`. The alert does not distinguish a dead process from a hung metrics listener, a refused loopback connection, or a broken scrape path — check the process and port before concluding the process exited.
- When a target is removed from discovery or scrape configuration, its `up` series goes stale and disappears after the staleness window. `CompanionApiScrapeJobMissing` / `CompanionWorkerScrapeJobMissing` use `absent(up{job="..."})` and therefore fire only when **no** series remain for the job. Removing one replica while others keep reporting is invisible to the missing-job alert; per-instance target-down alerts cover only targets still present in discovery. Treat either alert as "we cannot see this component" and investigate the process and collector.
- A stopped or broken Prometheus evaluator cannot fire its own alerts. These rules are not self-monitoring: keep an external dead-man's switch (for example a `Watchdog`-style alert routed to an external receiver, or an external probe of `/metrics` and Alertmanager) so a collector outage is detected outside Prometheus.
- Queue gauges (`companion_worker_queue_jobs`, `companion_worker_queue_oldest_ready_age_seconds`) reflect shared PostgreSQL state sampled by each worker replica. Every replica reports the same underlying queue; aggregate these with `max` (or read any single instance) — `sum` would multiply the true count by the replica count.
- Per-process gauges (`companion_db_pool_connections{state="idle|busy|limit"}`, `companion_db_pool_waiting_clients`) describe each process's own pool. Use `max` for worst-replica local pressure ("is any process starving?") and `sum` only when fleet-wide totals are meaningful. Never compare a summed pool gauge against a single process's `max` pool size without checking `DB_POOL_SIZE` per replica.
- Per-process counters (`companion_worker_jobs_total`, `companion_worker_loop_errors_total`, `companion_http_request_duration_seconds_*`) must be turned into `rate()`/`increase()` **per series before aggregating**, then `sum` across instances. Summing raw counters first mixes processes that started at different times and resets differently.
- `companion_worker_queue_oldest_ready_age_seconds` is the time since enqueue (`created_at`) of the oldest **currently claimable** (`ready`) diagnostic probe. Jobs in `delayed` backoff or under an active `lease` do not count. Because the age is measured from the original enqueue, it includes any retry backoff already elapsed — a high value means a claimable job has waited a long time, not that the worker crashed.
- The queue-age alert covers only the diagnostic consumer (`platform_outbox` rows with the probe event type). It says nothing about other future job types.

## Alerts

### CompanionApiScrapeTargetDown

**Meaning:** Prometheus cannot scrape a configured `companion-api` target; `up` has been `0` for 5 minutes.

1. Check the target in the Prometheus UI: is it `down`, and what is the last error (connection refused, timeout, TLS)?
2. On the host, confirm the API process is running and `API_METRICS_PORT` is listening on `127.0.0.1` only.
3. `curl -fsS http://127.0.0.1:<port>/metrics` locally.
4. Check API logs for startup or shutdown errors.

### CompanionWorkerScrapeTargetDown

**Meaning:** Prometheus cannot scrape a configured `companion-worker` target; `up` has been `0` for 5 minutes.

1. Check the target in the Prometheus UI: is it `down`, and what is the last error (connection refused, timeout, TLS)?
2. On the host, confirm the worker process is running and `WORKER_METRICS_PORT` is listening on `127.0.0.1` only.
3. `curl -fsS http://127.0.0.1:<port>/metrics` locally. A `503` means the worker's queue sample failed (database problem).
4. Check worker logs for startup or shutdown errors.

### CompanionApiScrapeJobMissing

**Meaning:** No `up` series exists for the entire `companion-api` job — the scrape configuration itself is broken or the collector is down. This is not evidence that the API is healthy or unhealthy, and it cannot see a single removed replica while others still report.

1. Verify the collector's `scrape_configs` still define `job_name: companion-api` with the correct loopback targets.
2. Check for relabeling that drops or renames the `job` label, and for collector restart or rule-file reload failures.
3. Confirm Prometheus itself is evaluating rules (`/-/healthy`, rule group `companion-foundation` in the Status page).

### CompanionWorkerScrapeJobMissing

**Meaning:** No `up` series exists for the entire `companion-worker` job — the scrape configuration itself is broken or the collector is down. This is not evidence that the worker is healthy or unhealthy, and it cannot see a single removed replica while others still report.

1. Verify the collector's `scrape_configs` still define `job_name: companion-worker` with the correct loopback targets.
2. Check for relabeling that drops or renames the `job` label, and for collector restart or rule-file reload failures.
3. Confirm Prometheus itself is evaluating rules (`/-/healthy`, rule group `companion-foundation` in the Status page).

### CompanionApiHighErrorRate

**Meaning:** More than 5% of non-health API requests returned 5xx over 5 minutes, sustained 10 minutes, with at least 60 observations in the window. Health probes (`/health/live`, `/health/ready`) and unmatched routes are excluded from both numerator and denominator; low-traffic periods cannot fire this alert.

1. Check API logs for the failing routes and error types; correlate with the `status` label breakdown in `companion_http_request_duration_seconds_count`.
2. Check `GET /health/ready` behavior and PostgreSQL connectivity — most 5xx paths depend on the database.
3. Check pool pressure with `max by (state) (companion_db_pool_connections{job="companion-api"})` and `max(companion_db_pool_waiting_clients{job="companion-api"})`.
4. If the rate is real but expected (for example a known bad deploy), roll back or fix forward; do not raise the threshold to silence it without recording the decision.

### CompanionDiagnosticQueueStalled

**Meaning:** The oldest claimable diagnostic probe was enqueued more than 300 seconds ago, sustained for 5 minutes. The age is measured from `created_at`, so it includes retry backoff already elapsed. This is queue wait time, not proof of a stalled worker — the worker may be busy, between polls, or the job may have just become claimable after a delay.

1. Check worker logs for the actual emitted messages: `Worker transaction failed.` (transaction errors, followed by a 5-second backoff), `{"event":"probe_failed","disposition":...,"attempt":...}` (a claimed probe that failed), and `{"event":"job_dead_lettered","reason":"lease_expired"}` (attempts exhausted).
2. Inspect queue state with PromQL (gauges are identical across worker replicas, so `max` is correct):

   ```promql
   max by (state) (companion_worker_queue_jobs{job="companion-worker"})
   max(companion_worker_queue_oldest_ready_age_seconds{job="companion-worker"})
   ```

   `state` is one of `ready`, `leased`, `delayed`, `dead`. A large `delayed` or `leased` count explains a high ready-age without implying a crash.
3. Check error and outcome rates per process before aggregating:

   ```promql
   sum(rate(companion_worker_loop_errors_total{job="companion-worker"}[5m]))
   sum by (outcome) (rate(companion_worker_jobs_total{job="companion-worker"}[5m]))
   ```

4. Check `companion_worker_queue_jobs{state="dead"}` for exhausted attempts and `leased` jobs whose leases may be stuck.
5. Verify the worker is running with `WORKER_METRICS_PORT` set and scraping successfully (see the scrape target-down alerts).

## Collector configuration

The local configuration scrapes the `companion-api` and `companion-worker` jobs at `/metrics` on `127.0.0.1:9100` (`API_METRICS_PORT`) and `127.0.0.1:9101` (`WORKER_METRICS_PORT`). It uses a 30-second scrape interval and a 10-second timeout, and loads `companion.rules.yml` relative to its own directory. [Local Prometheus configuration](../../ops/prometheus/companion.local.yml)

For an invitation worker rehearsal, set `INVITATION_WORKER_METRICS_PORT=9102` on that process and uncomment the `companion-invitation-worker` job. Verify `up{job="companion-invitation-worker"}` reports 1 and `companion_invitation_delivery_outcomes_total` is present. The Foundation alert rules cover only the API and diagnostic worker jobs; no alert rule covers the optional invitation job. The target roster preflight checks the two required jobs and checks the invitation job only when `PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS` is set.

The invitation outcome counter uses fixed `operation` and `outcome` labels. Series start at zero and reset on restart. Grafana applies `rate()` per replica before summing. An `uncertain` submission calls for reconciliation and a `confirmed` outcome records gateway acceptance. Use the restricted invitation status command to check queue depth and age. [Invitation operations runbook](foundation-invitation-expiry.md)

The API and worker metrics listeners bind to loopback only, so a collector must run in the **same network namespace** as both processes — run it on the host, in the same container, or attach it to the same network namespace as the services. The scraped ports must match the configured `API_METRICS_PORT` and `WORKER_METRICS_PORT` values; adjust `static_configs` targets only to the ports the deployment actually sets. The example has no remote write, no Alertmanager, and no external scrape targets — keep it that way for local use. Alert delivery (Alertmanager, paging, dashboards) is deployment-specific: this runbook records the evidence to collect but does not configure a provider. [Staging evidence and failure triage](#staging-evidence-and-failure-triage) covers those checks. Keep environments isolated or evaluate rules per environment so pilot thresholds do not mix with production data.

With both processes running on the host, run Prometheus on the same host and bind its web interface to loopback.

```sh
prom_data_dir=$(mktemp -d)
prometheus --config.file=ops/prometheus/companion.local.yml \
  --storage.tsdb.path="$prom_data_dir" \
  --web.listen-address=127.0.0.1:9090
```

Open `http://127.0.0.1:9090/targets` and confirm both jobs report **UP**. Stop Prometheus when the rehearsal ends and remove its temporary data directory. A collector in a separate network namespace reports both loopback targets down.

## Target roster preflight

`npm run preflight:monitoring` is a read-only check that compares the operator-declared replica roster with the collector's active-target API before a staging rollout or key/alerting change. It is a point-in-time snapshot, not continuous monitoring: run it again whenever the roster or scrape configuration changes.

Configuration comes only from exported environment variables:

- `PROMETHEUS_URL` — the collector base URL. HTTPS is required; plain HTTP is accepted only on a literal loopback address (`127.0.0.0/8` or `[::1]`), which covers the local Prometheus launch above. An optional reverse-proxy path prefix (for example `https://host/prometheus`) is preserved. Credentials, query strings, and fragments are rejected.
- `PROMETHEUS_EXPECT_API_TARGETS` — expected active `companion-api` targets, an integer from 1 to 1000.
- `PROMETHEUS_EXPECT_WORKER_TARGETS` — expected active `companion-worker` targets, an integer from 1 to 1000.
- `PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS` — optional. When set, the expected active `companion-invitation-worker` targets, an integer from 1 to 1000. Leave it unset when the invitation worker is not deployed; unset means the job is not checked and invitation targets are ignored.

The check fetches `<base>/api/v1/targets?state=active` with a five-second deadline, redirects disabled, and a 1 MiB response cap. It counts targets by effective `labels.job` and checks that both required jobs have exactly the expected number of active targets, all reporting `health: "up"`. When `PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS` is set, it applies the same exact-count and all-`up` rule to `companion-invitation-worker` using that same response; it makes no additional request and checks no additional alert rules. A valid response produces expected, observed, and up counts. A failed check exits nonzero with a fixed diagnostic.

```sh
PROMETHEUS_URL=http://127.0.0.1:9090 \
PROMETHEUS_EXPECT_API_TARGETS=1 \
PROMETHEUS_EXPECT_WORKER_TARGETS=1 \
PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS=1 \
npm run --silent preflight:monitoring
```

Setting `PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS` adds one counts-only line; leaving it unset keeps the report and output unchanged:

```text
companion-invitation-worker expected=1 observed=1 up=1
```

Interpret the exit status:

- **Exit 0** — every checked job reports exactly the expected number of active targets, all `up`.
- **Nonzero with count lines** — the collector answered correctly but the roster is wrong: a replica is missing, extra, or reporting a non-`up` health. Compare with the Prometheus `/targets` page and the scrape configuration; this is a valid failed roster, not a transport problem.
- **Nonzero with an error line and no count lines** — invalid configuration, an unreachable or incompatible collector, or a malformed response. Check `PROMETHEUS_URL`, network reachability through the deployment's existing controls, and that the endpoint is a Prometheus HTTP API (not a proxy error page or a different product).

If the preflight cannot run — for example against an authenticated collector or a reverse proxy that does not expose the Prometheus API — fall back to the manual `/targets` checklist in the Collector configuration section above. The preflight supplements, and does not replace, the alert rules or staging acceptance.

## Alert rule preflight

Set `PROMETHEUS_VERIFY_FOUNDATION_RULES=true` to also check `<base>/api/v1/rules?type=alert`. Leave the variable unset or use `false` for the default target-only check. Other values, including an explicit empty value, fail configuration.

The check requires exactly one rule group named `companion-foundation` containing exactly one alerting rule for each of the six names checked into `ops/prometheus/companion.rules.yml`, and every required rule must report `health: "ok"`. Unrelated groups and extra rules are ignored. A missing or duplicated group, a missing or duplicated required rule name, or any non-`ok` health fails the check. Malformed responses fail with the same fixed, sanitized diagnostics as the target check — response bodies are never printed.

In opt-in mode the command prints one additional counts-only line and exits nonzero if either check fails:

```text
companion-foundation-rules required=6 observed=6 healthy=6
```

```sh
PROMETHEUS_URL=http://127.0.0.1:9090 \
PROMETHEUS_EXPECT_API_TARGETS=1 \
PROMETHEUS_EXPECT_WORKER_TARGETS=1 \
PROMETHEUS_VERIFY_FOUNDATION_RULES=true \
npm run --silent preflight:monitoring
```

This proves the collector has loaded and is evaluating the six Foundation rules at a point in time. It says nothing about whether alerts are firing, whether Alertmanager would deliver them, or whether Grafana dashboards import correctly — record those gates with [Staging evidence and failure triage](#staging-evidence-and-failure-triage).

## Staging evidence and failure triage

Use this section after the staging collector, rules and dashboard are deployed. It defines the evidence each gate needs and how to separate a monitoring failure from an application failure. It does not configure a collector, Alertmanager, Grafana or a paging provider; those remain the deployment owner's systems.

### Gates and evidence

| Gate | Evidence | Pass condition |
| --- | --- | --- |
| Hosted scrape roster | Target roster preflight against the staging collector with the expected API and worker replica counts; include `PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS` only when that worker is deployed | Exit 0, and every reported job has `observed=expected` and `up=observed` |
| Loaded rules | The same command with `PROMETHEUS_VERIFY_FOUNDATION_RULES=true` | Exit 0 and `companion-foundation-rules required=6 observed=6 healthy=6` |
| Grafana dashboard | Import record and a visual check against the staging data source, following the [Foundation Grafana dashboard runbook](foundation-grafana-dashboard.md) | The import binds the staging Prometheus data source; the scrape panel shows each deployed job; populated panels match the expected staging window |
| Threshold baseline | Observations over a representative staging window for the error-rate share and request volume, queue age and scrape availability | Either the pilot thresholds are retained with recorded rationale, or a change is approved through the rules file and its tests |
| Operator paging | An approved test notification through the deployment's approved test route | The intended route and environment receive it, the on-call or route owner confirms receipt, and no production page is raised |

Record for each gate: environment, UTC timestamp, operator, collector base URL host and path (never credentials, a query or a fragment), expected and observed counts, rule revision, dashboard UID and Grafana version, the threshold decision, and the test-notification route name and acknowledgement. Keep tokens, receiver URLs, phone numbers, message bodies and raw API responses in the authorized operator systems. Missing, stale or mismatched evidence leaves the gate open.

Both preflights are point-in-time snapshots. Run them after any scrape, rule or replica change, and once at the end of the acceptance window so the record matches the configuration that stays deployed. Re-run the approved paging test after any routing change.

### Hosted scrape and rule checks

- A hosted collector requires an HTTPS `PROMETHEUS_URL`. The preflight rejects URL credentials, so use a path reachable under the deployment's existing controls, or fall back to the manual `/targets` and rule-status checks in the sections above and record the result as manual. Do not put collector credentials in the URL, shell history or the evidence record.
- Treat both checks as required. Healthy targets with missing rules prove only the scrape roster; healthy rules without target counts prove only the rule file.
- For the optional invitation worker, leave `PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS` unset when the process is not deployed. When it is deployed, set it, confirm `up{job="companion-invitation-worker"}` and the invitation outcome panel, and record that no alert rule covers this job — its absence pages nobody.
- The rule check reads the collector's reported rule health. It does not evaluate expressions itself, prove that an alert fired, or prove that a notification would be delivered.

### Grafana validation

Confirm the imported dashboard's data source scrapes this staging deployment only. A successful import with an empty or cross-environment data source is a failed gate even though the JSON was accepted. The invitation panel is expected to stay absent until that worker and its scrape job are enabled. CI runs the dashboard query contract tests; they validate PromQL semantics only, not import, data-source binding or rendering.

### Threshold tuning

Record a baseline before changing any threshold. Compare the six alert expressions with observed error share and request volume, queue age and scrape availability over a representative window, then either keep the pilot values with a rationale or raise a reviewable change to `ops/prometheus/companion.rules.yml`, its promtool tests and CI. The rules are pilot warnings, not production SLOs.

Do not raise a threshold or remove a rule merely to clear an active alert; fix or roll back the underlying failure first. A live edit that is not reflected in the repository is configuration drift. Record the date, observed values, old and new thresholds, approver and reason. If the baseline is too short or the environment mixed, keep the pilot values and mark the gate open.

### Operator paging

The repository contains no Alertmanager, receiver or paging configuration. Paging is owned by the deployment and on-call owners. Before treating pages as working, confirm that the Foundation rules route to the intended receiver, that severity routing sends the critical and warning alerts where the on-call expects them, that a staging test cannot reach production on-call, and that the external dead-man's switch path is tested.

Test delivery only through the deployment's approved test notification route. If no approved test route exists, mark the paging gate **blocked**; do not induce a real alert against production and do not message real on-call staff as a test. Where the alerting platform provides a test-notification feature, use it. Otherwise use a staging-only synthetic alert approved by the route owner, then remove it and re-run the rule preflight to prove the six rules are still loaded and healthy; confirm the expressions still match the repository revision.

A received test notification proves the transport and routing for that test, not that each alert expression fires. Firing behaviour for a real condition remains unproven until it is observed or rehearsed through the approved route.

The deployment owner must still decide the alerting provider and receiver, the on-call ownership and escalation policy, the expected replica counts, whether staging and production share a collector, and who approves threshold changes.

### Failure triage

Classify the failure before acting: a configuration error produces no evidence and is not a failed gate; a roster or rule mismatch is a failed gate; a transport or protocol failure is blocked unless the manual fallback is completed.

| Symptom | Likely boundary | Next step |
| --- | --- | --- |
| Error line and no count lines | Configuration, transport or protocol | Fix the reported setting or reachability; confirm the endpoint is a Prometheus HTTP API, not a proxy error page |
| Count lines with mismatched expected, observed or up values | Scrape roster or collector | Compare with `/targets` and the scrape configuration; check the process, loopback listener and network namespace |
| `companion-foundation-rules` fails or is absent in opt-in mode | Rule loading or evaluation | Confirm the `companion-foundation` group, the six rule names and reload status; check rule health errors |
| `/targets` is green but Grafana is blank | Grafana data source or import | Re-check the data source UID, environment and time range; an empty panel is not a healthy application |
| Dashboard has data but no notification arrives | Delivery path, not evaluation | Check Alertmanager routing, receiver and silence state; the preflight cannot prove delivery |
| A notification arrives on the wrong route or environment | Routing labels or shared configuration | Correct the route before trusting any staging evidence; do not acknowledge it as a pass |
| An alert fires while the application looks healthy | Alert semantics | Re-read the alert's **Meaning**; queue age is wait time, target-down is not proof the process exited, and a missing job is not proof of health |
| No alert during a collector outage | No self-monitoring | Confirm the external dead-man's switch or probe path; these rules cannot report their own evaluator's failure |

A failed gate is cleared only by re-running the relevant check against the corrected configuration and recording the new evidence. Do not clear it by removing a rule, relaxing a threshold or skipping a check. Rule rollback is described in [Rollback](#rollback); dashboard removal is described in the Grafana runbook.

## Verification

The observability CI workflow runs these checks with the pinned `prom/prometheus` image.

```sh
promtool check config ops/prometheus/companion.local.yml
promtool check rules ops/prometheus/companion.rules.yml
promtool test rules ops/prometheus/companion.rules.test.yml
```

`companion.rules.test.yml` covers healthy scrapes, down targets, absent job series, the error-rate traffic floor, excluded health/unmatched routes (including a negative case where all 5xx traffic is confined to excluded routes), duplicated queue gauges across worker replicas, and the corrected queue-age annotations.

## Rollback

Remove the rule file from the collector configuration and reload Prometheus (`/-/reload` or restart). No application change is required; the rules are read-only over existing metrics.
