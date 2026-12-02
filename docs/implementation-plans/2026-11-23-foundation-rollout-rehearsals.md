# Foundation rollout rehearsals

- **Status** — Implemented
- **Created** — 2026-11-23
- **Owners** — Identity and Platform Operations

## Recommendation and stakeholder outcome

Ship two independent, provider-neutral checks. Operations needs a reproducible scrape configuration and CI coverage to catch broken rule paths or invalid collector configuration before staging. Identity and B2B client integrators need an automated signed-token smoke test through the real authorization path. Today Identity token tests stop at the verifier and HTTP/DB tests supply synthetic claim objects. A gap remains where tokens, Fastify, and persisted workspace state meet.

Acceptance is a validated Prometheus configuration and a passing integration test in the existing CI suite. Neither check measures adoption, revenue, or live provider availability. Hosted collection, paging, real issuer/client registrations, and MFA UX still require staging evidence.

## Scope and design

| Slice | Ownership and contract | Failure handling and limit |
| --- | --- | --- |
| Local Prometheus config | Operations owns a complete example beside `companion.rules.yml`, loading those rules by relative path. Scrape `127.0.0.1:9100` and `127.0.0.1:9101` under the existing API/worker job names on a 30-second interval with a 10-second timeout. Document same-network-namespace requirements and loopback binding for local Prometheus. Validate using the existing pinned promtool CI job. | A missing rule file or invalid scrape config fails CI. Local unreachable targets remain visible through existing signals. The example has zero external destinations and no credentials. |
| Signed Identity smoke | Identity owns test-only coverage in `tests/integration/outbox.test.ts` after the migration fixture. Use `readIdentityConfig`, `createTokenVerifier`, `createIdentityService`, the existing app factory, ephemeral RS256 keys, and only a stub for remote JWKS fetch. Prove cross-client principal continuity, the B2C workspace denial, weak B2B MFA challenge, assured B2B creation, and sanitized fresh-verifier JWKS unavailability. | Use disposable PostgreSQL and synthetic identifiers. Restore the fetch stub and close every app even after assertion failure. The test must fail if a weak token can create a workspace or JWKS failure leaks details. |

The Prometheus artifact lives in Ops. It reuses existing signal, rule and Grafana labels. The Identity check makes no change to runtime configuration, storage, privileges or routes. No new schema, network service, package, logs, dashboard panels or API contract is required. Production workload and latency are unaffected. Validate existing Swagger and update the progress tracker without closing either live rollout.

## Alternatives, sequence and rollout

Runbook-only configuration leaves copy errors undetected. A hosted collector changes infrastructure before a platform is selected. Real provider calls belong in staging acceptance and would make CI depend on credentials and tenant availability. Use the existing disposable test stack and pinned Prometheus version instead.

Run the slices in parallel. Assign the Ops example, observability CI and monitoring runbook to one Devin SWE-2 Flash Medium agent. Assign only the PostgreSQL integration test to the other. The primary owns review, Swagger verification, plan and dashboard. Revert the check or example independently if needed. Deploying the example is optional, and production collection needs an environment-specific collector design.

## Verification and completion

Run `promtool check config` on the example, existing rule checks, lint, typecheck, build, unit/contract suites, and the integration suite on a fresh disposable database. Confirm tracker IDs and generated Swagger after integration. Record local acceptance and any staging blockers below.

## Implementation outcome

The Ops slice is implemented. Primary review replaced the bridge-container example with a native same-host launch and aligned the sample environment ports. Prometheus 3.16.0 passed config validation, rule syntax, and rule behavior tests. A disposable PostgreSQL rehearsal used the checked-in config unchanged and observed both target jobs up, a search response sample, a worker queue sample, and all six alert rules loaded. The processes, scratch database and temporary data directory were removed. The first attempt reached its 20-second API startup deadline. A rerun with a 45-second deadline started successfully and completed.

The Identity rehearsal was added to the existing PostgreSQL integration suite. It uses the normal verification and database-backed service paths with synthetic signing keys. Primary review made the test restore its fetch stub even if an app fails to close and checked that a provider outage carries no authentication challenge. The existing suite migration fixture runs before the rehearsal.

Two Devin SWE-2 Flash Medium agents implemented the independent slices in parallel, following the earlier OpenCode health failure. Primary verification passed lint, typecheck, build, 95 unit tests, 21 HTTP contracts with one worker and a 30-second timeout, and 23 PostgreSQL integration tests on a fresh disposable database. The dependency audit reported zero vulnerabilities. Live issuer and client behavior, hosted collection, live Grafana import and paging await staging. No HTTP routes changed and the generated Swagger contract passed its existing tests.
