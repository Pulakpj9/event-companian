# Foundation privacy operator review

- **Status:** Implemented and verified locally. Operator provisioning remains a deployment step.
- **Parent:** [Backend plan](./2026-11-20-companion-backend-architecture.md)
- **Decision record:** Use the private PostgreSQL operator-command pattern from [commercial authoring](./2026-11-21-foundation-commercial-authoring.md) for triage. Acknowledgement records review and keeps the request open.

## 1. Executive recommendation

Implement an operator queue and a durable acknowledgement. The requester sees `reviewed` on both clients. This closes the intake-to-triage gap without requiring a support portal or an unapproved fulfillment policy.

## 2. Problem, stakeholders, and success

An intake request currently stays pending until the requester cancels. An operator needs a bounded queue and a traceable handoff. The requester needs visible progress and continued ability to cancel. Support needs a request UUID for correlation. Measure pending-request age and time to first acknowledgement from the existing request timestamp and recorded review timestamp. Establish baselines during the pilot. No direct revenue hypothesis applies.

Acceptance requires a bounded oldest-first queue that returns request ID, kind and creation time, an idempotent acknowledgement attributed to the individual operator login, owner-only status visibility, and race-safe cancellation. Decline, identity proofing, legal holds, serving export data and deletion require separate decisions. `reviewed` means triaged and acknowledges receipt only.

## 3. Existing architecture and DDD ownership

Identity owns `identity_privacy_requests` and personal HTTP routes. Its partial unique index already enforces one open request per account and kind. Users and organisations share no operator permission path. Commerce already uses private commands backed by restricted PostgreSQL functions with `session_user` attribution. Reuse the approach within Identity, with no coupling to Commerce or other bounded contexts.

## 4. Design and contracts

Migration 011 adds nullable `reviewed_at` and `reviewed_by`, a consistency check, a partial pending-queue index on `(requested_at, id)`, and two schema-qualified `SECURITY DEFINER` functions with a fixed search path. Only a restricted reviewer group gets execute grants. Queue reads expose no principal ID or contact details. The functions require no table grants for reviewers and the API login receives no function grants.

Acknowledgement locks the request row, returns `not_found`, `cancelled` or `already_reviewed` for existing failure or retry paths, and writes the audit fields once for an eligible request. User cancellation still acquires the principal lock used by submission and updates only the cancellation column. The returned status prioritizes `cancelled`, then `reviewed`, then `pending_review`. If acknowledgement wins the race, cancellation preserves the review audit fields. If cancellation wins, acknowledgement leaves them empty. All open requests continue to participate in de-duplication.

The private `privacy:review` command supports `list` and `acknowledge <uuid>` with JSON output and sanitized failures. The client contract adds the `reviewed` status to existing responses. Consumers should tolerate the expanded enum on rollout. There are no new public endpoints, jobs, notifications, or external dependencies.

## 5. Critical review and alternatives

A B2B endpoint would merge tenant and platform authority, so reject it. A dedicated platform admin portal needs independently configured operator identity and privileged MFA. Defer it. A support spreadsheet saves code but lacks atomic transitions and consistent requester status. Direct SQL table grants would expose more personal data and make audit attribution unreliable. A case engine would add a new domain without any needed routing, assignment or SLA rules for this slice.

## 6. Reliability, security, and operations

Keep a 50-row queue cap. Use the pending index for bounded oldest-first access. Require individual database logins, restricted network access and separately owned migration and runtime roles. Logs and command output omit credentials and requester identity. The stored review fields provide the first successful transition's audit record. Treat absence of operator grants as disabled review. Support owns queue monitoring. Any hosted alert thresholds need a pilot baseline.

## 7. Delegation and implementation sequence

Implement directly because migration, command, app contract and integration tests are tightly coupled. Add the migration and private command, align user status and readiness, verify grants, concurrency and retries against PostgreSQL, then update operator setup and API docs.

## 8. Testing

Exercise migration/re-run, queue visibility and permission denial using restricted SQL roles, first/duplicate acknowledgement, review/cancel races, API status serialization, duplicate submission after acknowledgement and resubmission after cancellation. Run lint, type check, build, unit, HTTP contract and PostgreSQL integration suites.

## 9. Rollout and rollback

Apply migration 011 first, then deploy API and command, then grant only the two functions to individually authenticated operators. Disable review by revoking grants. Roll back code independently and preserve additive audit columns. Older API code represents reviewed requests as pending until the updated API is restored.

## 10. Open decisions and definition of done

Launch requires real operator access provisioning and audit retention policy. Fulfillment still needs approved verification, data scope, retention rules, export delivery and deletion coordination. This slice is done when the queue and acknowledgement work under restricted credentials, clients see the new status, cancellation is safe during races, and checks are recorded below.

## 11. Implementation outcome

Migration 011, the operator command, requester status and rollout documentation are complete. The authorization and request state transitions were verified on a disposable PostgreSQL database. A separate smoke run seeded an open request on revision 010, applied revision 011, then listed and acknowledged the existing request through the compiled command using a restricted login. The configured development database was left unchanged.

- `npm run lint`, `npm run typecheck`, and `npm run build` passed.
- `npm test` passed 47 tests, `npm run test:contract` passed 9 tests, and `npm run test:integration` passed 15 tests.
- `npm audit --audit-level=high` reported zero vulnerabilities. `git diff --check` passed.
- T3 Code listed `gpt-6.2-astra` as selectable. This continuation ran in the existing `gpt-6.2-sol` session. No work was delegated.
