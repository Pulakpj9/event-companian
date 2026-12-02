# Foundation Discovery and Razorpay OpenAPI coverage

- **Status** — Implemented
- **Created** — 2026-11-23
- **Owners** — Discovery and Commerce provider inbox
- **Request** — Continue Foundation and keep Swagger and the progress dashboard current

## Recommendation and stakeholder outcome

Document the existing HTTP boundaries in their owning route modules and verify generated OpenAPI against Fastify responses. Integrators can identify valid search parameters, understand cache behavior, and distinguish Razorpay authentication, invalid delivery, body limit, conflict, and retryable storage failures. The observable acceptance measure is a contract test for each route that exercises the documented boundary cases. There is no current evidence of support volume or a direct revenue opportunity.

The search route delegates to the public projection query and returns at most 25 public results. The webhook route buffers JSON for signature verification before decoding the event, then forwards normalized supported observations to the inbox. Current Swagger metadata omits the webhook request and body limit and provides sparse search descriptions. It also describes message-only errors where Fastify can emit its default error fields.

## Design and boundaries

| Operation | Contract coverage |
| --- | --- |
| GET `/api/v1/search` | Document required nonblank `q` (1–120 characters), optional `kind` (event or listing), public result fields and bound, nullable summary, cache control, validation error, and dependency failure. Neither bearer authentication nor a request body is required. |
| POST `/api/v1/payment-webhooks/razorpay` | Document JSON sent as exact signed bytes, optional identity content encoding, required `X-Razorpay-Signature`, and `X-Razorpay-Event-Id` required only for supported events. Describe the envelope and payment fields used by the decoder, the 128 KiB limit and the supported observations. Document bodyless 204 and the observed 400, 401, 409, 413, 415 and 503 response bodies. |

Preserve validation order, HTTP status and response contents, raw request bytes, authentication and acknowledgement semantics. Use the Swagger route transform for metadata that would otherwise introduce Fastify runtime validation or change its native error serialization. A signature represented as a request header is sufficient for documentation. Avoid introducing a new runtime security mechanism or suggesting that Swagger can sign a provider delivery. Describe format and conditional requirements without claiming complete schema validation of every Razorpay event.

Discovery continues to own the search query and projection. Commerce owns normalization and inbox persistence. The API composition, domain objects, transactions, database schema, event contracts, dependencies, service configuration, and dashboard UI need no change. Generated Swagger must use synthetic test fixtures and carry no credential examples.

## Alternatives and operational impact

- Route-local metadata keeps documentation by the behavior and allows integration in parallel. Generated contract checks help catch drift where metadata describes the raw webhook shape.
- A separate static OpenAPI file would duplicate the registered routes and can drift when features are disabled.
- Adding request validators to make Swagger generate the metadata would risk rejecting deliveries before HMAC verification or normalizing payloads. Preserve the raw parser and decoder.

The production request path, workload bounds and existing monitoring stay as deployed. Roll out through the regular API build. Revert the documentation metadata and its tests to roll back. Production provider acceptance remains an operational gate.

## Implementation and verification

1. Discovery worker owns `src/modules/discovery/routes.ts` and `tests/contract/discovery.test.ts`.
2. Commerce worker owns `src/modules/commerce/provider-inbox/routes.ts` and `tests/contract/provider-inbox.test.ts`. Read the decoder and store without editing them.
3. Primary reviews both diffs, updates architecture API documentation and tracker, and verifies the complete generated Swagger contract. Keep the documentation opt-in and preserve route registration by feature. Two parallel coding agents maximum. Use verified Devin SWE-2 Flash Medium after the prior OpenCode health failure.

Run each owned contract test, then lint, typecheck, build, unit tests and the full contract suite. Exercise actual HTTP responses through Fastify injection with synthetic payloads and no external network. Check that already supported and ignored deliveries preserve their 204 behavior and invalid signatures remain 401.

## Implementation outcome

Two Devin SWE-2 Flash Medium agents implemented the Discovery and Commerce slices in parallel. Devin was the approved fallback after the earlier OpenCode health failure. Primary review checked both route diffs against the wire responses and corrected the webhook request schema to distinguish supported payment payloads from the envelope-only path for ignored events. The generated webhook body reuses the decoder's envelope and payment shapes. The 413 schema lives only in Swagger, leaving default Fastify serialization in place. The Discovery validation error contains only a message on the wire, as confirmed with injection.

Primary verification passed the 10 focused Discovery and Razorpay contracts, final lint, typecheck and build, 95 unit tests, 21 full HTTP contracts using one worker and a 30-second timeout, and 22 integration tests on disposable local PostgreSQL. The contract suite exercises generated Swagger and HTTP behavior with synthetic requests. The delivery ID condition and event-to-payment-status equality are documented in prose. Staging provider delivery and live service rollout remain separate acceptance work. No commit or deployment was made.
