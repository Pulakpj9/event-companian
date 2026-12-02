# Foundation implementation verification

## 1. Executive recommendation

Verify the current Foundation checkout and correct reproducible repository defects within the existing scope. Use the [final gate handoff](2026-11-25-foundation-final-gate-handoff.md) for the seven outstanding acceptance criteria.

## 2. Problem, outcomes and workload

The tracker records 51 completed Foundation tasks. Platform operators need reliable release and staging checks. Identity operators need reliable invitation and privacy intake operations. Product and Commerce owners still need the approved inputs listed in the [gate map](../runbooks/foundation-closeout-gates.md). Success means passing local checks, identifying any remaining repository defects and citing concrete evidence for each status. This work reduces release and diagnostic risk. There is no measured financial outcome or change to supported workload.

## 3. Existing architecture and ownership

The [backend ADR](../adr/0001-nodejs-typescript-backend.md) and roadmap define a modular Fastify application with PostgreSQL and separate workers. Platform owns startup, migrations, readiness, release packaging and monitoring. Identity owns the invitation lifecycle and consent policies. Commerce owns the eventual checkout transaction and participant grant lifecycle. Use existing interfaces and regression tests at these boundaries.

## 4. Technical design and boundaries

Inspect the existing paths before choosing fixes, and add focused regression coverage when a reproducible defect requires it. Preserve existing public interfaces, event semantics and database migrations. Any finding requiring a new cross-context contract or product policy needs a separate decision. Exercise failure paths using local fixtures and disposable PostgreSQL. Share sanitized results without credentials, personal data or live provider payloads. No capacity, SLO, dashboard UI or deployment changes are planned.

## 5. Alternatives and critical review

Running only the unit tests would miss upgrade, authorization, deployment and contract drift. Building the pending features would prematurely assign transaction and data ownership or select external providers and policies. Review and verify the implemented paths first, and reserve gate closure for its specified evidence.

## 6. T3 Code delegation and sequence

| Agent | Scope | Acceptance |
| --- | --- | --- |
| OpenCode DeepSeek V4.1 Flash Free | Read-only review of container smoke, CI and observability | Completed. Found inconsistent port diagnostics in container CI and verified the build and monitoring artifacts locally |
| Devin SWE-2 Flash Medium | Read-only review of invitation worker and staging identity checks | Completed. Found excess reconciliation reads and verified the Identity and gateway checks locally |

The primary reviews findings, makes focused corrections, verifies with existing npm and operational checks, and reconciles the seven statuses against the gate map. Use the shared workspace because the Foundation changes under review include staged, unstaged and untracked files. The active primary is GPT-6.2 Sol. Astra is registered and the active run uses Sol.

## 7. Tests, rollout and rollback

Run focused regressions where applicable and then lint, typecheck, build, unit, contract and integration tests with an isolated database. Verify Prometheus artifacts if local tooling is available. Record skipped hosted acceptance checks and their prerequisites. Review the final diff against the worktree baseline. Keep the tracker open for any missing evidence. Any local corrections can be reverted independently of the existing Foundation changes.

The CI audit rejects the locked development dependency `cross-spawn@7.0.6`. Refresh only that transitive dependency within ESLint's existing version range and verify a clean install and audit. The default contract suite passes when run independently. Keep the existing test assertions and timeout budget.

The invitation worker consumes one reconciliation candidate per poll. Request one row on that path and preserve the existing 50-row default and cursor ordering for paged reads. This reduces excess reads while preserving the one-lookup cadence and retry semantics. Verify the single-row selection alongside the existing PostgreSQL pagination case.

The Linux smoke script uses three fixed loopback ports. Check all three for bind failures before building the image so port collisions produce a direct error. The Docker startup and smoke assertions remain the final checks because another process can claim a port after the pre-check.

## 8. Risks and open decisions

Hosted CI, registry, staging Identity, monitoring and invitation delivery require operator access and fixtures. Checkout grants require the EventOS transaction lifecycle. Privacy fulfillment needs owner decisions. Marketing consent needs an approved sender. Local checks cannot establish any of those outcomes.

## 9. Implementation outcome

- Updated the lockfile from `cross-spawn` 7.0.6 to 7.1.2 within ESLint's declared version range. The npm audit initially reported a critical advisory. After the targeted `npm update cross-spawn --package-lock-only --ignore-scripts --no-audit --no-fund` and `npm ci --no-audit --no-fund`, `npm audit --audit-level=high` reported zero vulnerabilities.
- Corrected the marketing sender runbook to direct every provider attempt through `submitMarketingWithConsent`, including retries. This matches the existing consent implementation and the closeout criteria. No sender, API, or database changes were required for this correction.
- `npm run lint`, `npm run typecheck`, `npm run build`, `npm test` (244 tests), and `npm run test:contract` (25 tests) passed sequentially after a clean install. Six contract tests hit the default five-second timeout on the initial run alongside other suites. The standard contract command passed independently both before and after the dependency refresh.
- `npm run test:integration -- --maxWorkers=1` passed 29 tests on disposable PostgreSQL 19. CI targets PostgreSQL 18. The disposable server was stopped.
- Checksum-verified Promtool 3.16.0 passed `check rules`, `check config`, the checked-in alert behavior suite and the nine Grafana query assertions generated by `node tools/prometheus/dashboard-tests.mjs`. Docker Hub returned the pinned Node base digest and a manifest for the Prometheus CI tag.
- The tracker still records 51 of 58 Foundation tasks complete. Docker smoke, Trivy image scanning, a published release, staging and the remaining owner decisions are open. The [gate map](../runbooks/foundation-closeout-gates.md) identifies the required evidence.
- Devin SWE-2 Flash Medium completed the read-only Identity and invitation review with no blocking findings. The invitation worker now fetches just its next reconciliation candidate. The existing cursor and default page size are preserved, and the PostgreSQL pagination case now verifies the worker's single-row query. The targeted case passed after explicitly applying migrations to the disposable database. The full suite then passed all 29 tests on a separate, fresh database. Retain the current fixed startup diagnostics and smoke error categories as documented in the original plans.
- OpenCode DeepSeek V4.1 Flash Free completed the release and monitoring review with no blocking findings. The smoke script now checks all three ports before building. `bash -n tools/ci/container-smoke.sh` passed, and a loopback test occupied each port in turn to verify that the script reports the port and exits before invoking Docker. With all ports free, it reached the stubbed Docker build. The review also confirmed the packaged entry points, asset paths, pinned third-party release references and Prometheus artifacts. Current image pins and source-map settings are acceptable for this scope.
- The default CI integration command, `npm run test:integration`, passed all 29 tests against another fresh database on local PostgreSQL 19. Keep the CI worker settings while hosted PostgreSQL 18 verification remains open. No provider or model substitutions were made for the delegated work.

## 10. Local acceptance follow-up

- Ran the compiled migrations, API, diagnostic worker and invitation worker against a fresh disposable PostgreSQL 19 database. The API readiness endpoint returned success, and the compiled `smoke.js` diagnostic was processed by the worker. The invitation worker ran idle with synthetic loopback configuration, so no provider or mailbox was contacted.
- Started the checksum-verified Prometheus 3.16.0 collector on loopback with all three process targets and the checked-in rule file. The compiled monitoring preflight confirmed one healthy target per job and all six required rules healthy. The temporary processes and database server were stopped.
- This rehearsal verifies the runtime scrape and rule evaluation paths locally. Hosted scrape, Grafana import, approved thresholds, and paging still need deployment access. No staging connection settings were present in the local environment or dotenv file. The tracker retains the existing statuses.
