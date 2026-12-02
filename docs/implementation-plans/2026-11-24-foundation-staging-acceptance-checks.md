# Foundation staging acceptance checks

- **Status** — Implemented and verified locally
- **Created** — 2026-11-24
- **Owners** — Identity and Platform Operations
- **Related plans** — [Staging preflights](2026-11-23-foundation-staging-preflights.md), [Invitation worker monitoring](2026-11-23-foundation-invitation-worker-monitoring.md), [Foundation closeout](2026-11-23-foundation-closeout.md)

## Recommendation and acceptance criteria

Automate two checks from the staging runbooks. Existing OIDC discovery checks establish configuration, but an operator still needs to verify that issuer-acquired tokens work at the API boundary. Existing Prometheus checks cover API and diagnostic worker replicas, leaving invitation worker replicas to a separate manual query. Give operators a bounded pass or fail result they can reproduce with their own staging inputs. Live provisioning, client UX, key rotation, metric samples, Grafana and paging still need their runbook acceptance. No production traffic or commercial impact is assumed.

## Identity API check

Add `npm run smoke:identity-mfa` using a private operator CLI and the existing B2B members route. Test weak and assured access tokens for the same pre-provisioned team manager in the same synthetic staging workspace. Read `IDENTITY_SMOKE_API_URL`, `IDENTITY_SMOKE_ORG_ID`, `IDENTITY_SMOKE_WEAK_TOKEN`, `IDENTITY_SMOKE_ASSURED_TOKEN`, and the staging `AUTH_PRIVILEGED_ACR` via process environment only. Accept HTTPS with an optional path prefix or HTTP on literal loopback for local tests. Reject URL credentials, query and fragment. Validate UUID and both distinct bearer token values using the route's allowed ASCII character set and length. Validate ACR with the existing 1–255 visible ASCII rule. Avoid echoing any input.

Make exactly two sequential GET requests to `/api/v1/organisations/{orgId}/members` beneath the configured base path. Require the weak request to return 401 with the route's Bearer `insufficient_user_authentication` challenge and matching escaped `acr_values`. Only then require 200 from the assured request. Cancel each response body without reading it to avoid retaining member records. Use a five-second timeout per request, disallow redirects, and emit fixed diagnostics and a nonzero exit status on any failure. The operator supplies both tokens from the intended fixture. The check observes the challenge and success at the backend, and does not establish token subject continuity or exercise client navigation. The authenticated route can provision a principal for a previously unseen valid subject, so staging fixtures must exist before running it.

## Prometheus acceptance

Extend `preflight:monitoring` with an optional `PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS` canonical integer from 1 through 1000, consistent with existing settings. When populated, require exactly that many active `companion-invitation-worker` targets with health `up`. Report expected, observed and up counts using the existing targets response. Omission preserves default configuration, report and checks. Existing alert rules and evaluation remain unchanged. Verify metric series and alert delivery using the runbooks.

## Boundaries and alternatives

Identity owns the MFA challenge and fixture semantics. Operations owns target health. The CLI tools call existing delivery interfaces directly and have no cross-context storage, schema, transaction, event, dependency, or production runtime changes. A script that creates a workspace on every run would need cleanup and mutate staging fixtures. Hardwiring an invitation target count would break deployments where the invitation process is disabled. A manual-only procedure is still suitable for protected collector networks, but cannot provide the same repeatable assertions. Status counts and fixed error messages are sufficient operational evidence for these narrow checks.

## Plan, delegation and rollout

Use two approved providers in parallel. Copilot owns the Identity CLI, focused tests and Identity runbook. OpenCode owns the monitoring CLI, platform monitoring module, focused tests and monitoring runbook. The primary owns package integration, dashboard tracker/Swagger metadata and final acceptance. Preserve tracker IDs and live statuses. Verify fixed diagnostics, URL and secret safety, accepted and rejected MFA response paths, and monitoring missing/down/excess target and default compatibility cases. Run focused checks, lint, typecheck, build and the unit/HTTP contract suites. Use local fixtures for acceptance until staging inputs are available. Roll back each operator command independently. Neither command runs during API or worker startup.

## Implementation outcome

GitHub Copilot Auto implemented the Identity check while OpenCode DeepSeek V4.1 Flash Free implemented the invitation worker target check. Primary review corrected URL joining for an API without a proxy prefix and added coverage for that path, empty query and fragment delimiters, UUIDv7 fixture IDs and response body cancellation. The runbook asks operators to inject short-lived tokens through the staging secret mechanism.

The progress tracker records both completed local checks. The six existing open statuses continue to reflect their deployment and product prerequisites. Generated Swagger now describes the members route's B2B permission requirement, MFA challenge and assured retry. HTTP responses, database schema and deployed alert rules are compatible with the prior version.

- `npm run lint`, `npm run typecheck` and `npm run build` passed.
- The focused Vitest run passed 42 checks. `npm test` passed 212 unit tests and `npm run test:contract` passed 21 HTTP contract tests.
- `npm run test:integration` passed 29 tests on disposable PostgreSQL 19. CI targets PostgreSQL 18.
- The compiled loopback smoke passed using the Fastify members route with synthetic service and verifier fixtures. It verified the weak and assured sequence, rejection of a plain Bearer challenge and no redirect follow. A synthetic Prometheus endpoint verified healthy, unhealthy and omitted invitation targets with one target request per run. The served tracker and generated Swagger matched the intended updates.
- `npm audit --audit-level=high` reported zero vulnerabilities.

Live checks require the staging API, a provisioned team manager and issuer tokens, plus the hosted collector and expected replica counts. Invitation gateway activation, privacy fulfillment, production marketing and workspace grant storage remain tracked in the closeout.
