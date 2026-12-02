# Foundation shared transaction access policy

- **Status:** Implemented and verified locally
- **Date:** 2026-11-22
- **Owner:** Commerce
- **Decision:** Provide an internal pure decision for explicit participant grants. See the EventOS launch contract.

## Recommendation and outcomes

Set a testable default-deny policy before checkout begins. Buyers need access to their own transaction data and sellers to their scoped views. Membership or a workspace selector alone must never confer access across transactions. Business value is preventing accidental privilege crossover and keeping request authorization testable. No revenue hypothesis.

## Boundaries and design

Use one pure Commerce domain function. The trusted resource descriptor contains transaction ID, selling workspace, buyer (one discriminated person or workspace ID), and purpose. The trusted grant names transaction ID, purpose, side, and allowed action, and carries revocation status. Use explicit finite actions read and read_financial only at this stage. Actor input is a person ID or a workspace ID together with an authoritative membership/permission result already determined by Identity for the relevant workspace. Require exact subject or workspace, resource ID, purpose, side and action. A workspace decision requires current active membership and permission; personal actors can match only a person buyer. Revoked, mismatched and absent grants deny. Where buyer and seller workspaces are identical, the requested side still selects the grant and projection. Use an action decision only, with explicit allowlisted projection and transactional read/recheck left to the resource owner. No storage, API, DDD seam refactor, generic RBAC engine, application wiring or checkout grant issuance.

## Critical review and rollout

The platform has no booking or checkout aggregate yet. A generic grant table would encode unproven ownership and lifecycle assumptions. A pure policy implements the invariant and avoids inventing persistence. This helper grants nothing unless a future owning use case supplies authoritative data and invokes it. Do not claim cross-workspace access is deployed. Rollback removes the unused internal function.

## Implementation and acceptance

Delegate only a new Commerce domain file, focused pure unit tests and optional companion policy note. Cover allowed person buyer, both allowed workspace sides, grant mismatch and revocation, unauthorised member, finance action distinction and same-workspace side isolation. Primary verifies CI commands and keeps the parent grant rollout open. No Swagger changes expected in this slice.

## Implementation outcome

Devin SWE-2 Flash Medium implemented the internal policy and ten focused tests. Primary review confirmed exact grantee matching, distinct actions, side isolation, and default deny for missing access. Primary reran the ten focused tests, lint on both files, npm run typecheck and the whitespace diff check. All passed. No HTTP routes changed. The tracker marks the internal policy complete while checkout integration remains pending. A future owning use case must supply only authoritative current grant state and independently authorize and project the resource.

Identity now exposes `authorizeOrganisationPermission`, which returns the scoped `{ organisationId, userId, permission }` after the existing organisation lock, active-membership, exact-permission, and privileged MFA checks. `requireOrganisationPermission` delegates to that check and keeps the same Events behavior. Checkout must resolve the workspace and permission server-side and check participant grants in the same PostgreSQL `READ COMMITTED` transaction. The membership read uses that isolation level to see changes committed while acquiring the organisation lock.
