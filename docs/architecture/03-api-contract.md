# API Contract and Application Interfaces

## 1. API model

Expose REST/JSON through Fastify route plugins on Node.js. Define TypeBox schemas for request validation and response serialization, infer TypeScript types from those schemas, and generate OpenAPI from the registered routes with `@fastify/swagger`. Verify response conformance in contract tests.

With `API_DOCS_ENABLED=true`, Fastify serves Swagger UI at `/docs/` and OpenAPI JSON at `/docs/json`. The generated document reflects the routes registered by that instance.

- Base path: `/api/v1`
- Business resources use plural nouns
- Stable UUID IDs
- UTC timestamps in RFC 3339
- Cursor pagination for large collections
- Idempotency required for all state-changing booking, payment and refund requests
- `If-Match` or version field for optimistic concurrency
- Adapt Fastify validation errors to the shared error contract. Map domain outcomes to HTTP responses in the route layer.

GraphQL is not required for MVP. Mobile and web can share the REST contract unless a measured fan-out problem proves another delivery interface.

## 2. Authentication

- OIDC/OAuth-compatible identity provider
- Short-lived access tokens
- Secure refresh-token rotation
- Provider-attested MFA for privileged workspace operations. A valid access token with insufficient assurance returns `401`, a `WWW-Authenticate: Bearer error="insufficient_user_authentication"` challenge — with `, acr_values="<acr>"` appended when `AUTH_PRIVILEGED_ACR` is configured — and JSON code `MFA_REQUIRED`. The B2B client requests the issuer context configured by `AUTH_PRIVILEGED_ACR` and retries with the resulting access token.
- Device/session management
- Invitation and organization switching
- Re-authentication for refund, role change and sensitive export

Every request includes:

- User identity
- Organisation context
- Correlation ID
- Optional traceparent
- Optional idempotency key for mutations

The server derives scope from the resource owner and checks membership or the participant grant for the action. Personal tickets and bookings need no organisation selection. See the [participant access matrix](./09-eventos-launch-contracts.md#identity-and-participant-access).

## 3. Authorization

Use a policy service with:

- Action
- Resource type
- Tenant
- Organisation
- Resource owner
- Membership roles
- Resource-level grant
- Delegated context

Example:

```text
can(User, "booth.application.approve", BoothApplication)
can(User, "lead.export", Lead)
can(User, "refund.approve", Payment)
```

Reject or filter private fields before serialization. API 403 vs 404 policy:

- 403 for an authenticated user who is denied by known policy
- 404 for a resource hidden by tenancy or privacy
- 401 for missing/invalid authentication

## 4. Error contract

```json
{
  "type": "https://errors.companion.example/inventory-unavailable",
  "title": "Inventory unavailable",
  "status": 409,
  "code": "INVENTORY_UNAVAILABLE",
  "detail": "The booth is no longer available.",
  "correlationId": "01...",
  "traceId": "00...",
  "errors": [
    {
      "field": "boothId",
      "code": "NOT_AVAILABLE",
      "message": "Choose another booth."
    }
  ]
}
```

No stack traces, SQL, provider tokens or personal data in client errors.

### Implemented Identity and Events contract

The generated OpenAPI document (Swagger UI at `/docs/` when `API_DOCS_ENABLED=true`) describes the actual route behavior:

- Success bodies match the registered TypeBox response schemas; `204` responses (`DELETE` invitation, member access change/removal) carry no body.
- Error bodies are `{ "message": string }` for `400`, `403`, `404`, `409`, `413`, `415`, `500` and `503`. `401` bodies are `{ "message": string }`, or `{ "code": "MFA_REQUIRED", "message": string }` on operations where an MFA challenge can occur (organisation creation, team and invitation management, invitation acceptance, and all event operations).
- `POST`, `PUT`, `PATCH` and `DELETE` requests carrying a body are parsed even when the operation declares no body schema (for example event publish/unpublish, privacy-request cancellation and the `DELETE` team routes); oversized bodies return `413` and unsupported media types return `415`. `GET`, `HEAD` and `TRACE` never parse a body.
- Every `401` includes a `WWW-Authenticate` header: `Bearer` for a missing or invalid token, or `Bearer error="insufficient_user_authentication"` for an MFA challenge, followed by `, acr_values="<acr>"` when the server is configured with an issuer MFA assurance value (`AUTH_PRIVILEGED_ACR`). Clients must retry the request with a token carrying the issuer's privileged authentication context.
- `503` means the identity provider could not verify the token; `500` returns a generic message without internal detail.

### Discovery and Razorpay intake

`GET /api/v1/search` is public. It takes a nonblank `q` of 1–120 characters and an optional `kind` of `event` or `listing`. The response contains up to 25 public results with an ID, kind, title and nullable summary. It sets `Cache-Control: no-store`. Invalid query parameters return `400` with a validation message in `{"message": string}`. A search dependency failure returns `503 {"message":"Search unavailable."}`.

`POST /api/v1/payment-webhooks/razorpay` is registered when the Razorpay inbox is configured. Send an uncompressed JSON event of at most 128 KiB with the `X-Razorpay-Signature` HMAC-SHA256 of the exact request bytes. For `payment.authorized`, `payment.captured` and `payment.failed`, include `X-Razorpay-Event-Id`. A newly stored observation, an exact retry, and a signed event with a valid envelope and an unsupported event type each return a bodyless `204`. The inbox acknowledges receipt only. Malformed events return `400`, authentication failures return `401`, a reused delivery ID with different bytes returns `409`, and a storage failure returns `503`. Oversized bodies return Fastify's `413`. Unsupported content type or encoding can return `415`. Generated OpenAPI documents the request fields and route and parser error bodies.

### Health probes

`GET /health/live` returns `200 {"status":"ok"}` while the process is serving; it never checks dependencies. `GET /health/ready` returns `200 {"status":"ready"}` only after bounded `SELECT ... LIMIT 0` probes confirm that PostgreSQL has every relation and migration-added column required by the baseline platform and the enabled API modules (identity — including the migration-013 invitation delivery queue, which acceptance always clears regardless of `INVITATION_DELIVERY_ENCRYPTION_KEY` — events/discovery inbox, provider inbox). Any probe failure — a missing relation or column, or an unreachable database — returns `503 {"status":"unavailable"}` with no internal detail in the body or headers. Disabled modules impose no readiness requirement. Readiness is schema metadata only: it does not contact the identity provider or payment provider, performs no writes, and cannot detect permission problems that query planning does not surface, provider reachability, or drift outside the probed columns. Both routes are unauthenticated.

## 5. Endpoint families

### Identity and organisations

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/auth/register` | Register/verify account |
| POST | `/auth/sessions` | Create login session |
| POST | `/organisations` | Create organisation |
| POST | `/organisations/{id}/invitations` | Invite member and return the invitation ID and one-time token. When delivery encryption is configured, also records an encrypted delivery intent; response unchanged |
| GET | `/organisations/{id}/invitations?after={uuid}` | List up to 50 pending invitations with a next cursor. Token and token hash are omitted |
| DELETE | `/organisations/{id}/invitations/{invitationId}` | Revoke a pending invitation. Return 409 if it was already accepted |
| POST | `/invitations/accept` | Redeem a one-time token with a matching verified email |
| PUT | `/organisations/{id}/members/{membershipId}/roles` | Change roles |
| DELETE | `/organisations/{id}/members/{membershipId}` | Deactivate member |
| GET | `/users/me/profile` | Read personal display name, locale and time zone |
| PATCH | `/users/me/profile` | Update or clear personal fields |
| GET | `/users/me/privacy` | Read the marketing notice version and per-channel consent |
| PUT | `/users/me/privacy/marketing/{channel}` | Grant or withdraw consent for email, sms, whatsapp or push |
| GET | `/users/me/privacy/requests` | List your open export and deletion requests |
| POST | `/users/me/privacy/requests` | Submit an `export` or `deletion` request, or return the existing open request of that kind |
| GET | `/users/me/privacy/requests/{id}` | Read your request status, including cancelled requests |
| POST | `/users/me/privacy/requests/{id}/cancel` | Cancel your open request, including after review. Repeated cancellation returns the same result |

Foundation identity routes use provider-issued bearer access tokens. GET /me resolves one principal across both app types. B2B clients can GET and POST /organisations, GET /organisations/{id}/members, GET and POST /organisations/{id}/invitations, DELETE /organisations/{id}/invitations/{invitationId}, POST /invitations/accept, PUT /organisations/{id}/members/{userId}/access, and DELETE /organisations/{id}/members/{userId}. Member roles and custom permission assignments are evaluated against current membership. Team managers can revoke ordinary invitations. Only owners can revoke privileged invitations. When `INVITATION_DELIVERY_ENCRYPTION_KEY` is configured together with Identity, issuing an invitation also stores an AES-256-GCM sealed delivery intent keyed to the invitation ID in the same transaction; acceptance or revocation removes it, and acceptance removes queued intents even when the key is unset, so migration 013 must be applied before the API serves identity traffic. The separately deployed invitation worker can submit the queued intent asynchronously. A `201` confirms invitation creation. Gateway acceptance and mailbox delivery are separate outcomes. The response contains no delivery status. Revocation returns 204 for unknown, expired or withdrawn invitations within a workspace the caller can manage. Both client types can use the profile and privacy routes. Personal settings do not affect organisation roles. Provider-owned sign-in is separate. Privacy requests report `pending_review`, `reviewed` or `cancelled`. `reviewed` records operator acknowledgement and leaves the request open. Clients should handle the expanded status enum before operator review is enabled.

### Events and ticketing

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/organisations/{orgId}/events` | Create draft |
| GET | `/events/{id}` | Read an event in the authorised business workspace |
| PATCH | `/events/{id}` | Edit draft fields with the expected revision |
| POST | `/events/{id}/publish` | Publish |
| POST | `/events/{id}/duplicate` | Create a draft without bookings or credentials |
| POST | `/events/{id}/unpublish` | Withdraw discovery and preserve obligations |
| POST | `/events/{id}/pause` | Pause |
| POST | `/events/{id}/cancel` | Controlled cancellation |
| POST | `/events/{id}/ticket-types` | Create ticket type |
| POST | `/events/{id}/ticket-holds` | Create inventory hold |
| POST | `/events/{id}/registrations` | Submit free, RSVP, approval or invitation registration |
| POST | `/events/{id}/invitations` | Issue a scoped participation invitation |
| POST | `/registrations/{id}/decision` | Approve or reject an application |
| GET | `/events/{id}/registrants` | Search and filter a scoped list |
| POST | `/events/{id}/registrant-exports` | Request a scoped, audited export |
| POST | `/checkouts` | Create checkout |
| POST | `/ticket-orders/{id}/confirm` | Confirm only after provider state |
| GET | `/users/me/tickets` | Attendee tickets |
| POST | `/check-ins` | Record check-in |

Approval is pending until capacity and invitation or payment prerequisites are met. Free and RSVP confirmations use atomic capacity controls. Invitation redemption binds the intended identity and checks expiry and permitted uses. Booking-impacting edits persist a versioned audit record and notify affected participants through the outbox. Return explicit errors for illegal transitions.

### Exhibition

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/events/{id}/exhibition` | Create exhibition |
| POST | `/exhibitions/{id}/halls` | Create hall |
| POST | `/exhibitions/{id}/booths:bulk` | Create/update inventory |
| GET | `/exhibitions/{id}/floor-plan` | Public floor plan projection |
| POST | `/booths/{id}/hold` | Hold direct booth |
| POST | `/booths/{id}/applications` | Submit application |
| POST | `/booth-applications/{id}:approve` | Approve |
| POST | `/booth-applications/{id}:reject` | Reject/request details |
| POST | `/auctions/{id}/bids` | Submit bid |
| POST | `/auctions/{id}:close` | Operate only through scheduler/system |

Never accept a bid or close an auction through a client-calculated winner.

### Marketplace and CRM

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/organisations/{orgId}/listings` | Create listing |
| PATCH | `/listings/{id}` | Update allowed fields |
| POST | `/listings/{id}/enquiries` | Create enquiry/RFQ |
| POST | `/enquiries/{id}/quotes` | Submit quotation |
| POST | `/quotes/{id}:accept` | Buyer accepts |
| POST | `/organisations/{orgId}/leads` | Create lead |
| PATCH | `/leads/{id}` | Update lead |
| POST | `/leads/{id}/activities` | Record activity |
| POST | `/leads:export` | Create authorized export |
| POST | `/conversations/{id}/messages` | Send channel message |

### Finance

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/checkouts` | Create server-calculated checkout |
| POST | `/checkouts/{id}/provider-session` | Initialize provider |
| POST | `/payment-webhooks/razorpay` | Receive signed, supported Razorpay payment observations into the opt-in inbox |
| POST | `/payments/{id}/refunds` | Request refund |
| POST | `/refunds/{id}:approve` | Approve refund |
| POST | `/payout-batches:run` | Authorized or scheduled batch |
| GET | `/finance/settlements` | Reconciliation report |

For payment webhooks, configure route-scoped access to the original, size-limited request bytes. Verify the provider signature against those bytes before parsing and processing the event. Exercise the actual Fastify route with a provider fixture so JSON reserialization or body-parser changes cannot invalidate verification.

## 6. Pagination

Use:

```text
GET /events?cursor=...&limit=50

{
  "items": [],
  "nextCursor": "...",
  "count": 50
}
```

No unbounded exports: exports are asynchronous jobs with a token and notification.

## 7. Versioning

- Major REST contract version in path only for incompatible changes.
- Add fields without a new version.
- Deprecate fields only after consumers receive a date and migration path.
- Integration events carry `schemaVersion`.
- Payment, booking and AI action contracts require explicit compatibility tests.

## 8. Validation

Validate:

- Required fields and length
- Organisation/resource ownership
- Currency and minor unit
- Date/time and timezone
- State transition eligibility
- Sales window and inventory
- Business-rule price calculation
- File type/size and malware scan status

Server code, not API DTO validation, owns financial and state invariants.
