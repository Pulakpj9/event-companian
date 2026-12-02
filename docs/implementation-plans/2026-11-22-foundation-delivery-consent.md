# Foundation marketing delivery consent decision

- **Status:** Implemented and verified locally
- **Date:** 2026-11-22
- **Owner:** Identity and Organisations
- **Decision:** Extend the existing personal settings service with a narrow consent read. No new HTTP or data contracts.

## Recommendation and outcomes

Expose an internal typed read that future marketing senders must call for each delivery attempt. A withdrawal must affect a subsequent authorization check. Default to denied if there is no applicable evidence, and preserve infrastructure errors for callers to retry without sending. Support and compliance can trace behavior to the existing append-only consent history. Actual dispatch and policy approval remain separate.

## Design, boundaries and trade-offs

In personal-settings.ts add hasMarketingConsent(userId, channel) using the existing Kysely connection. Read only granted and notice_version for the latest decision by sequence scoped to user and channel and return true only for an explicit grant with the current configured notice version. Old notice evidence stays in history. No cache, joins, lock, extra database indexes, dependency, migration or provider. PostgreSQL index (user_id, channel, id DESC) supports this read. Keep profile, stored preferences, and HTTP response behavior unchanged. Expose the check through existing createIdentityService().personal. Marketing and transactional messages have different consent rules. Future outbound workers must check immediately before each provider submission, stop on read errors, check channel verification separately, and handle the race after the database read without claiming recall of accepted messages. Holding a database lock during a network call and copying consent at enqueue time were rejected.

## Implementation, verification and rollout

Delegate personal-settings.ts, a regression in the existing PostgreSQL integration file to reuse its database setup, and a new docs/runbooks/foundation-marketing-consent.md if needed for caller instructions. No tracker changes by the worker. Verify default denied, latest grant, withdrawal, mismatched subject/channel, superseded notice, and propagation of infrastructure failure where practical. Document that no sender yet calls this and avoid confidence claims about launch. Use existing deploy and rollback path; no external setup. Primary verifies integration tests and Swagger (no changed routes), then records status. Future measure consent denial and dependency failures using low-cardinality outputs.

## Implementation outcome

Devin SWE-2 Flash Medium implemented the scoped consent read, PostgreSQL coverage and caller runbook. Primary review confirmed latest-evidence ordering, channel and user isolation, no authorization on stale notice or withdrawal, and error propagation. Primary verification passed lint, typecheck, build, 48 unit tests, 14 HTTP contract tests including Swagger, and 17 integration tests on disposable PostgreSQL. The internal decision is complete in the dashboard. Sender wiring remains pending. No API or Swagger changes were required.
