# Foundation privacy fulfillment runbook

Operator procedure for privacy export and deletion requests in the Foundation slice. Covers requester intake, the private triage queue, acknowledgement, escalation hygiene, and the approval gates that must be satisfied before any fulfillment work begins.

This runbook documents only what is implemented. It does not define legal deadlines, verification standards, retention rules, or fulfillment policy, and it does not authorize any export, deletion, or status change beyond triage acknowledgement. The tracker keeps the `privacy-fulfillment` task pending until those decisions exist.

## Scope and safety rules

- Requester HTTP routes and the `privacy:review` command are the only implemented surfaces. There is no fulfillment worker, case engine, notification, or approval automation.
- Acknowledgement is triage receipt only. It records that an operator saw the request; it is **not** approval to export or delete and does not start any downstream process.
- Keep triage records limited to the request UUID, kind, timestamps, and operator login. Keep raw profile and contact data, `user_id` values, tokens, and invitation material out of tickets and triage notes. Store future verification evidence only in a separately approved fulfillment system.
- Never run ad-hoc `DELETE`/`UPDATE` statements against `identity_privacy_requests` or any other table to "help" a request. The only sanctioned writes are requester submit/cancel through the API and the acknowledgement function.
- Reviewers hold no table privileges. They cannot read `identity_privacy_requests` directly; the queue function returns only `id`, `kind`, and `requestedAt` — no principal ID, client ID, or contact data.
- No standalone regulated case store is shipped. The "support case" referenced in this runbook is an external, manual record (ticket, email thread, or equivalent). Nothing in the repository persists privacy cases, verification evidence, or fulfillment state; do not treat repository tickets, plans, or tracker entries as the system of record for a request.

## Implemented states

`identity_privacy_requests` rows carry `requested_at`, `cancelled_at`, `reviewed_at`, and `reviewed_by`. The requester-visible status is derived, never stored:

| Condition | Status shown to requester |
| --- | --- |
| `cancelled_at` set | `cancelled` |
| `reviewed_at` set, not cancelled | `reviewed` |
| neither | `pending_review` |

`cancelled` takes precedence over `reviewed`: a request acknowledged and later cancelled reports `cancelled` while keeping its review audit fields. `reviewed` is not a terminal or fulfilled state — the request stays open (`cancelled_at IS NULL`), still occupies the per-user/kind open-request slot, remains visible in the requester's open list, and can still be cancelled.

## Requester HTTP contract

All routes require a valid bearer access token from either client (B2C or B2B). No MFA is required for personal privacy routes. Requests are owner-scoped: another user's request returns `404` on lookup and cancel. All identity responses carry `Cache-Control: no-store`.

| Method | Path | Behavior |
| --- | --- | --- |
| `POST` | `/api/v1/users/me/privacy/requests` | Body `{ "kind": "export" \| "deletion" }`. Returns `200` with the request object. Idempotent per user and kind while a request is open (`cancelled_at IS NULL`): a duplicate or concurrent submit returns the existing request, including an already-`reviewed` one. Only cancellation frees the slot; a resubmission after cancel creates a new request with a new UUID. |
| `GET` | `/api/v1/users/me/privacy/requests` | Lists the caller's open (non-cancelled) requests, ordered by kind. |
| `GET` | `/api/v1/users/me/privacy/requests/{id}` | Returns the caller's request in any state; `404` for unknown or foreign IDs. |
| `POST` | `/api/v1/users/me/privacy/requests/{id}/cancel` | Idempotent. Cancels an open request **before or after review**; repeated cancels return the same cancelled result. `404` for unknown or foreign IDs. |

The response object exposes `id`, `kind`, `status`, `requestedAt`, and `cancelledAt` only. `reviewed_at`, `reviewed_by`, `user_id`, and `client_id` are never serialized to requesters.

## Operator triage command

Prerequisites: migrations through `20261121-011-privacy-review` applied, `dist/` built (`npm run build`), and `DATABASE_URL` set in the operator's environment to a login holding the review grants below. `DB_POOL_SIZE` is optional and defaults to 5 when unset. Run from the repository root. In PowerShell, pass the UUID via a variable — a literal `<...>` is parsed as input redirection, not an argument.

```powershell
$requestId = '00000000-0000-0000-0000-000000000000'   # replace with the request UUID
npm run privacy:review -- list
npm run privacy:review -- acknowledge $requestId
```

### `list`

Prints `{"items":[{"id","kind","requestedAt"}]}` — up to 50 pending requests, oldest first. "Pending" means `cancelled_at IS NULL AND reviewed_at IS NULL`. Any request with a review or cancellation timestamp never appears, so an empty `items` array does not prove no open requests exist — reviewed-but-open requests are invisible to this command. There is no pagination and no way to look up a specific request by UUID; correlate IDs through the support channel.

### `acknowledge <uuid>`

Prints `{"status": ...}` where status is one of:

| Status | Meaning | Exit code |
| --- | --- | --- |
| `reviewed` | First acknowledgement; `reviewed_at`/`reviewed_by` recorded once with the database login (`session_user`) | 0 |
| `already_reviewed` | Request was already acknowledged and not cancelled; audit fields unchanged | 0 |
| `cancelled` | `cancelled_at` is set — this is returned even when a review was already recorded, because cancellation is checked first | 1 |
| `not_found` | Well-formed UUID matching no request row | 1 |

A malformed UUID (anything failing the CLI's UUID pattern) never reaches the database: the command prints the usage line and exits 1. Other failure modes: invalid usage prints `Use privacy:review list or privacy:review acknowledge <request-uuid>.` and exits 1; a login without function grants exits 1 with `Privacy review permission denied.`; any other failure exits 1 with `Privacy review failed. Check database settings and migrations.` The command never echoes credentials or requester identity, and an empty queue is a successful `{"items":[]}` response — distinguish it from a failed command by the exit code, not by the absence of items.

### Concurrency semantics

- Duplicate or concurrent acknowledgements are safe: the row lock makes exactly one return `reviewed`; the rest return `already_reviewed`. The audit fields always record the **first** successful acknowledgement.
- Acknowledgement and cancellation race on the same row lock. If cancellation wins, the review fields stay empty and acknowledge returns `cancelled`. If acknowledgement wins, the review stands — but the requester can still cancel afterwards, and any later acknowledge call returns `cancelled` rather than `already_reviewed`, because the function checks `cancelled_at` before `reviewed_at`. The request leaves the queue either way.
- Requests are never deleted by any implemented path; `not_found` means a well-formed UUID that matches no request, not a purged request or a malformed identifier.

## Operator access provisioning

Migration `20261121-011-privacy-review` creates `public.list_pending_privacy_requests()` and `public.acknowledge_privacy_request(uuid)` as `SECURITY DEFINER` functions with a fixed `search_path`, and revokes all execution from `PUBLIC`. Provision access per the README pattern:

```sql
GRANT EXECUTE ON FUNCTION public.list_pending_privacy_requests(), public.acknowledge_privacy_request(uuid)
  TO companion_privacy_reviewer;
```

- `companion_privacy_reviewer` is a group role; assign its membership to individual operator database logins so `reviewed_by` attribution is per-person.
- The API/runtime database login must **not** be a member of `companion_privacy_reviewer` and must not be granted `EXECUTE` on `list_pending_privacy_requests()` or `acknowledge_privacy_request(uuid)`. It does, however, require table access on `identity_privacy_requests`: the requester routes perform `SELECT`/`INSERT`/`UPDATE` (cancellation writes `cancelled_at` only), and the readiness probe `SELECT`s every column including `reviewed_at`/`reviewed_by`. Do not strip those grants — the API cannot serve privacy routes or report ready without them.
- Reviewers get **no table grants** — that is the desired privilege separation, and direct `SELECT` on `identity_privacy_requests` is denied for the restricted test role (verified by the integration suite with SQLSTATE `42501`). Enforcement depends on the grants actually provisioned in the deployed database; the migration only revokes `PUBLIC` execution on the functions and creates no table grants.
- Writes to the review columns (`reviewed_at`, `reviewed_by`) are reserved to `acknowledge_privacy_request()` — a `SECURITY DEFINER` function that runs as the migration owner — and to the authorised migration owner directly. Requester paths never write review columns; they only read `reviewed_at` to derive status and write `cancelled_at`. This is the intended privilege boundary, not a hard guarantee: any login with `UPDATE` on the table could write review columns unless column-level privileges are separately provisioned.
- Because the queue returns no principal identity, an operator cannot act on a request from the CLI alone. Requester correlation must come from the support case that carries the request UUID — this is a deliberate minimization, not a gap to patch with table access.

## Manual triage and escalation procedure

1. **Pick up.** Run `npm run privacy:review -- list`. Record each item's `id`, `kind`, and `requestedAt` in the support case. Do not copy requester profile or contact data into the case.
2. **Acknowledge once triage is real.** Run `npm run privacy:review -- acknowledge $requestId` only when an operator has actually picked up the case. The requester sees `reviewed` immediately after; premature acknowledgement misrepresents progress.
3. **Handle `cancelled`/`not_found`.** `cancelled` means the requester withdrew — close the case, no escalation, even if the request was previously acknowledged. `not_found` means verify the UUID against the case before retrying; do not guess.
4. **Escalate to the approval gate.** Triage ends at acknowledgement. Any request that appears to need fulfillment goes to the gates below; no operator action releases data or deletes records.
5. **Measure.** The queue API exposes only pending requests (`cancelled_at IS NULL AND reviewed_at IS NULL`) with `id`, `kind`, and `requestedAt`. From `list` output alone you can measure pending-review age (oldest `requestedAt`) — nothing more. `list` cannot measure age across all open requests (reviewed-but-open requests are excluded), and the reviewer role cannot compute triage latency (`reviewed_at - requested_at`) because `reviewed_at` is never returned by the queue function; that metric requires separate authorised database access that does not currently exist for reviewers. There is no metric, alert, or SLA for pending privacy requests — do not invent thresholds; establish a baseline from observed pilot volume first.

### Minimum case record (sanitized)

- Request UUID and `kind` (from `list` output)
- `requestedAt` and acknowledgement outcome/status
- Operator database login (already in `reviewed_by` for acknowledged requests)
- Decision and approver identity once gates are defined
- Explicitly excluded: profile fields, contact details, `user_id`, tokens, credentials, invitation material

## Approval gates before fulfillment

None of the following is decided or implemented. Each gate needs an explicit owner decision before any fulfillment slice is built:

| Gate | Owner | Decision needed before fulfillment |
| --- | --- | --- |
| Requester verification | Legal + Security | How identity is proven for export/deletion; what evidence is recorded. No provider or method is chosen. |
| Export scope and delivery | Legal + owning domains + Product | Which stores/tables are in scope per domain (Identity, Commerce, Events, Discovery, provider inbox), artifact format, secure delivery channel, and expiry. |
| Deletion scope and exceptions | Legal + owning domains | What is deleted vs retained; treatment of immutable finance/audit records, legal holds, and records owned by other bounded contexts. |
| Retention and holds | Legal | Retention periods, hold mechanics, and how holds interact with deletion requests. |
| Fulfillment audit evidence | Security + Operations | What evidence a completed request must produce and where it is retained; audit-column access for reviewers is currently absent by design. Evidence requirements must not route bearer tokens, profile data, or contact details through triage-accessible stores. |
| Requester notification | Product | Whether/how the requester is told fulfillment completed — no notification path exists. |

Until these are approved, `reviewed` is as far as the implemented workflow goes — but it is not terminal: the request remains open, occupies the requester's open-request slot for that kind, and can still be cancelled. Do not treat acknowledgement as fulfillment approval, and do not begin manual data gathering or deletion under this runbook.

## Failure modes

| Symptom | Meaning | Action |
| --- | --- | --- |
| `Privacy review permission denied.` | Login lacks `EXECUTE` on the functions (not provisioned or grants revoked) | Confirm group membership; provision per README if this is a new operator |
| `{"status":"cancelled"}`, exit 1 | `cancelled_at` is set — requester withdrew, possibly after a recorded review | Close the case; nothing to triage |
| `{"status":"not_found"}`, exit 1 | Well-formed UUID matches no request (malformed UUIDs fail usage validation before this) | Re-check the UUID from the support case; requests are never deleted, so this is a wrong identifier |
| `{"status":"already_reviewed"}` | Duplicate acknowledgement or race | No action; the first audit record stands |
| `list` prints `{"items":[]}` with exit 0 | Successful empty queue — pending review queue is genuinely empty; says nothing about reviewed-but-open requests | Confirm against requester reports via their own `GET`; do not confuse with a command failure |
| Command exits 1 (`Privacy review permission denied.` / `Privacy review failed. Check database settings and migrations.` / usage line) | The command failed — grants, connectivity, migrations, or arguments | Fix the cause; an empty queue is only valid on exit 0 |
| Queue appears empty but requesters report pending | Request already reviewed/cancelled, or grants/connection wrong | Confirm the requester-visible status via their own `GET`; check `DATABASE_URL` target |
| Requester reports `reviewed` but no fulfillment followed | Expected behavior | Acknowledgement is not fulfillment; route to the approval gates |

## Observability

No metrics or alerts exist for privacy requests. Pending-review age is measured manually from `requested_at` and `list` output; `reviewed_at`-based triage latency is not derivable by the reviewer role and would need separately authorised access. The API readiness probe verifies the `identity_privacy_requests` columns (including `reviewed_at`/`reviewed_by`) exist when identity is enabled — which is also why the API database login requires `SELECT` on the table — so a missing migration 011 surfaces as readiness failure rather than silent misbehavior.

## Rollback

- **Disable review:** `REVOKE EXECUTE ON FUNCTION public.list_pending_privacy_requests(), public.acknowledge_privacy_request(uuid) FROM companion_privacy_reviewer;` (or remove operator group membership). The queue and acknowledgement then fail closed with permission denied; requester HTTP intake, listing, and cancellation are unaffected.
- **Code rollback:** the migration is additive. Reverting API/CLI code leaves `reviewed_at`/`reviewed_by` columns and audit data intact; an older API serializes `reviewed` requests as `pending_review` until updated code is restored.
- Requests, audit fields, and case records are retained; there is no deletion path to roll back.

## Verification

Command names, argument validation, exit codes, JSON output shapes, grant model, state transitions, race behavior, and the readiness probe's column coverage were checked against `src/privacy-review.ts`, `src/modules/identity/privacy-review.ts`, `src/migrations/20261121-010-privacy-requests.ts`, `src/migrations/20261121-011-privacy-review.ts`, `src/modules/identity/privacy-requests.ts`, `src/modules/identity/routes.ts`, `src/platform/readiness.ts`, `src/platform/config.ts`, `package.json`, and `README.md`. Focused coverage lives in `tests/integration/outbox.test.ts` (request intake/ownership, restricted-role denial, acknowledgement races) and `tests/contract/identity-events-openapi.test.ts` (route contract). `tests/contract/identity-events-openapi.test.ts` was run and passed (5 tests). The PostgreSQL integration suite was not run here because no disposable `TEST_DATABASE_URL` was provisioned.
