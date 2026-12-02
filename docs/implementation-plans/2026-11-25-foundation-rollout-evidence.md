# Foundation rollout evidence

- **Status** — Repository work implemented and verified. Hosted acceptance open.
- **Created** — 2026-11-25
- **Owners** — Platform and deployment operators
- **Related plans** — [Foundation closeout](2026-11-23-foundation-closeout.md), [Release container](2026-11-24-foundation-release-container.md), [Staging checks](2026-11-24-foundation-staging-acceptance-checks.md)

## Recommendation and context

Document repeatable acceptance and evidence collection for the existing release and monitoring workflows. Backend CI builds a local image, exercises its database, API and worker, and uploads the Trivy report. The monitoring preflight checks collector targets and loaded rules. Neither supplies a release sign-off or confirms hosted dashboards and paging. This checkout contains unpublished changes and has no Docker executable or known staging configuration.

The release operator needs evidence tied to the exact candidate commit and deployed digest. The monitoring operator needs to distinguish a healthy collector from a working alert delivery path. Measure success by whether an operator can record a pass, failure or blocked result for each gate with the existing checks and without copying secrets. The credible value is fewer missing or ambiguous rollout checks. There is no established revenue opportunity or measured time saving.

## Scope, boundaries and alternatives

Platform owns the container and documentation surfaces. Operations owns hosted alert evaluation and delivery. Preserve API, schema, events, deployment configuration, and tracker status values. Extend the existing preflight instructions and use a dedicated release runbook for the evidence that spans CI and deployment. Avoid a new release pipeline until the registry, signing identity and deployment platform are known. Avoid duplicating provider-specific runbooks into another checklist. Workspace grants, privacy policy, activation of live invitation delivery and production sender integration retain their existing owners and prerequisites.

## Work and acceptance

| Track | Owner | Files | Acceptance |
| --- | --- | --- | --- |
| Container release evidence | Copilot | New `docs/runbooks/foundation-release-container.md` | Document CI evidence, distinction between the tested local image and a published digest, report expiry, staging verification and rollback limits |
| Hosted monitoring evidence | OpenCode | `docs/runbooks/foundation-monitoring.md` | Document scrape, alert, Grafana and paging evidence, optional invitation worker, and failure triage using existing commands |
| Integration | Primary | README, tracker, project-progress route schema, existing contract test, this plan | Dashboard and generated OpenAPI explain that local verification and live rollout can have different statuses. Existing rollout rows stay open. No dashboard layout or interaction changes |

## Security, failure modes and rollback

Record sanitized evidence only. Keep deployment secrets and detailed artifacts in the authorized operator systems. Missing, expired or mismatched evidence leaves the associated gate open. Scanner findings are advisory under the current CI policy. Staging must separately verify notification delivery and any published digest, signature and deployment. Documentation and schema descriptions can be reverted independently. If a deployed release fails, confirm compatibility with applied migrations before reverting to an earlier digest. No new network calls, storage, metrics, migration or capacity claims are involved.

## Validation and completion

Review both diffs, run focused dashboard and Swagger tests, then run unit and contract suites, lint, typecheck and build. Inspect the compiled documentation and tracker. Keep hosted checks open until evidence exists. Record actual checks, provider selections and blockers here after integration.

## Implementation outcome

GitHub Copilot Auto added the release runbook. OpenCode DeepSeek V4.1 Flash Free added hosted monitoring acceptance and failure triage in parallel. Codex GPT-6.2 Sol planned the work in the active T3 Code session and integrated both deliverables. Primary review aligned the release runbook with optional docs registration and the migration role. The README links the new runbook, the tracker reports the evidence procedures without closing either rollout, and the generated Swagger status schema distinguishes local completion from live acceptance. The status enum and response shape are compatible.

- `npm run lint`, `npm run typecheck` and `npm run build` passed.
- `npm exec -- vitest run tests/contract/swagger.test.ts tests/contract/project-progress.test.ts` hit the default five-second timeout in one Swagger test. The same two files passed all four tests with `--maxWorkers=1 --testTimeout=15000`.
- `npm run test:contract -- --maxWorkers=1 --testTimeout=15000` passed 23 tests. `npm test -- --maxWorkers=2` passed 244 tests.
- `npm run test:integration -- --maxWorkers=1` passed 29 tests on a fresh disposable PostgreSQL 19 cluster. Hosted CI targets PostgreSQL 18.
- `npm audit --audit-level=high` found zero vulnerabilities. Compiled Fastify injection verified both Swagger routes, the dashboard HTML, exact tracker content, open rollout statuses and the Swagger status schema. Relative Markdown file links and staged and unstaged whitespace checks passed.

Real Docker smoke, scan and upload, registry publication and signing, staging deployment, hosted scrape and rule checks, Grafana verification and paging still require the corresponding environment. No infrastructure or schema changes were made. No performance checks were needed for documentation and OpenAPI descriptions.
