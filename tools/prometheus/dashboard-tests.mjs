#!/usr/bin/env node
// Generates a promtool test spec (JSON, which promtool accepts as YAML) from
// the checked-in Grafana dashboard export.
//
// Every time-series panel expression is extracted verbatim — no PromQL is
// duplicated here — with Grafana's $__rate_interval substituted by a fixed
// 5m. Panels named in REQUIRED_QUERIES must exist with the expected refId;
// their runtime semantics are asserted by the dedicated test blocks below.
//
// Usage: node tools/prometheus/dashboard-tests.mjs > dashboard-tests.json
// Then:  promtool test rules dashboard-tests.json

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DASHBOARD_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../ops/grafana/companion-foundation.json",
);
const RATE_INTERVAL = "5m";
const EVAL_TIME = "10m";

// Panel IDs and refIds are the stable identities in the checked-in dashboard
// export. If the dashboard is restructured, update this map and the semantic
// assertions together; a missing entry is a hard failure, not a skip.
const REQUIRED_QUERIES = {
  scrapeStatus: { panelId: 1, refId: "A" },
  fiveXxShare: { panelId: 3, refId: "A" },
  queueJobsByState: { panelId: 7, refId: "A" },
  invitationOutcomes: { panelId: 9, refId: "A" },
};

function fail(message) {
  console.error(`dashboard-tests: ${message}`);
  process.exit(1);
}

function collectTargets(panels, out) {
  for (const panel of panels ?? []) {
    for (const target of panel.targets ?? []) {
      if (typeof target?.expr === "string" && target.expr.length > 0) {
        out.push({
          panelId: panel.id,
          refId: target.refId ?? "",
          expr: target.expr,
        });
      }
    }
    if (Array.isArray(panel.panels)) collectTargets(panel.panels, out);
  }
  return out;
}

function toPromql(rawExpr) {
  // Substitute the Grafana interval while leaving PromQL regex end anchors intact.
  const expr = rawExpr.replace(/\$__rate_interval\b/g, RATE_INTERVAL);
  if (/\$(?:\{|[A-Za-z_])/.test(expr)) {
    fail(`unsupported Grafana variable in expression: ${rawExpr}`);
  }
  return expr;
}

function requireQuery(queries, { panelId, refId }, label) {
  const matches = queries.filter(
    (q) => q.panelId === panelId && q.refId === refId,
  );
  if (matches.length !== 1) {
    fail(
      `required query ${label} (panel ${panelId}, refId ${refId}) found ${matches.length} times`,
    );
  }
  return matches[0];
}

const outcomeSeries = (instance, operation, outcome, values, job = "companion-invitation-worker") => ({
  series: `companion_invitation_delivery_outcomes_total{job="${job}",instance="${instance}",operation="${operation}",outcome="${outcome}"}`,
  values,
});

const scrapeStatusSeries = (job, instance, values) => ({
  series: `up{job="${job}",instance="${instance}"}`,
  values,
});

const httpCountSeries = (route, status, values) => ({
  series: `companion_http_request_duration_seconds_count{job="companion-api",instance="api-1",route="${route}",method="GET",status="${status}"}`,
  values,
});

const INITIALIZED_INVITATION_OUTCOME_PAIRS = [
  ["submission", "confirmed"],
  ["submission", "stale"],
  ["submission", "preparation_failed"],
  ["submission", "uncertain"],
  ["reconciliation", "confirmed"],
  ["reconciliation", "stale"],
  ["reconciliation", "uncertain"],
];

const dashboard = JSON.parse(readFileSync(DASHBOARD_PATH, "utf8"));
const targets = collectTargets(dashboard.panels, []);
if (targets.length === 0) {
  fail(`no time-series expressions found in ${DASHBOARD_PATH}`);
}
const queries = targets.map((t) => ({ ...t, promql: toPromql(t.expr) }));

const scrapeStatus = requireQuery(
  queries,
  REQUIRED_QUERIES.scrapeStatus,
  "scrape status",
);
const fiveXxShare = requireQuery(queries, REQUIRED_QUERIES.fiveXxShare, "5xx share");
const queueJobs = requireQuery(
  queries,
  REQUIRED_QUERIES.queueJobsByState,
  "queue jobs by state",
);
const invitationOutcomes = requireQuery(
  queries,
  REQUIRED_QUERIES.invitationOutcomes,
  "invitation delivery outcomes",
);

const exprTest = (expr, expSamples) => ({
  expr,
  eval_time: EVAL_TIME,
  exp_samples: expSamples,
});

const spec = {
  rule_files: [],
  evaluation_interval: "1m",
  tests: [
    {
      interval: "1m",
      name: "all dashboard expressions evaluate cleanly with empty input",
      promql_expr_test: queries.map((q) =>
        exprTest(q.promql, []),
      ),
    },
    {
      interval: "1m",
      name: "scrape status retains a failed optional invitation target and excludes unrelated jobs",
      input_series: [
        scrapeStatusSeries("companion-api", "api-1", "1+0x60"),
        scrapeStatusSeries("companion-invitation-worker", "inv-1", "0+0x60"),
        scrapeStatusSeries("unrelated-job", "other-1", "1+0x60"),
      ],
      promql_expr_test: [
        exprTest(scrapeStatus.promql, [
          { labels: '{__name__="up",job="companion-api",instance="api-1"}', value: 1 },
          { labels: '{__name__="up",job="companion-invitation-worker",instance="inv-1"}', value: 0 },
        ]),
      ],
    },
    {
      interval: "1m",
      name: "scrape status creates no sample when the optional invitation job is absent",
      input_series: [
        scrapeStatusSeries("companion-api", "api-1", "1+0x60"),
        scrapeStatusSeries("unrelated-job", "other-1", "1+0x60"),
      ],
      promql_expr_test: [
        exprTest(scrapeStatus.promql, [
          { labels: '{__name__="up",job="companion-api",instance="api-1"}', value: 1 },
        ]),
      ],
    },
    {
      interval: "1m",
      name: "5xx share has no sample when request counters are flat",
      input_series: [
        httpCountSeries("/api/v1/search", "200", "20+0x60"),
        httpCountSeries("/health/ready", "503", "0+50x60"),
      ],
      promql_expr_test: [exprTest(fiveXxShare.promql, [])],
    },
    {
      interval: "1m",
      name: "5xx share reports zero for healthy traffic with health-route failures excluded",
      input_series: [
        httpCountSeries("/api/v1/search", "200", "0+20x60"),
        httpCountSeries("/health/live", "503", "0+50x60"),
        httpCountSeries("/health/ready", "503", "0+50x60"),
        httpCountSeries("unmatched", "503", "0+50x60"),
      ],
      promql_expr_test: [
        exprTest(fiveXxShare.promql, [{ labels: "{}", value: 0 }]),
      ],
    },
    {
      interval: "1m",
      name: "5xx share reports the expected percentage for mixed traffic",
      input_series: [
        httpCountSeries("/api/v1/search", "200", "0+40x60"),
        httpCountSeries("/api/v1/search", "500", "0+10x60"),
      ],
      promql_expr_test: [
        exprTest(fiveXxShare.promql, [{ labels: "{}", value: 20 }]),
      ],
    },
    {
      interval: "1m",
      name: "queue depth counts the shared queue once across worker replicas",
      input_series: [
        {
          series:
            'companion_worker_queue_jobs{job="companion-worker",instance="worker-1",state="ready"}',
          values: "7+0x60",
        },
        {
          series:
            'companion_worker_queue_jobs{job="companion-worker",instance="worker-2",state="ready"}',
          values: "7+0x60",
        },
        {
          series:
            'companion_worker_queue_jobs{job="companion-worker",instance="worker-1",state="dead"}',
          values: "3+0x60",
        },
        {
          series:
            'companion_worker_queue_jobs{job="companion-worker",instance="worker-2",state="dead"}',
          values: "3+0x60",
        },
      ],
      promql_expr_test: [
        exprTest(queueJobs.promql, [
          { labels: '{state="dead"}', value: 3 },
          { labels: '{state="ready"}', value: 7 },
        ]),
      ],
    },
    {
      interval: "1m",
      name: "invitation outcomes sum per-replica rates by operation and outcome, excluding other jobs",
      input_series: [
        outcomeSeries("inv-1", "submission", "confirmed", "0+120x60"),
        outcomeSeries("inv-2", "submission", "confirmed", "0+60x60"),
        outcomeSeries("inv-1", "submission", "uncertain", "0+60x60"),
        outcomeSeries("inv-1", "reconciliation", "uncertain", "0+30x60"),
        outcomeSeries("inv-2", "reconciliation", "uncertain", "0+30x60"),
        outcomeSeries("api-1", "submission", "confirmed", "0+600x60", "companion-api"),
      ],
      promql_expr_test: [
        exprTest(invitationOutcomes.promql, [
          { labels: '{operation="reconciliation",outcome="uncertain"}', value: 1 },
          { labels: '{operation="submission",outcome="confirmed"}', value: 3 },
          { labels: '{operation="submission",outcome="uncertain"}', value: 1 },
        ]),
      ],
    },
    {
      interval: "1m",
      name: "idle invitation worker exposes initialized outcome counters at zero after enough scrapes",
      input_series: INITIALIZED_INVITATION_OUTCOME_PAIRS.map(
        ([operation, outcome]) =>
          outcomeSeries("inv-1", operation, outcome, "0+0x60"),
      ),
      promql_expr_test: [
        exprTest(
          invitationOutcomes.promql,
          INITIALIZED_INVITATION_OUTCOME_PAIRS.map(([operation, outcome]) => ({
            labels: `{operation="${operation}",outcome="${outcome}"}`,
            value: 0,
          })),
        ),
      ],
    },
  ],
};

process.stdout.write(`${JSON.stringify(spec, null, 2)}\n`);
