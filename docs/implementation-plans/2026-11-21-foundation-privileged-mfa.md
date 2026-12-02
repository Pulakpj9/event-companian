# Feature Implementation Plan for privileged workspace MFA

- **Status:** Implemented and verified locally
- **Author:** Codex
- **Created and updated:** 2026-11-21
- **Owner:** Identity and Organisations
- **Decision record:** Enforce provider-attested MFA at the workspace authorization boundary. See [Security architecture](../architecture/05-security-scalability.md).

## 1. Executive recommendation

Use the configured issuer's exact `acr` claim in an already verified access token to establish MFA. Require this assurance when creating a workspace, accepting an invitation with privileged access, managing a team, or accessing protected workspace resources as a privileged member.

## 2. Problem statement and stakeholder context

Companion currently accepts the same token strength for ordinary and privileged workspace operations despite the PRD's MFA requirement. Owners can assign sensitive grants, and admins handle team access. A stolen password or a weaker session should not authorize the privileged journey. Users holding different roles across workspaces need personal and ordinary workspace flows to remain available. The B2B clients need an actionable challenge to obtain a stronger token. Measure challenge completion and privileged sign-in failures during the pilot. There is no verified direct revenue impact.

## 3. Existing architecture and findings

`tokens.ts` verifies the issuer, signature, audience, type and allowed client before returning Identity claims. Team operations use the organisation row lock and current membership. Event authoring uses the same Identity permission evaluator in the mutation transaction. Personal routes, public discovery and private PostgreSQL commands use separate authority paths. No data migration, new service or dependency is needed.

## 4. Domain and access boundary

The Identity application boundary owns the verified actor and role-to-assurance policy. The configured issuer owns factors and account recovery. Owners and access with Admin, finance role or finance view, team management, event exports, or refund approval require MFA. MFA classification is separate from the rule limiting privilege delegation to owners. Events consumes the typed Identity actor and keeps the existing permission and audit boundaries. A workspace capabilities listing remains available as a selector. Protected resource access still rechecks the relevant membership.

## 5. Technical design

Require `AUTH_PRIVILEGED_ACR` whenever OIDC is configured. Validate the setting and use a case-sensitive exact match against the signed access-token claim. Missing, malformed or unmatched claims do not convey MFA. Use the existing bearer token checks and no extra network call. The verified assurance is carried as a boolean alongside the internal user ID. It is never accepted from API body or request headers beyond the verified token. The membership check runs first for existing workspaces, so an unrelated caller sees the existing denial and learns no required assurance for another workspace.

A caller otherwise authorised for a protected operation gets HTTP 401 with the RFC 9470 `insufficient_user_authentication` bearer challenge and JSON `MFA_REQUIRED` when assurance is missing. The B2B app requests the configured issuer context, obtains a new access token, and retries according to the operation contract. A failed check occurs before workspace writes or audit. Existing HTTP counters measure response status without user IDs or token claims. No user-facing UI is changed in this backend slice.

## 6. Alternatives and trade-offs

A single policy for every B2B login would unnecessarily block ordinary operations and ignore users with different roles in different workspaces. Route-only checks risk missing invitations and role changes and duplicate membership logic. Trusting enrollment or an unverified client signal would leave weaker sessions usable. The explicit issuer context requires a provider contract and deployment configuration, but works without storing factors or assuming that unrelated providers use the same codes.

## 7. Delegation

Implement directly because issuer validation, application authorization and HTTP response behavior are tightly coupled.

## 8. Implementation sequence

Validate configuration and the signed claim, propagate the typed actor, enforce the policy at the existing team and resource boundaries, return the shared challenge, then document and test the rollover.

## 9. Testing strategy

Verify signed tokens with matching, missing and malformed `acr`. Verify absent configuration fails when identity is enabled. Exercise denial and success on workspace creation, privileged redemption, team actions and Events. Verify role changes are enforced on the next request, ordinary flows still succeed with a weaker token, and unauthorised users receive the existing denial. Run all repository checks against disposable PostgreSQL.

## 10. Rollout and rollback

Configure and validate the chosen provider's context in staging before deploying. Ensure the provider includes it in Companion access tokens only after satisfying the approved MFA policy, including refresh and fallback behavior. Configure each B2B client to request that context and handle the challenge. Apply the normal deployment procedure. No migration is needed for this slice. Rolling back the binary removes API-side enforcement, so keep the provider-side MFA policy active and restrict privileged traffic during rollback.

## 11. Risks, assumptions, and open decisions

Assume the selected provider can put the agreed context into the verified access token. Production verification must confirm that weaker sessions and silent refresh cannot acquire the stronger context. This slice enforces assurance strength. Time-bounded reauthentication for future refunds, sensitive exports and platform super-admin workflows needs separate route-specific policy. Private PostgreSQL operator authentication is provisioned separately.

## 12. Definition of done

The backend enforces privileged workspace MFA without blocking ordinary journeys, tests exercise the actual authorization boundaries, and provider setup and rollout are documented.

## 13. Implementation outcome

The backend now requires issuer-attested MFA for workspace creation, privileged invitation redemption, team management, and privileged member access to supported workspace resources. Signed-token tests cover exact, missing and malformed context claims. PostgreSQL HTTP checks verify that the same ordinary workspace session is challenged once a privileged grant becomes active. No schema, local environment, or live identity provider was changed.

- `npm run lint`, `npm run typecheck`, `npm run build` and `git diff --check` passed.
- `npm test` passed 48 tests and `npm run test:integration` passed 16 on disposable PostgreSQL.
- `npm run test:contract` passed 10 tests when run by itself. The initial parallel run timed out in the existing Swagger test.
- `npm audit --audit-level=high` reported zero vulnerabilities.
- Implemented directly without delegation. The production issuer flow and B2B challenge UI still require validation against the selected provider.
