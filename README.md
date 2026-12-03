# Companion backend

The first Foundation slice provides a Fastify API, a PostgreSQL-backed diagnostic outbox, and a separate worker. See the [architecture blueprint](./docs/architecture/README.md) and [Foundation slice plan](./docs/implementation-plans/2026-11-20-foundation-runtime.md).

## Run locally

Use Node.js 24.21.0, npm 11.19.0 and a disposable PostgreSQL database for development. Set `DATABASE_URL` in each terminal that runs a database command. `HOST` defaults to `127.0.0.1`, `PORT` to `3000` and `DB_POOL_SIZE` to `5` per process. In a container, configure `HOST=0.0.0.0` and budget the pool across all API and worker replicas.

To use a file for local configuration, copy [.env.example](./.env.example) to `.env` and fill in the placeholders. Create the database named in `DATABASE_URL` first. `npm run db:migrate` loads `.env` if it exists. Values already set in the process environment take precedence. To load `.env` for the API and worker, run `node --env-file=.env dist/api.js` and `node --env-file=.env dist/worker.js` in separate terminals after building and migrating.

```sh
npm ci
npm run build
npm run db:migrate
npm start
```

If startup reports `EADDRINUSE`, another process is using the port named in the error. An existing Companion API can be used as-is if `GET /health/live` and `GET /health/ready` both succeed. To run another instance, set `PORT` and, if enabled, `API_METRICS_PORT` to free ports.

In another terminal, start `npm run start:worker`. Run `npm run smoke:enqueue` to enqueue a database-only diagnostic. It prints the probe ID. Query `foundation_probe.processed_at` for that ID to verify the worker handled it. `GET /health/live` checks the HTTP process. `GET /health/ready` verifies that PostgreSQL can query the required tables and columns for the baseline and enabled API modules. The OpenAPI contract is generated from the registered route schemas and checked by the contract suite.

## Run in a container

Build one image and reuse it for the API, migrations and workers. For local use, inject settings from a Git-ignored `.env.container` file. Set `DATABASE_URL` to an address reachable from the container and keep the default API port of 3000 for the example below. In staging, inject secrets through the deployment platform and give the migration step its own database credentials.

The production image runs as UID and GID `65532`. Invoke the compiled programs with `node` as shown below. Use the deployment platform's debugging tools when you need a shell.

```sh
docker build -t companion-backend:local .
docker run --rm --env-file .env.container companion-backend:local node dist/migrate.js
docker run --rm --env-file .env.container -e HOST=0.0.0.0 -p 127.0.0.1:3000:3000 companion-backend:local
```

Start the diagnostic worker in a separate process using the same image with `node dist/worker.js` as the command. Start the invitation worker with `node dist/invitation-worker.js` and its own configuration after the gateway rollout checks. The metrics listeners bind to loopback in each process's network namespace. Configure collector access to those listeners before enabling scrapes. [Monitoring runbook](./docs/runbooks/foundation-monitoring.md) · [Invitation delivery runbook](./docs/runbooks/foundation-invitation-expiry.md)

Backend CI checks that the packaged API and diagnostic worker exit cleanly on SIGTERM after the smoke probe. It scans that same image and attaches the vulnerability report to the workflow run for release review. Findings are advisory until a container severity and exception policy is approved. [Container release evidence runbook](./docs/runbooks/foundation-release-container.md)

## Swagger UI and OpenAPI JSON

Set `API_DOCS_ENABLED=true` in your local `.env` and restart the API with `npm start` after building. With the default host and port, open `http://127.0.0.1:3000/docs/` for Swagger UI or `http://127.0.0.1:3000/docs/json` for the OpenAPI document. The running API generates the document from its registered routes. For offline use, save or import the JSON while the API is running.

```sh
curl -fsS http://127.0.0.1:3000/docs/json -o openapi.json
```

The documentation endpoints are disabled by default. Enable them on local or access-controlled instances. Protected API operations still require their usual credentials.

## Project progress dashboard

With `API_DOCS_ENABLED=true`, open `http://127.0.0.1:3000/project-progress`. The dashboard reads the tracker from the running checkout or the deployed image and refreshes every 15 seconds while visible. Use search or phase and status filters to find tasks. Expand a task to see its scope. Each tracked task contributes equally to the overall completion percentage. [Repository tracker](./docs/project-progress/tracker.json)

Add, edit, or change a task's status in the tracker file as part of the same change that updates the work. Keep task IDs stable. Use `pending`, `in_progress`, or `completed`, and reference an existing phase ID. The page picks up saved changes without an API restart when running from a checkout. Rebuild and redeploy the image to refresh the tracker in a container deployment.

When adding or changing any API endpoint, update the registered route's Swagger schema in the same change. Document request parameters and bodies, authentication, success responses, and relevant errors. Update the HTTP contract tests and verify the generated `/docs/json` reflects the change. The HTML route and the JSON feed at `/api/v1/project-progress` are listed under **Project progress** in Swagger.

The [Foundation closeout runbook](./docs/runbooks/foundation-closeout-gates.md) maps the open dashboard tasks to their owners, prerequisites and acceptance evidence.

## Checks

```sh
npm run lint
npm run typecheck
npm run build
npm test
npm run test:contract
npm audit --audit-level=high
```

Set `TEST_DATABASE_URL` to a freshly created disposable PostgreSQL database and run `npm run test:integration`. The suite applies migrations and writes test records. The CI workflow provisions a PostgreSQL service for each run.

## Durable jobs and search

Stop legacy workers before deploying the durable worker. Apply migrations before starting the new API or worker. The worker backs off failed diagnostic jobs and dead-letters exhausted attempts. Use the outbox columns dead_at, attempts, and last_failure for inspection. The search migration requires PostgreSQL pg_trgm and the migration role must be able to install it if it is absent. GET /api/v1/search?q=example accepts an optional kind of event or listing and returns up to 25 public results. Migration 007 adds the Discovery consumer inbox. Migration 008 adds basic event authoring for authenticated business clients. An event remains private as a draft. Publishing adds its title and summary to public search in the same commit. Unpublishing removes them immediately. Marketplace publishers remain pending.

## Identity and organisation teams

Apply the migrations before enabling identity. Set AUTH_ISSUER and AUTH_JWKS_URL to the trusted provider HTTPS URLs, AUTH_AUDIENCE to the backend API audience, and AUTH_B2C_CLIENT_IDS and AUTH_B2B_CLIENT_IDS to distinct comma-separated client IDs. Set `AUTH_PRIVILEGED_ACR` to the issuer-controlled `acr` value that attests MFA in Companion access tokens. Configure the provider to issue short-lived RS256 RFC 9068 access tokens with a shared subject across app registrations. Test that the provider issues the configured `acr` only after the approved MFA flow, including token refresh and fallback scenarios. Invitation acceptance requires a verified email claim. Use a B2B client token for team routes. Leaving all identity settings unset keeps identity routes disabled. Partial identity configuration prevents API startup. A privileged workspace operation with a weaker access token returns `401` with `MFA_REQUIRED`. The business client must obtain a new token at the configured assurance level.

Run `npm run preflight:identity` with the exported staging `AUTH_*` settings to check issuer discovery and signing keys. Use `npm run smoke:identity-principal` to verify the same staging person resolves to one principal across B2C and B2B clients. Use `npm run smoke:identity-mfa` with a pre-provisioned team manager to verify the members route challenges a weak B2B token and accepts an MFA-assured retry. [Identity verification runbook](./docs/runbooks/foundation-idp-verification.md)

GET /api/v1/me returns the same principal ID across app sessions. The B2B client can create and list organisations, list members, issue an invitation, and change or remove access. The invite response contains a one-time token valid for 48 hours. Share it through a private channel. The invitation record stores the token hash. With migration 012, the B2B client can list pending invitations and revoke a specific invitation by ID. The list omits token material. Revoking a pending invitation makes its link unusable immediately. A previously accepted invitation returns 409.

Apply migration 013 before enabling identity, including deployments with `INVITATION_DELIVERY_ENCRYPTION_KEY` unset. Identity readiness probes the delivery queue because invitation acceptance always clears any queued intent. When the key is set, new delivery intents contain an encrypted token. Leave it unset until automated delivery is deployed. Operators can still clean up existing intents with the key unset.

Run `npm run preflight:invitation-gateway` with a known accepted staging attempt to verify the gateway lookup before running `npm run start:invitation-worker` on a separate deployment. [Invitation worker setup and gateway contract](./docs/runbooks/foundation-invitation-expiry.md)

With migration 009 applied, either client can use `GET` and `PATCH /api/v1/users/me/profile` to manage display name, locale and time zone. `GET /api/v1/users/me/privacy` returns the current consent notice version and channel preferences. `PUT /api/v1/users/me/privacy/marketing/{channel}` accepts a boolean `granted` value. Opt-in also requires the current `noticeVersion`.

After applying migration 014, operators with the dedicated function grant can run `npm run invitations:cleanup` to remove up to 100 expired encrypted delivery intents. The optional `--max-batches=1` through `--max-batches=10` argument bounds a longer run. Migration 015 adds `npm run invitations:status` for a restricted snapshot of pending and expired counts and the oldest pending age. [Invitation delivery operations runbook](./docs/runbooks/foundation-invitation-expiry.md)

Migration 010 adds privacy request intake at `/api/v1/users/me/privacy/requests`. Either client can submit an `export` or `deletion` request and check or cancel its own request. Requests enter `pending_review`. Migration 011 adds operator acknowledgement, which changes the status to `reviewed`. Either client can cancel an open request before or after acknowledgement. Export delivery and account deletion still require a fulfillment workflow.

#### Private privacy review

After migration 011, grant the following to the existing privacy reviewer group and assign its membership to individual operator database logins. Keep the runtime database login out of that group and reserve review-column writes for the migration owner and the restricted review function.

```sql
GRANT EXECUTE ON FUNCTION public.list_pending_privacy_requests(), public.acknowledge_privacy_request(uuid)
  TO companion_privacy_reviewer;
```

Set `DATABASE_URL` in the operator terminal using the individual's restricted login, then run `npm run privacy:review -- list` or `npm run privacy:review -- acknowledge <request-uuid>`. The queue returns up to 50 pending requests, oldest first. Acknowledgement records the database login and time once. An unknown or cancelled request returns a status with a nonzero exit code. Monitor the age of the oldest pending request and revoke the function grants to disable the queue and acknowledgement.

The operator runbook covers triage, restricted access and the approval gates for later fulfillment. [Privacy fulfillment runbook](./docs/runbooks/foundation-privacy-fulfillment.md)

## Commercial fixed fees

Run the private command with an individual PostgreSQL login. Use separate author and approver roles. After migration, the database administrator can grant the following privileges to existing operator group roles. Keep direct table write access with the database owner.

```sql
GRANT USAGE ON SCHEMA public TO fee_authors, fee_approvers;
GRANT SELECT ON public.commercial_fixed_fee_versions TO fee_authors, fee_approvers;
GRANT EXECUTE ON FUNCTION public.draft_fixed_fee(uuid, integer, text, text, bigint, integer, bigint, bigint) TO fee_authors;
GRANT EXECUTE ON FUNCTION public.approve_fixed_fee(uuid, integer) TO fee_approvers;
```

Run npm run commercial with the draft, preview, or approve action and one JSON argument. The draft requires id (UUID), version, transactionKind (ticket, booth, or sponsorship), currency, amountMinor (integer text), priority, effectiveFrom (epoch milliseconds), and effectiveUntil (epoch milliseconds or null). To preview, supply transactionKind, currency, and at (epoch milliseconds). An optional draft object with id and version adds that single draft to the preview. To approve, supply id and version. The rule must start in the future, and a different operator must approve it. An approved rule at the same priority cannot overlap the new rule for the same kind and currency. The proposal and approval record the database login and timestamp.

## Runtime metrics

Set `API_METRICS_PORT`, `WORKER_METRICS_PORT`, and `INVITATION_WORKER_METRICS_PORT` independently to enable loopback-only `GET /metrics` listeners. Use distinct ports when processes share a network namespace. A local collector or sidecar scrapes the listeners. Keep metrics ports out of public ingress.

For a local rehearsal, set the API metrics port to `9100` and the diagnostic worker metrics port to `9101`. If the invitation worker is running, use port `9102` and enable its optional scrape job. Run Prometheus in the same network namespace as the processes it scrapes. [Scrape configuration](./ops/prometheus/companion.local.yml) · [Monitoring runbook](./docs/runbooks/foundation-monitoring.md)

Run `npm run preflight:monitoring` with the collector URL and expected target counts to check the active API and worker roster. Set `PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS` to include invitation worker replicas, and `PROMETHEUS_VERIFY_FOUNDATION_RULES=true` to verify that the six Foundation alert rules are loaded and evaluating successfully. [Monitoring preflight setup](./docs/runbooks/foundation-monitoring.md)

Use companion_http_request_duration_seconds_count for request and error rates and the matching histogram buckets for latency. Monitor companion_db_pool_waiting_clients for connection pressure. Worker attempt outcomes and loop errors are per-process counters. The worker queue gauges reflect shared PostgreSQL state. Aggregate those gauges with max across worker replicas. A worker scrape returns 503 when the database sample fails. Queue age measures time since the oldest claimable job was created, including time already spent retrying.

Set alert budgets after observing the pilot workload. OpenTelemetry tracing and deployment-level dashboards and paging are still planned.

Checked-in Prometheus alert rules for these signals live in [ops/prometheus](./ops/prometheus), with promtool unit tests covering scrape outages, the API error-rate floor and worker queue stalls. Operator triage steps are in the [foundation monitoring runbook](./docs/runbooks/foundation-monitoring.md). Scrape both listeners with the job names `companion-api` and `companion-worker`. CI validates the rules and tests on every change via `.github/workflows/observability.yml`.

## Razorpay sandbox webhooks

Apply migration 006 before enabling the webhook. Configure RAZORPAY_WEBHOOK_ACCOUNT_ID and RAZORPAY_WEBHOOK_SECRET for one sandbox account. RAZORPAY_WEBHOOK_PREVIOUS_SECRET is optional during key rotation. Keep the previous value only for the provider retry window. Store secrets in the deployment secret store.

Subscribe POST /api/v1/payment-webhooks/razorpay to payment.authorized, payment.captured and payment.failed. The API returns 204 after a verified event is stored or recognized as a duplicate. It returns 503 when storage is unavailable so the provider can retry. A valid unsupported event is acknowledged without recording it. The inbox records a small normalized observation, with no full payload or customer contact fields.

This endpoint is disabled by default. Keep live traffic disabled until payment reconciliation, operator replay and retention are operational.
