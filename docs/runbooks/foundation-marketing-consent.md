# Foundation marketing consent runbook

Identity personal settings provide `hasMarketingConsent(userId, channel)` for a current decision and `submitMarketingWithConsent(userId, channel, submit)` for a guarded submission. Production sender integration remains open.

`submitMarketingWithConsent` performs one fresh consent read. A current grant invokes `submit` once with the checked user and channel and returns `{ status: 'submitted', result }`. A denial returns `{ status: 'denied' }`. Read and submission errors propagate. Verify the destination and prepare the payload before calling this method. The callback must submit promptly for that same user and channel. Run any later retry through the guard again.

## Contract

- `hasMarketingConsent(userId, channel)` returns `true` only when the **latest** append-only decision in `identity_marketing_consent` for that exact `(user_id, channel)` is an explicit grant recorded against the **current** notice version (`marketing-v1` in `src/modules/identity/personal-settings.ts`).
- It returns `false` when there is no decision, the latest decision is a withdrawal, or the latest grant cites a superseded notice version. There is no cache; each call reads PostgreSQL.
- `channel` is one of `'email' | 'sms' | 'whatsapp' | 'push'`. Marketing consent does not cover transactional messages; those follow different rules and must not reuse this check.
- Consent is scoped per user and channel. A grant on `email` says nothing about `sms`, and one user's decision never applies to another.

## Required caller behavior

1. **Use the submission guard for every attempt.** Call `submitMarketingWithConsent` for each recipient and channel and make the provider call inside its callback. Repeat the guard on each retry so the latest withdrawal applies.
2. **Stop on read errors.** If the call rejects (database outage, timeout), do not send. Treat the failure as retryable and surface it through the worker's normal failure handling; never convert an error into a `false`-equivalent silent skip or a send.
3. **Check channel verification separately.** Consent is not deliverability. A granted channel still requires whatever address/number verification the channel demands.
4. **Handle the race honestly.** A withdrawal can land between the consent read and the provider accepting the message. The check cannot recall an accepted send; do not claim it does. Minimize the window by checking as late as possible.
5. **Keep the read lock-free.** The check performs a single indexed read (`identity_marketing_consent_latest_idx` on `(user_id, channel, id DESC)`). Do not hold a transaction or lock across the provider call.

## Audit trail

Every decision is an append-only row in `identity_marketing_consent` (`granted`, `notice_version`, `client_id`, `recorded_at`). Support and compliance can reconstruct a user's consent state per channel by ordering rows by `id`; the latest row is authoritative. Old notice versions remain in history and simply stop authorizing sends.

## Failure modes

| Symptom | Meaning | Action |
| --- | --- | --- |
| `false` for a user who believes they opted in | Latest decision is a withdrawal, or the grant cites an old notice version | Show the user their recorded decisions via `GET /api/v1/users/me/privacy`; have them re-accept the current notice |
| Repeated read errors | PostgreSQL unreachable | Pause sends for affected workers; the check fails closed by propagating the error — no sends occur while it cannot be evaluated |

## Observability

Future senders should emit low-cardinality outcomes by channel, such as `submitted`, `denied`, and `error`, so denial rates and dependency failures are measurable without per-user labels. These metrics depend on production sender integration.

## Rollback

The check is additive and internal. Removing callers (none exist) or reverting `hasMarketingConsent` does not affect profile, privacy, or consent-mutation HTTP behavior.
