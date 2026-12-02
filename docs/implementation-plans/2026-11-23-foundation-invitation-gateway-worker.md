# Foundation invitation gateway and worker

- **Status** — Implemented
- **Date** — 2026-11-23
- **Owner** — Identity and Operations

## Recommendation

Provide an opt-in worker that calls a configured, deployment-owned HTTPS invitation gateway. This completes the repository's queue-to-transport composition without choosing a mail vendor or defining client links. Acceptance requires a compiled worker reaching a local HTTPS fixture and confirming the exact attempt in disposable PostgreSQL. Live activation depends on a gateway that implements the contract and on approved mail delivery configuration.

## Adapter contract

Expose `readInvitationGatewayConfig(env)` and `createInvitationGateway(config, request?)` from `src/modules/identity/invitation-delivery-gateway.ts`. Require `INVITATION_GATEWAY_URL` (HTTPS base URL with optional path prefix and no credentials, query, or fragment) and `INVITATION_GATEWAY_BEARER_TOKEN` (visible bearer-token syntax, nonempty and bounded). Use them only for this process. The adapter exposes the existing `submit` and `lookup` callback types. Requests are scoped to `/v1/invitation-submissions/{submissionToken}` under the configured base path. The UUID is a stable attempt reference. Only generated canonical UUIDs are accepted as path segments.

- POST provides `{ invitationId, email, token, expiresAt }`, with expiry in ISO 8601 UTC. Use the submission token as the `Idempotency-Key` header as well as the path reference.
- GET has no body and performs lookup only.
- Authenticate both with a bearer header. A successful JSON response with exact matching `submissionToken` and `status: "accepted"` is definitive. Treat every other response, redirect, timeout or transport failure as unknown. Reuse the repository bounded JSON reader and combine caller cancellation with its five-second deadline. Never log headers, payload, URLs, tokens or response details.

A deployment gateway owns durable idempotency and reconciliation with its provider. It must return accepted only after definitive provider acceptance. This worker never resubmits an unresolved attempt. Existing safe expiry and manual forwarding behavior remains.

## Worker composition

Expose `runInvitationDeliveryWorker(db, sealer, gateway, signal, observe)` from `src/modules/identity/invitation-delivery-worker.ts`. The gateway is structurally `{ submit, lookup }`. Observe only low-cardinality operation and outcome labels. On each sequential iteration submit at most one item. Reconcile at most one item every five seconds using an in-memory exclusive UUID cursor that resets at the end of the scan. Wait one second between iterations. Hand both adapter callbacks combined operation and shutdown abort signals. Stop starting work after shutdown and propagate database errors to exit nonzero. Restart can begin a new scan safely because lookup is read-only and confirmation is fenced.

`src/invitation-worker.ts` composes the worker, regular DB config, gateway and the required existing invitation encryption key. Handle SIGINT/SIGTERM gracefully, cancel idle delays, await active work and always close the pool. Invalid startup and runtime errors print only a fixed operational message. Log only operation/outcome labels for non-idle work. Expose the command through `npm run start:invitation-worker`. This is a separate optional process alongside the unchanged diagnostic worker. Apply through migration 017 before enabling it. Stop the process to roll back.

## Parallel ownership and verification

The gateway agent owns its adapter and focused unit tests. The worker agent owns its runtime loop and entrypoint. Primary owns the package command, runbook, PostgreSQL integration tests, compiled HTTPS rehearsal, tracker and Swagger. No new dependencies, routes, schema, provider acquisition or deployment. Verification includes malformed and ambiguous gateway results, cancellation and URL handling, confirmed queue state, and graceful shutdown. Provider enrollment, gateway hosting, real account verification and rollout scheduling remain dependent on deployment inputs.

## Implementation outcome

Two Devin SWE-2 Flash Medium agents implemented the gateway and worker in parallel. Primary review reused the bounded JSON reader for transport and the existing submission and reconciliation services for the worker. The worker stops on its first decryption failure. Its observer emits only operation and outcome labels.

Lint, typecheck, build, 196 unit tests, 21 HTTP and Swagger contract tests, and 29 PostgreSQL integration tests passed. The compiled worker used a column-scoped login on disposable PostgreSQL and confirmed two exact attempts against a locally trusted HTTPS fixture. A failed POST response was recovered by lookup with one POST per attempt. The fixture checked strict request shapes, rejection of HTTP configuration, and no sensitive log output. The integration suite exercised graceful cancellation and wrong-key handling. The fixture database, login, certificate and process were removed.

No public HTTP routes or schema changed. Live activation still requires a deployed gateway, an approved mail provider and delivery configuration, and worker scheduling.
