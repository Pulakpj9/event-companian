# Foundation closeout and remaining deployment gates

- **Status:** Implemented
- **Author:** GitHub Copilot
- **Created:** 2026-11-23
- **Last updated:** 2026-11-23
- **Related request:** Continue Foundation implementation and keep the dashboard and Swagger current
- **Owning bounded context:** Platform, Identity, Commerce, and Operations
- **Related ADRs:** [Backend architecture](../architecture/01-architecture-and-domain.md), [API contract](../architecture/03-api-contract.md)

## 1. Executive recommendation

Complete the repository-side Foundation closeout by verifying the existing implementation, correcting any contract or tracker drift, and leave environment-dependent activation items explicitly pending. This avoids inventing a checkout aggregate, privacy policy, provider credentials, or a production marketing sender that the repository does not own.

## 2. Problem statement and context

The repository has already implemented the Foundation runtime, identity, invitation lifecycle, consent guard, monitoring, privacy intake/triage, and project-progress tooling. The tracker has four remaining *pending* Foundation tasks:

- workspace grant persistence
- automated invitation delivery activation
- privacy policy and fulfillment
- production delivery-consent sender integration

The provider rollout and operational observability tasks remain `in_progress` because live issuer registration, hosted collection, Grafana import, threshold tuning, and paging remain external gates.

The first item is not ready for persistence because no checkout or transaction aggregate exists. The other three require external policy or deployment decisions and must not be represented as locally completed.

## 3. Goals and non-goals

- Verify that the implementation and generated Swagger are internally consistent.
- Verify that the project-progress tracker accurately reports completed local work and pending external gates.
- Run the narrow repository checks and the broader unit/contract suites where feasible.
- Do not add grant storage before a transaction owner exists.
- Do not invent privacy notice, verification, retention, export, or deletion policy.
- Do not enable invitation delivery without a deployed gateway and approved mail provider.
- Do not fabricate a production marketing sender.

## 4. Existing architecture findings

The HTTP and Swagger routes are generated through Fastify in `src/api.ts` and module route files. The project-progress dashboard reads `docs/project-progress/tracker.json` and is served through the existing docs opt-in. The existing invitation worker, gateway adapter, reconciliation, metrics, and confirmation state are implemented and tested. The shared-transaction policy is deliberately an internal pure decision until a checkout aggregate supplies authoritative state. The privacy runbook limits implementation to intake and restricted triage until policy approval.

## 5. Parallel closeout work

| Task | Agent | Scope | Acceptance |
|---|---|---|---|
| C1 | Implementation verifier | Run and review unit, contract, build, lint, and integration checks available in the environment | Report exact pass/fail status and failures without changing unrelated files |
| C2 | Documentation and contract auditor | Audit tracker, dashboard, README, Swagger source, and implementation plans for false completion or missing pending work | Report discrepancies and apply only directly relevant closeout corrections |

No agent owns public API contracts or database migrations. The primary owns integration review and final tracker/Swagger decisions.

## 6. Delegation constraints

- Maximum concurrent subagents: 2.
- Shared paths: no subagent may edit `package.json`, migration registry, route composition, or tracker without primary integration.
- C1 may run tests and inspect failures, but should not edit implementation.
- C2 may edit only directly relevant documentation or tracker copy after findings.

## 7. Verification

Run the repository build/type/lint and unit/contract suites. Run integration tests only if a disposable `TEST_DATABASE_URL` is available. Verify generated `/docs/json` and the project-progress feed remain consistent when the API is built and started with docs enabled.

## 8. Rollout and rollback

No runtime or schema rollout is included. Documentation corrections and tracker status changes are backward-compatible and can be reverted independently.

## 9. Risks and open decisions

| Risk | Mitigation |
|---|---|
| Workspace grant persistence implemented before checkout ownership is clear | Keep pending until checkout owns the transaction aggregate and issuance/lifecycle semantics |
| Privacy fulfillment implemented with invented legal policy | Keep pending until notice, verification, retention, export, and deletion policies are approved |
| Live invitation delivery enabled with a guessed provider contract | Keep pending until a gateway, mail provider, and worker activation are deployed |
| Production sender bypasses consent changes | Keep pending until a real sender integrates the existing `submitMarketingWithConsent` boundary |

## 10. Follow-up acceptance scope

Reverify the current checkout, including the PostgreSQL integration suite on a fresh local cluster. The original closeout skipped that suite because no test database URL was exported. Run the existing Prometheus and Grafana checks and verify the dashboard and generated Swagger through the Fastify contract tests. The two parallel review tracks are database acceptance and dashboard/Swagger consistency. The primary owns the final edits and verification.

Clarify the roadmap and dashboard where local implementation and live rollout are easy to confuse. Document the current tracker feed and dashboard behavior in the existing route schemas, which Fastify uses to generate Swagger. Keep the existing tracker IDs and status semantics. A static OpenAPI copy would duplicate the route metadata and could drift. Keep the current API, database and deployment configuration. Roll back these documentation and metadata changes independently of the Foundation implementation.

## 11. Original implementation outcome

The closeout audit confirmed that the tracker, dashboard, README, API composition, and registered Swagger metadata describe the same Foundation state. The four pending tasks remain pending; provider rollout and operational observability remain in progress.

- `npm run lint`: passed with 0 errors and 0 warnings.
- `npm run typecheck`: passed.
- `npm run build`: passed.
- `npm test`: passed 197 tests across 16 files.
- `npm run test:contract`: passed 21 tests across 7 files.
- Swagger and project-progress contract suites passed.
- `npm run test:integration`: not run because `TEST_DATABASE_URL` is not exported in the environment.

The original closeout recorded verification and prerequisites in this plan. The remaining external and product gates are documented in the tracker:

- workspace grant persistence awaits a checkout/transaction aggregate;
- automated invitation delivery awaits a deployed gateway, mail provider, and worker activation;
- privacy fulfillment awaits approved policy for notice, verification, retention, export, and deletion;
- delivery-consent production integration awaits a real marketing sender.

## 12. Follow-up acceptance outcome

The roadmap and tracker now state the remaining deployment and ownership prerequisites alongside the implemented local work. Swagger describes how the project dashboard refreshes and how the feed serves the current tracker. A one-off compiled Fastify smoke test on loopback checked the HTML, live feed, generated Swagger, all six current open task statuses and the default opt-out.

- `npm run lint`, `npm run typecheck`, and `npm run build` passed.
- `npm test` passed 197 tests. `npm run test:contract` passed 21 tests, including the seven focused dashboard, Swagger, and Identity/Events contract tests rerun after the metadata update.
- `npm run test:integration` passed 29 tests on fresh disposable PostgreSQL 19. The suite applied all 17 migrations, upgraded a revision-011 fixture through 017, proved reruns are a no-op, and verified application-level tenant isolation. A separate compiled 016-to-017 rehearsal preserved an unresolved invitation submission, its ciphertext and the queue status grant, and verified that a repeat migration was a no-op. CI targets PostgreSQL 18.
- `npm audit --audit-level=high` reported zero vulnerabilities. Promtool 3.16.0 passed scrape configuration, six-rule syntax and behavior checks, and the Grafana query tests generated by `node tools/prometheus/dashboard-tests.mjs`.

The four pending tasks and both in-progress rollouts still need their original product or deployment inputs. Live identity, monitoring, invitation delivery, marketing and privacy fulfillment were outside local acceptance.

OpenCode DeepSeek V4.1 Flash Free verified PostgreSQL integration and OpenCode Big Pickle audited the roadmap, dashboard and Swagger in parallel. The primary integrated the documentation findings and ran the compiled smoke checks. The active T3 Code run used Codex GPT-6.2 Sol.

The November 24 follow-up added operator checks for the staging B2B MFA challenge and the optional invitation-worker scrape roster. [Staging acceptance plan and results](2026-11-24-foundation-staging-acceptance-checks.md)

A second November 24 follow-up added cross-client principal continuity and invitation gateway lookup checks. [Principal and gateway acceptance plan and results](2026-11-24-foundation-identity-and-gateway-acceptance.md)

The release regression follow-up moved the revision 016-to-017 upgrade proof into CI's PostgreSQL test suite and added configuration-specific Swagger and tracker contract coverage. [Release regression plan and results](2026-11-24-foundation-release-regressions.md)

The release container follow-up added pinned non-root packaging and an image smoke step to backend CI. The clean local package layout passed. The Linux container smoke and staging rollout remain open. [Release container plan and results](2026-11-24-foundation-release-container.md)

The invitation release verification follow-up extends the image smoke to the opt-in worker and tests Grafana's idle and scrape states. [Invitation release verification plan and results](2026-11-25-foundation-invitation-release-verification.md)
