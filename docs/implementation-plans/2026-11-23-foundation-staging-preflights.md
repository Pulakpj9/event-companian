# Foundation staging preflights

- **Status** — Implemented
- **Owners** — Identity and Platform Operations
- **Date** — 2026-11-23

## Recommendation and outcome

Automate two read-only checks from the existing rollout runbooks. Identity operators can confirm discovery metadata and that at least one configured RS256 public verification key is usable before requesting staging tokens. Monitoring operators can compare an explicit replica roster with the collector's API and distinguish a missing or unhealthy target from a transport failure. The measurable outcome is a repeatable, sanitized exit status for each prerequisite. The checks supplement staging token issuance, key rotation, Grafana and paging acceptance. No demand, revenue, or live rollout evidence is assumed.

## Interfaces and boundaries

- `npm run preflight:identity` reads the ordinary `AUTH_*` environment through `readIdentityConfig`. Fetch the OIDC discovery URL by appending `/.well-known/openid-configuration` to the configured issuer path without a duplicate trailing slash. Reject an issuer query or fragment for discovery. Require an exact metadata issuer and a normalized HTTPS `jwks_uri` matching the configured JWKS address. Fetch only that configured address. Require at least one usable RSA verification key for RS256, allowing absent optional `alg`, `use`, `key_ops`, and `kid`. Reject private key material as a candidate. Validate importability using the existing jose dependency and a 2048-bit minimum. Emit only a verification key count on success.
- `npm run preflight:monitoring` reads `PROMETHEUS_URL` and explicit positive integer `PROMETHEUS_EXPECT_API_TARGETS` and `PROMETHEUS_EXPECT_WORKER_TARGETS` (1–1,000 per job). Accept an operator-configured HTTPS base path or HTTP on literal loopback. Reject credentials, query and fragment. Fetch the Prometheus `/api/v1/targets?state=active` JSON endpoint. Count the exact jobs by effective `labels.job`, require exact counts and every matched target to report `health: "up"`. Ignore unrelated jobs. Print only expected/observed/up counts for the two jobs. Return a nonzero status on a mismatch or malformed response.
- The primary supplies `src/platform/preflight-json.ts` with an exported `fetchPreflightJson(url: URL, request?: typeof fetch): Promise<unknown>`. Use a 5-second whole-request deadline, prohibit redirects, require successful HTTP status, and cap the response stream at 1 MiB. Errors from endpoints must reach the CLI as fixed, sanitized messages. Commands run with exported environment values and read no credentials or application data beyond their documented configuration. Live connectivity requires access through the deployment's existing network controls.

No API routes, database change, jobs, provider activation, or dependencies. Commands run only on operator invocation. Status evidence contains no URLs, keys, tokens, headers, collector targets or response payloads. No runtime latency impact. The monitoring check is a point-in-time snapshot based on operator counts. Treat read failures and invalid configuration as failed preflights. Neither tool asserts SLA compliance or provider/client policy from a single response.

## Implementation, review and rollback

Delegate two disjoint slices. Identity owns `src/identity-preflight.ts`, `src/modules/identity/provider-preflight.ts`, `tests/unit/provider-preflight.test.ts`, and the identity provider runbook. Operations owns `src/monitoring-preflight.ts`, `src/platform/monitoring-preflight.ts`, `tests/unit/monitoring-preflight.test.ts`, and the monitoring runbook. The primary owns the common HTTP reader and its focused tests, package scripts, dashboard, and acceptance. Domain decisions and existing configuration remain with their owners.

A manual checklist is the fallback and remains appropriate for an authenticated or incompatible collector. Reusing the actual runtime configuration and local synthetic fixtures avoids duplicate policy and staging dependencies. Validate against mocked HTTP boundaries, smoke the compiled commands with synthetic configuration or loopback services, and run lint, types, build, unit and Swagger contracts. Revert the scripts independently to roll back. Keep both live rollouts open.

## Implementation outcome

Two Devin SWE-2 Flash Medium agents implemented the Identity and Operations commands in parallel. The primary added the shared JSON reader, corrected canonical count and URL validation, and kept Identity output limited to known diagnostics. The Identity command inspects the modulus from the JOSE-imported Web Crypto key, avoiding a second key import.

Primary validation passed lint, typecheck, build, 142 unit tests, 21 HTTP and Swagger contracts, and 23 integration tests on disposable PostgreSQL. The dependency audit reported zero vulnerabilities. A real loopback HTTP response confirmed the body-streaming deadline and redirect refusal. Compiled smoke checks against loopback HTTP and locally trusted HTTPS fixtures verified exact target counts, unhealthy targets, unmatched counts, an oversized response, sanitized failures, and issuer/JWKS matching with an ephemeral RS256 key. The Identity command made no request to the unexpected address. No public routes or schema changed.

Staging discovery and collector access still need operator verification with the actual rollout settings. Token issuance, key rotation, MFA challenges, hosted dashboard import and paging remain on the rollout checklist.
