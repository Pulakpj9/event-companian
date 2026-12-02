# Feature Implementation Plan for Swagger UI and OpenAPI JSON

- **Status:** Implemented
- **Author:** Codex
- **Created and updated:** 2026-11-21
- **Request:** Expose Swagger UI and the generated OpenAPI JSON over HTTP.
- **Owner:** Platform HTTP. No ADR is required for this additive adapter change.

## 1. Executive recommendation

Register the official Fastify Swagger UI plugin with `/docs` as its prefix. Enable it explicitly through `API_DOCS_ENABLED=true`. Serve the same generated specification to browser users and programmatic clients through `/docs/json`.

## 2. Problem statement and context

The current Fastify app generates a document via `app.swagger()` and checks it in contract tests. A developer outside the process cannot open or download it. The acceptance criteria are a working UI and local assets, parseable JSON with the registered API routes, and `404` for the docs paths when disabled. A developer can browse endpoints or import the JSON locally. A single registration source prevents drift and reduces manual documentation upkeep. There is no revenue hypothesis or separate traffic target for this tooling.

## 3. Existing architecture and codebase findings

`src/platform/http.ts` registers `@fastify/swagger` v9 before health and feature routes. `src/api.ts` constructs the app and reads bind settings from `src/platform/config.ts`. `tests/contract/health.test.ts` covers in-process generation. CI pins Node.js 24 and npm and runs unit, HTTP contract and PostgreSQL checks.

## 4. Domain-Driven Design analysis

This is a Platform HTTP adapter. Domain modules keep owning their route schemas, and the renderer reads the resulting public API contracts. The change adds no domain state, data ownership, or cross-context dependency.

## 5. Proposed solution and technical design

Use the pinned MIT-licensed `@fastify/swagger-ui` plugin compatible with the current Fastify and Swagger versions. The existing generator cannot serve a browser UI by itself. The dependency bundles assets and their HTTP serving stack in the API package. Parse the feature flag as an explicit boolean with default `false`. Register the docs plugin only when enabled. Serve same-origin UI assets and JSON with static content security policy, no remote validator and no persisted authorization in the UI. Document the default URL, local environment flag, and offline download. Generated routes continue to reflect which modules are enabled in the running instance. Protected operations keep their existing authentication.

The routes have no database reads, writes, or background events. Invalid flag values fail startup. Failed spec or asset responses use the existing HTTP instrumentation. Enable documentation on local or access-controlled environments because the route inventory is visible wherever the documentation can be reached.

## 6. Alternatives and critical trade-off analysis

A checked-in JSON file could be hosted offline, but it would require a regeneration process and a choice of which runtime route set to export. A manual Swagger UI wrapper adds frontend asset, update, and CSP ownership. A CDN wrapper makes the docs depend on a third-party network request. A JSON-only handler leaves the requested browser UI incomplete. The installed plugin adds dependencies, but keeps one route registration source and provides the UI, assets, JSON and OpenAPI-compatible responses together.

## 7. Delegation

Implement directly in the current checkout. The small change spans one delivery boundary.

## 8. Implementation sequence

Pin the compatible plugin, connect opt-in configuration to application composition, test both HTTP surfaces and the assets, then update the local setup and API contract.

## 9. Testing strategy

Test invalid and default config, UI response and asset serving, JSON route contents and media type, and disabled behavior. Run lint, type checking, build, unit and contract tests. Run integration checks against a disposable database to verify app composition still works with feature modules.

## 10. Rollout, migration, and rollback

Install via `npm ci`, build and set `API_DOCS_ENABLED=true` on the intended instance. No database migration is needed. Disable the settings flag and restart to remove the documentation routes.

## 11. Risks, assumptions, decisions, and open questions

An enabled instance exposes registered API paths and schemas to anyone who can reach its docs routes. Assume local and controlled deployments are the first users. Route prefixes beyond the app bind address need gateway-specific configuration. The plugin also provides a YAML representation at `/docs/yaml` under the same opt-in. Offline users can save the JSON without maintaining a separate checked-in copy.

## 12. Definition of done

The opt-in routes serve the UI and actual app schemas, the default leaves both routes unavailable, and validation and operator instructions are recorded.

## 13. Implementation outcome

Implemented the planned UI and JSON routes with the MIT-licensed, pinned `@fastify/swagger-ui` 6.1.5 plugin. The existing local environment settings were preserved.

- Focused Swagger, health and configuration checks passed 12 tests.
- `npm run lint`, `npm run typecheck`, `npm run build` and `git diff --check` passed.
- `npm test` passed 48 tests. `npm run test:contract` passed 10. `npm run test:integration` passed 15 on a disposable PostgreSQL database.
- `npm audit --audit-level=high` reported zero vulnerabilities.
- A loopback HTTP smoke test against the compiled API confirmed both routes with the flag enabled and disabled. Contract tests fetched the bundled UI JavaScript. Manual browser rendering was outside this change's verification.
