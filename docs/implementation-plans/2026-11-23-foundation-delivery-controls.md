# Foundation delivery controls

- **Status** — Implemented
- **Date** — 2026-11-23
- **Owner** — Identity

## Recommendation and stakeholder outcome

Give Operations a read-only invitation backlog report before enabling encrypted invitation delivery. Give future marketing callers a service method that performs the current consent check and invokes the adapter only if that check allows the attempt. Outcomes are a verified restricted queue snapshot and executable coverage for no submission on denial or database failure. This adds no external dependency and assumes no provider, pilot volume, or revenue.

## Invitation backlog report

Migration 015 adds `public.invitation_delivery_queue_status()`, a single aggregate statement joining the existing encrypted delivery queue to unaccepted parent invitations. Return `pending`, `expired` and `oldest_pending_age_seconds`; divide the queue at `expires_at <= statement_timestamp()` and use the same statement time for age, floored in seconds with a zero lower bound. Return null age for an empty pending queue. Use SECURITY DEFINER with `search_path = pg_catalog, pg_temp`, public-qualified relations, and revoke default PUBLIC execution. The command uses the existing restricted PostgreSQL role pattern with an additional explicit function grant. No table privileges, PII, key material, per-row output or mutations.

`npm run invitations:status` uses exported database settings. It rejects arguments before accessing the database, prints one JSON object using decimal strings for the two bigint counts and oldest seconds, and emits fixed diagnostics on failure. Empty queue is success. An operator-only aggregate may scan the queue and inherits the existing five-second statement timeout. Do not call it on the API readiness or scrape path. Apply migration before running the command and revoke only its grant to roll back. Tests exercise real data, expiry classification, and role grants on a disposable PostgreSQL instance.

## Marketing submission boundary

Expose `submitMarketingWithConsent(userId, channel, submit)` from existing Identity personal settings. Reuse `hasMarketingConsent` for the single current indexed read. Invoke the supplied asynchronous adapter exactly once with the same `userId` and `channel` only if the read grants consent. Return `{ status: 'denied' }` or `{ status: 'submitted', result }` and propagate read/send errors. Re-evaluate on every invocation. The adapter and destination verification are trusted server-side responsibilities. The caller verifies deliverability and prepares its payload before calling the guard, and the adapter submits promptly without an intervening queue or retry. A concurrent withdrawal after the read cannot recall an already submitted message. Keep the check lock-free and preserve existing consent and HTTP behavior.

Use tests through the real PostgreSQL-backed Identity service with an in-process provider boundary. Offer no marketing jobs, real provider call, new delivery consent storage, automatic retries, or HTTP endpoint. This adds no production sender. Revert the service method to roll back.

## Parallel ownership and release validation

Invitation owns migration 015, its private CLI and store, and the invitation expiry runbook. Marketing owns the existing personal-settings service and consent runbook. Primary owns migration registry, npm script, PostgreSQL tests, dashboard and Swagger verification. Use the existing migration, lint, build, test and contract workflows. An alternative of wiring the backlog into frequent health checks introduces database load and coupling. An alternative of checking consent at enqueue time would miss later withdrawal. Delivery provider, scheduling, observability rollout, and legal approvals stay at their existing gates.

## Implementation outcome

Two Devin SWE-2 Flash Medium agents implemented the independent invitation and marketing slices. The primary wired migration 015 and the npm command, reused the consent read directly, and added PostgreSQL assertions for empty and populated snapshots, age, permission checks, and grant/withdrawal/failure behavior.

Lint, typecheck, build, 142 unit tests, 21 HTTP and Swagger contracts, and 24 integration tests passed. The compiled report returned only aggregate fields on migrated disposable PostgreSQL and rejected an unexpected argument before reading configuration. The database was removed after verification. There are no public API changes. Provider and sender integration and deployment scheduling remain open.
