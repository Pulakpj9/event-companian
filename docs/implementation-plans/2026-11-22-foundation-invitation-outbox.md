# Foundation invitation delivery outbox

- **Status:** Implemented and verified locally
- **Date:** 2026-11-22
- **Owner:** Identity and Organisations
- **Decision:** Add durable opt-in queueing in the invitation transaction. Keep delivery and key provisioning separate.

## Recommendation and outcomes

Manual forwarding is the current pilot flow. An optional durable intent gives a future email worker a retriable handoff without relying on frontend delivery. Verify that failed queue writes cannot issue a usable invitation. Keep the existing 201 token response for compatibility, and do not claim mail was delivered. No revenue forecast.

## Boundaries and design

Add an Identity-owned invitation delivery outbox with one row per invitation ID, cascading delete via the existing unique ID. Store only ID, timestamps if needed, and authenticated encrypted token material; read recipient and expiry from the owning invitation later. Use Node crypto AES-256-GCM, fresh 12 byte IV per seal, full 16 byte tag, and authenticate the invitation UUID as AAD. Implement a narrow typed seal/open module. Construct the sealer from an explicitly configured canonical base64 32-byte key, reject malformed config, and keep it out of logs. Pass the optional adapter to createIdentityService in API composition. If enabled insert into the outbox in the same transaction as invitation and audit. If disabled retain manual flow. Remove queued material when the invitation is redeemed in the same transaction; revoked or removed invitations cascade. Expired items must be skipped and purged by the future consumer, and this feature should stay disabled until that lifecycle and provider are deployed. No external network or sender. No new HTTP route; update existing Swagger invitation description to state conditional queued intent and unchanged status semantics, never exposing config or ciphertext.

## Critical review and rollout

The existing job outbox requires a probe foreign key. Reusing it would couple invitation delivery to diagnostics. Plaintext durable tokens increase exposure; encryption and AAD limit this. Sending synchronously adds partial failure. No automatic key rotation or replay service. A future worker must claim/recheck eligibility and handle delivery retries, duplicate provider submissions, and key retirement. Apply additive migration first. Keep manual flow default; disabling stops new queue items. Never use real recipients or provider credentials in tests.

## Implementation and acceptance

Use migration 013 with forward upgrade, then wire composition and tests. Verify disabled path, atomic failure, tamper resistance, token not plaintext, AAD isolation, successful redemption cleanup and revoke cascade on disposable PostgreSQL. Verify generated invitation Swagger metadata. No external sends. Primary reviews, verifies and owns tracker status.

## Implementation outcome

Devin SWE-2 Flash Medium implemented the outbox and addressed the primary review finding. Migration 013 is required for all Identity-enabled deployments because redemption clears queued intent even when the encryption key is unset. Readiness checks this prerequisite. Existing invitation issuance and redemption response shapes remain in place. Swagger describes opt-in queueing. Provider sending, expiration and key rotation remain open.

Primary verification passed lint, typecheck, build, 95 unit tests, 16 HTTP contract tests with one worker, 21 PostgreSQL integration tests on a disposable database and npm audit --audit-level=high (zero reported vulnerabilities). A separate disposable readiness run verified migration 012 with Identity enabled returns 503, with Identity disabled returns 200, and after upgrading to 013 returns 200 with Identity enabled. Mixed-key redemption cleanup passed. The tracker marks the outbox complete and automated delivery pending.
