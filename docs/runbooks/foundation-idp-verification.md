# Foundation identity provider verification runbook

Staging acceptance procedure for onboarding a production OIDC provider against the Foundation identity routes. This runbook verifies that a chosen provider can issue tokens the backend accepts, that privileged workspace operations enforce step-up authentication, and that the staging operator can identify the failing boundary without exposing token material.

The backend contract is defined by `src/modules/identity/tokens.ts`, `src/modules/identity/routes.ts`, `src/modules/identity/service.ts`, and `src/modules/identity/access.ts`. Where a behavior is provider-owned and invisible to the API, it is marked **provider-side**; everything else is **backend observable** as an HTTP status, header, or response body.

## Scope

- Run these checks with a staging deployment, a staging provider tenant, and synthetic users.
- Covers the four expected client registrations (two B2C, two B2B), cross-client principal resolution, verified email, signed access-token claims, privileged MFA step-up, key rotation observation, and implemented error cases.
- Out of scope: provider selection, hosted provider configuration, redirect URI approval, client application UI, production rollout, and any change to routes or token policy. Token decoding is diagnostic only — it is never proof that authorization succeeded; only observed HTTP results count.

## Prerequisites

1. A staging API and worker deployment with all migrations applied (identity tables exist; see `src/platform/migrations.ts`).
2. All six `AUTH_` environment variables set together — partial configuration prevents API startup by design (`readIdentityConfig`). Values must satisfy:
   - `AUTH_ISSUER` and `AUTH_JWKS_URL`: HTTPS URLs, no embedded credentials or fragment.
   - `AUTH_AUDIENCE`: the exact audience the provider stamps on Companion API access tokens.
   - `AUTH_B2C_CLIENT_IDS` / `AUTH_B2B_CLIENT_IDS`: comma-separated, non-empty, and disjoint client IDs. Only B2B client IDs can call workspace routes.
   - `AUTH_PRIVILEGED_ACR`: the exact, case-sensitive `acr` value the provider issues only after the approved MFA flow. Use up to 255 visible ASCII characters, excluding spaces.
3. Disposable staging fixtures: one person provisionable on each client type, one ordinary member, one privileged member (for example the `finance` role or a `team.manage` grant), one invitation addressed to the fixture person's verified email, and a second still-active invitation for the already-member `409` check.
4. `API_DOCS_ENABLED=true` on the staging instance only when you need the generated contract at `/docs` and `/docs/json` or the project-progress pages. The application does not authenticate docs routes itself; restrict `/docs*`, `/project-progress`, and `/api/v1/project-progress` with deployment access controls. Protected API routes still require bearer credentials.
5. A recording method for evidence (status codes, headers, response bodies) that never records access tokens, refresh tokens, ID tokens, invitation tokens, or signing/key material into evidence in any window, including after expiry, consumption, or rotation.

## Provider-side setup (not observable by the backend)

Confirm in the provider console before calling the API. These steps produce no backend evidence; they determine whether backend-observable checks can pass.

1. **Client registrations.** Register four public clients matching the configured `AUTH_B2C_CLIENT_IDS` and `AUTH_B2B_CLIENT_IDS`: web and Android for each class. Record each provider client ID and confirm it appears in exactly one `AUTH_` list.
2. **Redirect URIs and PKCE.** Configure only the approved staging redirect URIs per client and require PKCE (S256) for authorization-code flows. Reject unregistered redirects at the provider — the backend never sees redirect handling.
3. **Token profile.** Issue short-lived RS256 access tokens with protected-header `typ: at+jwt` as the configured profile, exact `iss` matching `AUTH_ISSUER`, `aud` matching `AUTH_AUDIENCE`, and the required claims `iss`, `sub`, `aud`, `exp`, `iat`, `jti`, `client_id`, plus `email` and `email_verified` where the product needs verified-email features. Keep access-token lifetime at or under one hour: the verifier rejects tokens older than `maxTokenAge: '1 hour'` with a 5-second clock tolerance. `jose` normalizes `typ` before comparison (case-insensitive, with a bare value treated as `application/<value>`), so `AT+JWT` or `application/at+jwt` can also satisfy the configured `at+jwt` check; still emit the canonical `at+jwt` profile.
4. **Shared subject.** The same person must present the same `sub` across all four client registrations so `GET /api/v1/me` resolves one principal.
5. **MFA assurance and refresh guard.** Configure the provider so the `acr` claim equals `AUTH_PRIVILEGED_ACR` only while the current session/context satisfies the approved MFA policy. A refresh may legitimately return a weaker token; the backend accepts it for non-privileged routes and rejects privileged calls with `MFA_REQUIRED`. Guard both directions: do not let refresh upgrade a weak context to `AUTH_PRIVILEGED_ACR`, and do not preserve `AUTH_PRIVILEGED_ACR` after the provider's MFA policy/session assurance expires. Refresh rotation itself is provider-owned; the backend only ever sees access tokens.
6. **Key rotation.** Publish signing keys through the JWKS endpoint at `AUTH_JWKS_URL`. Retain old public keys during the rotation window so in-flight tokens remain verifiable; the backend fetches JWKS remotely (3-second timeout) and resolves keys by `kid`, with the cache/cooldown behavior described in the key-rotation section.

## Backend configuration checks

| Check | Expected result |
|---|---|
| Start the API with all `AUTH_` settings unset | Identity and event routes are not registered; `/api/v1/me` returns 404. |
| Start with a partial set (for example `AUTH_ISSUER` only) | API startup fails with `Configure all AUTH settings.` |
| `AUTH_ISSUER` or `AUTH_JWKS_URL` over plain HTTP, or with credentials/fragment | API startup fails with the HTTPS URL error. |
| Overlapping or empty entries across the B2C/B2B lists | API startup fails with the distinct-client-IDs error. |
| `AUTH_PRIVILEGED_ACR` missing, over 255 chars, or non-printable-ASCII | API startup fails with the `AUTH_PRIVILEGED_ACR` error. |
| `GET /health/ready` on a healthy instance | `200 {"status":"ready"}` when the PostgreSQL/schema probes pass. With identity enabled it probes the identity tables but never contacts the IdP or JWKS endpoint; provider availability does not change readiness. |
| `API_DOCS_ENABLED=false` or unset | `/docs`, `/docs/json`, `/project-progress`, and `/api/v1/project-progress` return `404`; `true` exposes them without application-level authentication, so deployment access controls are required. |

### Automated provider preflight

After `npm run build`, export the same six `AUTH_` variables and run `npm run --silent preflight:identity`. The command requests `/.well-known/openid-configuration` under the issuer path with redirects disabled. Discovery must return the exact configured issuer and an HTTPS `jwks_uri` that matches `AUTH_JWKS_URL` after URL normalization. The command then fetches the configured JWKS and requires a public RSA key usable for RS256 verification with a modulus of at least 2048 bits. Each response has a five-second deadline and a 1 MiB limit.

Success prints the number of usable verification keys. Invalid configuration, endpoint failure, metadata mismatch, or absence of a usable key exits nonzero with a fixed diagnostic. A passing preflight verifies discovery and key prerequisites. Continue with the staging token and workflow checks below.

## Token contract the backend enforces

`createTokenVerifier` accepts a token only when all of the following hold. Token and JWKS lookup failures normally produce `401` with `WWW-Authenticate: Bearer`; a JWKS fetch timeout, non-200 response, invalid JSON response, or network fetch `TypeError` can produce `503` — see below:

- RS256 signature valid against a key published at `AUTH_JWKS_URL`, selected by `kid`.
- Configured protected-header `typ` is `at+jwt`. `jose` normalizes both sides before comparing: the value is lowercased and a bare value is treated as `application/<value>`. Therefore `at+jwt`, `AT+JWT`, `application/at+jwt`, and case variants are accepted; other media types fail.
- `iss` equals `AUTH_ISSUER` exactly; `aud` contains `AUTH_AUDIENCE`.
- Required claims present: `iss`, `sub`, `aud`, `exp`, `iat`, `jti`, `client_id`.
- Token age within one hour (`maxTokenAge`), with 5 seconds of clock tolerance.
- `sub` non-empty and at most 255 characters; `client_id` is a string present in the union of configured B2C and B2B client IDs.
- `email_verified === true` with a syntactically valid email (≤254 chars) yields a lowercased `verifiedEmail`; anything else yields none. Invitation acceptance fails closed without it.
- `acr === AUTH_PRIVILEGED_ACR` (exact, case-sensitive string match) sets `mfaVerified`. Any other value — including uppercase variants, arrays, or booleans — is treated as unverified.

## Acceptance workflow

Run each scenario on staging and record the observed status, `WWW-Authenticate` header, and response body. Do not record tokens.

### 1. Authentication boundary (`/api/v1/me`)

| # | Scenario | Expected |
|---|---|---|
| 1.1 | No `Authorization` header, or a malformed bearer value | `401`, `WWW-Authenticate: Bearer`, body `{ "message": "Valid access token required." }` |
| 1.2 | Valid B2C access token | `200` with a UUID `userId` |
| 1.3 | Same person, second client (web ↔ Android, or B2C ↔ B2B) | `200` with the **same** `userId` — proves shared `sub` resolution |
| 1.4 | Token with wrong `aud`, unknown `client_id`, a `typ` outside the normalized `at+jwt` equivalents, expired token, or missing required claim | `401` — each is a verification failure |
| 1.5 | Token signed by a key not in JWKS, or JWKS endpoint unreachable/timing out/non-200/invalid JSON on a fresh or forced-reload path | `401` for unknown key after cache/cooldown handling; `503` with `"Identity provider unavailable."` for JWKS timeout (`ERR_JWKS_TIMEOUT`), non-200/invalid JSON response (`ERR_JOSE_GENERIC`), or network fetch `TypeError`. A warmed cache may keep serving known keys during an outage, so this check must use the fresh/reload path described in section 5. |
| 1.6 | `GET /api/v1/me` never requires MFA regardless of `acr` | `200` for both weak and MFA-assured tokens |

### 2. Client-class boundary (B2B-only routes)

`/api/v1/organisations*` and event routes require a B2B `client_id`.

| # | Scenario | Expected |
|---|---|---|
| 2.1 | B2C token on `GET /api/v1/organisations` | `403` `{ "message": "Business client required." }` |
| 2.2 | B2B token, authenticated caller with no membership in the target org, `GET /api/v1/organisations/{orgId}/members` | `404` `{ "message": "Organisation unavailable." }` — the org is hidden, not forbidden |
| 2.3 | Either client class on profile/privacy routes (`/api/v1/users/me/*`) | Allowed — both B2C and B2B tokens can use personal routes; no MFA required |

### 3. Privileged MFA step-up (workspace scope)

MFA is enforced per operation, not per token or per client. A weak (`acr` mismatch) token on a privileged operation returns `401` with `WWW-Authenticate: Bearer error="insufficient_user_authentication", acr_values="<configured ACR>"` and body `{ "code": "MFA_REQUIRED", ... }`. Retrying with a token carrying `AUTH_PRIVILEGED_ACR` succeeds.

Refresh guard: the provider may return a weaker token on refresh, and the backend treats each access token independently with no refresh/session state. The forbidden provider behaviors are upgrading a weak refresh context to `AUTH_PRIVILEGED_ACR` or preserving `AUTH_PRIVILEGED_ACR` after the provider's MFA policy/session assurance expires.

MFA-required operations (implemented): `POST /api/v1/organisations`; all team and invitation management (`GET`/`POST` invitations, `DELETE` invitation, `PUT`/`DELETE` member access, `GET` members); `POST /api/v1/invitations/accept` when the invitation is privileged; event create/edit/publish flows via `requireOrganisationPermission` when the member's access is privileged or finance-scoped.

MFA scope clarification: MFA is checked per operation after authorization. Team and invitation management routes (`GET` members, `GET`/`POST` invitations, `DELETE` invitation, `PUT`/`DELETE` member access) require MFA for every caller who holds `team.manage` — a weak token gets `MFA_REQUIRED` even for reads, while a caller without `team.manage` gets `403` before the MFA check. `POST /api/v1/invitations/accept` requires a B2B client token and MFA only when the invitation itself is privileged. Event operations require MFA only when the caller is the org owner or their membership is privileged/finance-scoped. Personal settings, privacy requests, `/api/v1/me`, and `GET /api/v1/organisations` (own membership list) never require MFA.

| # | Scenario | Expected |
|---|---|---|
| 3.1 | Weak B2B token, `POST /api/v1/organisations` | `401` + `insufficient_user_authentication` challenge, configured `acr_values` hint, and `MFA_REQUIRED` body |
| 3.2 | Same request with MFA-assured B2B token | `201` with `{ id, name }` |
| 3.3 | Weak token, `GET /api/v1/organisations/{orgId}/members` as a team manager | `401` MFA challenge |
| 3.4 | Weak B2B token, ordinary member without `team.manage`, `GET /api/v1/organisations/{orgId}/members` | `403` `{ "message": "Team management access is required." }` — authorization fails before MFA is evaluated |
| 3.5 | After provider refresh returns a weaker token, repeat 3.1 | `401` MFA challenge again — a weaker refreshed token cannot perform the privileged operation |
| 3.6 | Refresh from a context that never completed MFA, then repeat 3.1 | Provider-side assurance state must show no upgrade to `AUTH_PRIVILEGED_ACR`; the refreshed privileged call returns `401` MFA challenge |
| 3.7 | After the provider's MFA policy/session assurance expires, refresh the formerly MFA session and repeat 3.1 | Provider-side assurance state must show `AUTH_PRIVILEGED_ACR` was not preserved; the refreshed privileged call returns `401` MFA challenge |
| 3.8 | Token whose `acr` is a different string than `AUTH_PRIVILEGED_ACR` (case variant, array, boolean) | Treated as weak: `401` MFA challenge on privileged routes |

### 4. Invitations and verified email

| # | Scenario | Expected |
|---|---|---|
| 4.1 | Owner (MFA token) `POST /api/v1/organisations/{orgId}/invitations` | `201` with `{ id, token, expiresAt }`; token is 43-char base64url, valid 48 hours; only its hash is stored. Record the token's presence/shape only — never its value |
| 4.2 | Invitee with `email_verified !== true` (or no `email` claim) calls `POST /api/v1/invitations/accept` | `403` `{ "message": "Verified email is required." }` |
| 4.3 | Invitee with verified email matching the invitation, ordinary grants | `200` `{ "id": <orgId> }` and membership created |
| 4.4 | Same invitee replays the consumed token, or accepts an expired, well-formed unknown, or revoked token, or presents a verified email that does not match the invitation email | `404` `{ "message": "Invitation unavailable." }` in each case |
| 4.5 | Already-active member presents a different still-active ordinary invitation addressed to the same verified email | `409` `{ "message": "Already an active member." }`; the consumed-token replay remains `404` |
| 4.6 | Privileged invitation accepted with a weak token | `401` MFA challenge; with MFA token `200` |
| 4.7 | Non-owner attempts to grant privileged roles/permissions in an invitation or member access change | `403` `{ "message": "Only the owner can manage privileged access." }` |

### 5. Key rotation and JWKS cache observation

`createRemoteJWKSet` uses a 3-second fetch timeout with `jose` defaults of a 30-second unknown-`kid` cooldown and a 10-minute JWKS cache lifetime. Record whether the API process is **fresh** (restarted or no successful JWKS fetch yet) or **warmed** (has a cached JWKS). A warmed process may keep accepting a still-valid token after the provider removes its key until the cache expires; that is cache behavior, not proof the provider still publishes the key.

1. Record a baseline: scenario 1.2 succeeds before rotation.
2. Publish a new signing key at the provider and begin issuing tokens with the new `kid`; keep the old key published. A new-`kid` token can return `401` while the last successful JWKS fetch is inside the 30-second unknown-`kid` cooldown; retry after the cooldown and confirm `200` once the backend reloads JWKS.
3. After the provider removes the old key, verify retirement with a still-unexpired fixture token signed by the old `kid` whose `iat` is within the verifier's one-hour `maxTokenAge`. Do not wait for `exp` or use an already-expired token. On a warmed process the cached JWKS may keep returning `200` until the cache lifetime expires; on a fresh process, or after cache expiry/reload, the same token must return `401` because the reloaded JWKS no longer contains the retired key.
4. To confirm a JWKS outage, use a fresh process or a forced-reload path (stale cache or unknown `kid` after cooldown). A warmed cache may keep serving known keys with `200` during the outage; that is not evidence the provider is reachable. On the fresh/reload path, timeout, non-200, invalid JSON, or a network fetch `TypeError` returns `503`; an unknown key after a successful JWKS fetch remains `401`.

## Evidence and failure triage

Record per scenario: timestamp, client used, token assurance level (weak/MFA — not the token itself), JWKS cache/cooldown state for key checks (fresh/warmed and whether a reload was forced), HTTP status, `WWW-Authenticate` value, and response `code`/`message`. For invitation creation, record `id`, `expiresAt`, and token shape only. Classify each failure by boundary:

- **Provider issuance** — token never obtained, wrong claims at source, redirect/PKCE rejection, refresh returning weaker assurance, or refresh incorrectly upgrading/preserving `AUTH_PRIVILEGED_ACR`. Fix in provider config.
- **Backend verification** — `401` on a token the provider believes is correct. Compare issuer/audience/normalized `typ`/claims/`acr` against the contract table above; for `503`, confirm the request used a fresh or forced-reload JWKS path rather than a warmed cache.
- **Authorization** — `403`/`404`/`409`/`MFA_REQUIRED` on a verified token. Check client class (B2C vs B2B), membership state, invitation state, verified-email match, and assurance level.

Never record access tokens, refresh tokens, ID tokens, invitation tokens, or signing/key material into evidence, tickets, or chat in any window, including after expiry, consumption, or rotation.

## Go / no-go checklist

The local integration suite uses ephemeral signing keys and disposable PostgreSQL to verify principal continuity, the B2C workspace boundary, the MFA challenge and successful retry, and a sanitized JWKS outage response. The staging checklist covers the provider and client behavior that the local test cannot exercise. [Rollout rehearsal plan](../implementation-plans/2026-11-23-foundation-rollout-rehearsals.md)

Go requires all of the following observed on staging:

- [ ] All four client registrations complete; configured client IDs disjoint and match provider registrations.
- [ ] `/api/v1/me` returns one stable `userId` per person across clients.
- [ ] Weak tokens on privileged routes return the `MFA_REQUIRED` challenge with the configured `acr_values` hint. MFA-assured tokens succeed when authorized.
- [ ] Verified-email invitation acceptance succeeds only for the matching verified email.
- [ ] Wrong audience/client/non-equivalent `typ`/expired/unknown-key tokens all return `401`; JWKS outage returns `503` on a fresh or forced-reload path.
- [ ] Key rotation observed end-to-end with cache state recorded and old-key tokens failing only after fresh/reloaded JWKS no longer contains the retired key.
- [ ] Refresh may return weaker assurance, but cannot upgrade a weak context or preserve `AUTH_PRIVILEGED_ACR` after provider MFA policy/session expiry; resulting privileged calls return `MFA_REQUIRED`.
- [ ] Evidence contains no token material in any window; every failure classified to a boundary.

Any unchecked item is a no-go for production onboarding of that provider configuration.

## Automated MFA smoke check

After `npm run build`, use a synthetic staging workspace and a pre-provisioned team manager. Supply these settings in the process environment.

- `IDENTITY_SMOKE_API_URL` and `IDENTITY_SMOKE_ORG_ID` identify the staging deployment and fixture workspace.
- `IDENTITY_SMOKE_WEAK_TOKEN` and `IDENTITY_SMOKE_ASSURED_TOKEN` hold short-lived B2B access tokens for the same manager before and after MFA. Inject them using the staging secret mechanism so values stay out of shell history, command arguments and files.
- `AUTH_PRIVILEGED_ACR` matches the deployment's configured issuer assurance value.

```sh
npm run --silent smoke:identity-mfa
```

The command validates every input before network access. It makes no more than two sequential `GET` requests to the fixture organisation's `/api/v1/organisations/<uuid>/members` route beneath the configured path prefix. Plain HTTP is allowed only on a literal loopback address; staging must use HTTPS. It sends no request body and never prints response bodies or token values.

The weak request must receive `401` with the exact escaped `Bearer` challenge for `insufficient_user_authentication` and the configured `acr_values`. The assured request is sent only after that check passes and must receive `200`. Each response body is canceled without being read. Each request has its own five-second deadline and redirects are rejected.

Exit 0 prints `Identity MFA smoke check passed.` Exit 1 prints a fixed weak, assured, transport, or configuration diagnostic. Continue with the staging workflow for cross-client subject continuity and provider or client navigation.

## Automated principal continuity smoke check

After `npm run build`, provision a single synthetic person for both approved client classes and obtain short-lived access tokens from the intended B2C and B2B registrations. Use a person already provisioned in the backend. The first successful `/api/v1/me` request for an unseen issuer and subject can create a principal, so a misconfigured registration may create an additional staging record.

Inject these settings through the staging secret mechanism; never place token values in shell history, command arguments, files, logs, evidence, or source:

- `IDENTITY_SMOKE_API_URL`: staging HTTPS base URL, optionally including a proxy or gateway path prefix.
- `IDENTITY_SMOKE_B2C_TOKEN`: access token issued to the synthetic person by an approved B2C registration.
- `IDENTITY_SMOKE_B2B_TOKEN`: access token issued to the same synthetic person by an approved B2B registration. It must differ from the B2C token.

```sh
npm run --silent smoke:identity-principal
```

The command validates configuration before network access. Plain HTTP is allowed only for a literal loopback address; staging must use HTTPS. It sends exactly two sequential authorized `GET` requests to `/api/v1/me` beneath the configured path prefix. Each request refuses redirects, uses a five-second deadline, and reads at most 1 MiB through the existing bounded JSON preflight reader. The command stops after the first transport, HTTP, decoding, JSON, or response-schema failure.

Both successful responses must contain one UUID `userId`. A match is principal continuity; a mismatch is a principal split. Exit 0 prints `Identity principal smoke check passed.` All failure paths print fixed diagnostics, and the command never prints account IDs, provider payloads, token values, or raw response data.

Record fixture provenance: client class, registration identifier, synthetic-person identifier outside the command output, pre-provisioned versus first-request provisioning state, timestamp, and pass/fail classification. Revoke or dispose of the synthetic person and any tokens after the check according to the staging fixture policy. Do not use this command to create real users or mutate fixtures beyond normal authenticated principal provisioning.

## Rollback and disable

- To disable identity entirely on a deployment, unset all six `AUTH_` variables and restart. Identity and event routes unregister; the API continues serving health and any enabled docs routes.
- To roll back provider-side, revert the provider tenant to its prior client/key configuration. The backend requires no change; tokens that no longer verify against the current provider/JWKS state fail closed with `401`, subject to the documented JWKS cache window.
- This runbook is documentation only — removing it has no runtime effect.
