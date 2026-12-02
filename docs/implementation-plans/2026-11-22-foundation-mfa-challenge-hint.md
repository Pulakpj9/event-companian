# Foundation MFA challenge assurance hint

- **Status:** Implemented and verified locally
- **Date:** 2026-11-22
- **Owner:** Identity and Platform HTTP
- **Decision:** Add an issuer-configured acr_values hint to the existing RFC 9470 challenge.

## Recommendation and evidence

A weak access token for a privileged operation currently yields 401 with insufficient_user_authentication and MFA_REQUIRED. The B2B client must separately discover the issuer assurance value. Send the configured ACR as an optional RFC 9470 acr_values hint whenever OIDC is configured, preserving status, error code and ordinary Bearer challenge. Provider and frontend rollout remain separate. Verify clients can see the actual requirement on both Identity and Events routes.

## Design and trade-offs

Thread the configured ACR through existing HTTP wiring, or use a small challenge handler factory shared by both route plugins. Keep application errors independent of issuer configuration and make config optional only for synthetic app/test composition. Encode the header as an HTTP quoted-string, escaping quote and backslash; current parser only accepts printable non-space ASCII. Do not include any token material. Include the additive header parameter in the existing OpenAPI header descriptions and API contract. Existing clients may continue handling MFA_REQUIRED. No migration, dependency, authorization change or provider network call. Avoid moving all auth into a generic middleware or returning a separate endpoint that could drift. No frontend work.

## Acceptance and rollout

Add focused tests for ordinary 401, configured Identity and Events challenges, escaping, no-config test compatibility and Swagger metadata. Run unit, lint, typecheck, build and contract suite. Deploy with existing AUTH_PRIVILEGED_ACR setting. Reverting metadata and header formatting preserves verification behavior. Primary owns dashboard states and integration review.

## Implementation outcome

Devin SWE-2 Flash Medium wired the optional RFC 9470 acr_values hint through Identity and Events. The shared handler escapes HTTP quoted-string delimiters and preserves ordinary Bearer responses and the MFA response body. The primary reviewed the generated Swagger assertions, runtime wiring and synchronized the staging runbook. Live provider/client verification remains part of rollout.

Primary verification passed lint, typecheck, build, 66 unit tests, 16 HTTP contract tests with --maxWorkers=1, 17 PostgreSQL integration tests on a fresh disposable database, and npm audit --audit-level=high (zero reported vulnerabilities).
