# Foundation personal profile and marketing consent

- **Status:** Implemented for personal settings
- **Owning context:** Identity and Organisations
- **Parent:** [Backend plan](./2026-11-20-companion-backend-architecture.md)

## Recommendation and product value

Implement the personal portion of IAM-FR-007 for both clients. Each person needs consistent preferences across app sessions and control over marketing. Demonstrate that changing a preference in one client is visible in the other and withdrawal immediately changes the stored decision. Pilot success can be measured by preference save and read-back success. Revenue impact is unverified.

## Design and trade-offs

Extend the existing principal with optional display name, locale and IANA time zone. Existing users read null values and may clear individual fields with null. Keep identity provider claims and workspace membership outside the editable fields. Use the existing bearer-token boundary and resolve the subject on the server. Store canonical formatting locales including extensions. Validate zones with Node Intl.

Use an append-only record per person and marketing channel, with the latest decision ordered by a database sequence. Default to no consent. Record explicit grants and withdrawals with UTC timestamp, client ID and the consent notice revision. Return the notice revision on read and require it when granting. Allow withdrawal without a revision. Serialize writes per principal and avoid duplicate evidence on identical retries. Directly overwriting a boolean would lose evidence. A separate consent service would add infrastructure without a current consumer.

## Sequence and verification

Add migration 009, then wire profile and privacy endpoints into the existing Identity plugin. Test authentication, account isolation, same-user reads across clients, invalid locale and zone rejection, defaults, repeated writes, withdrawal and stored evidence. Run lint, type-check, build, tests and dependency audit. API failures use the existing handler. Requests and audit records exclude email, phone and IP address.

## Rollout and follow-up

Apply the additive migration before deploying the API. Roll back binaries while retaining consent evidence. Legal and Product must approve the notice text and retention policy before production marketing. The stored preferences are not a delivery decision by themselves. Each delivery module must enforce current consent, channel verification and its applicable provider rules. Data export and deletion remain separate.

## Outcome

The authenticated profile and privacy endpoints use migration 009. Both clients use the same profile key. Marketing defaults to off, grants require the current notice version, withdrawals use a boolean decision, and concurrent retries of the same decision write one evidence row.

Lint, type-check, build, 47 unit tests, 9 HTTP contract tests and 13 PostgreSQL integration tests passed. The dependency audit reported zero vulnerabilities. The migration was verified on a disposable database. The development database and hosted deployment were not changed.
