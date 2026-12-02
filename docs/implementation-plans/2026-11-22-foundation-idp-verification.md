# Foundation identity provider onboarding verification

- **Status:** Implemented and verified locally
- **Date:** 2026-11-22
- **Owner:** Identity and Operations
- **Decision:** Document a provider-neutral staging acceptance checklist from the existing token contract.

## Problem, scope and value

Production OIDC and privileged MFA still need environment-specific verification. An operator needs concrete acceptance criteria for four client registrations, cross-client identity, verified email, signed access token claims and step-up. Ship a staging verification runbook that can be applied to a chosen provider. Keep existing routes and token policy unchanged. Measure whether the staging operator can reproduce each expected auth result and identify the failing boundary with no token disclosure. No direct revenue claim.

## Design and critical review

Use current requirements in identity/tokens.ts and implemented route contracts. Include exact issuer/JWKS/audience and all AUTH settings, approved web and Android client registration, PKCE and redirect rules, RFC 9068 claims, ACR from signed access tokens, key rotation, weak/MFA refresh behavior, and expected 401/403/404/503 cases only where actually implemented. Work through safe staging fixtures for the same person on multiple clients, ordinary member and privileged roles, and verified invitation acceptance. Keep production access, credentials, provider selection, redirect URIs, hosted configuration and client UI out of scope. Do not provide token decoding as authorization proof. Use sanitized evidence, rollback/disable behavior, and an explicit go/no-go checklist. A new token harness or actual authentication to an unselected provider would add handling and adoption scope without solving registration.

## Rollout and acceptance

Own one new runbook only. Verify facts against source, existing token tests and generated Swagger. Run focused local tests. Primary reviews and updates the dashboard. Mark the runbook task complete only when verified. Keep production rollout in progress. No API or schema changes. Rollback removes the documentation artifact.

## Outcome

Devin SWE-2 Flash Medium delivered the staging runbook and corrected primary findings about invitation replay and active membership, normalized token type acceptance, JWKS cache and rotation behavior, refresh assurance, readiness, and sanitized evidence. Primary reviewed the final runbook against the implementation and ran the two token tests and all fourteen HTTP contract tests, including Swagger and the project tracker. All passed. No routes changed and no live provider was contacted. The dashboard marks the staging runbook complete and keeps production Identity rollout in progress.
