# Foundation release container

- **Status** — Implemented, Linux container smoke pending
- **Created** — 2026-11-24
- **Owners** — Platform packaging and release operations
- **Decision record** — [Deployment and CI/CD baseline](../architecture/06-integrations-infrastructure.md#8-deployment)

## Recommendation and acceptance

Package the compiled backend in one immutable, non-root image with separate commands for migrations, API and workers. The plans already require container packaging before staging. One artifact lets operations promote the same code across processes and detect missing dashboard assets before deployment. Local npm execution remains supported. Acceptance is a CI build against the locked Node image, a disposable PostgreSQL migration, API readiness and docs smoke, and a diagnostic job completed by the packaged worker. Hosted staging, image signing, registry publishing and live provider acceptance require decisions outside this slice.

## Packaging

Use the verified public `node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20` multi-platform image for build and runtime. Install npm 11.19.0 during build to match the repository and install from the lockfile. Compile with the existing build script and exclude dev dependencies from the final runtime. Copy package metadata, runtime dependencies, compiled JavaScript and both project-progress assets, since the existing route reads them relative to the compiled bundle. Exclude local environment files, git state, tests, node_modules and unrelated docs from the build context via an allowlist. Run as the base image's `node` user. The API default command runs Node directly so termination signals reach the existing shutdown handler. Set the container API bind default to `0.0.0.0` and port 3000, with the existing environment overrides. Use the same image with explicit Node commands for migrations, the diagnostic worker and the optional invitation worker.

## CI and rollout

Extend the existing Ubuntu backend job after the npm checks to build the image locally and smoke it against a new scratch database on its PostgreSQL 18 service. Reuse only that job's synthetic credentials. Verify a non-root process, migration success, live and ready responses, docs opt-in and generated contract, the dashboard and tracker, and a successfully processed diagnostic job. Use bounded waits and cleanup for test containers, with logs on failure. Never start the invitation worker against an external service. Make no change to public HTTP behavior, auth, data, events, runtime dependencies or secret management. There is no application health-check baked into the image because API and workers have different readiness criteria.

## Trade-offs and verification

One image fits the modular monolith and gives each process the same migrations and locked dependencies. Separate images or a Compose stack would add duplicated build surfaces or pick deployment topology before staging is selected. CI verifies packaging without a registry secret or publishing image tags. The full runner validates Linux container behavior. Static integration and npm checks can run locally when a Docker engine is unavailable. Production promotion still needs a chosen registry, artifact scanning/signing and staging acceptance. Roll back by removing the packaging workflow or deploying an earlier validated digest with compatible migrations.

## Delegation and ownership

Copilot owns `Dockerfile` and `.dockerignore`. OpenCode owns the isolated CI container smoke step in `.github/workflows/backend.yml` and its script if needed. Primary owns review, README and architecture guidance, tracker and Swagger verification. Keep the deployment gate open until an image actually passes the container smoke suite.

## Implementation outcome

GitHub Copilot Auto implemented the pinned build and runtime image. OpenCode DeepSeek V4.1 Flash Free implemented the CI build and smoke. Primary review kept package installation and pruning under the same pinned npm version and simplified the smoke script to use the existing PostgreSQL service container for scratch database setup and probe verification. The image copies the dashboard and feed assets into the path used by the compiled API. Swagger now explains the image-packaged tracker, and the dashboard tracks the container smoke as in progress.

- The registry manifest digest matched the pinned Node image and listed Linux AMD64 and ARM64.
- Bash syntax, embedded Node syntax, workflow YAML, Dockerfile and build context checks passed.
- A clean Windows layout rehearsal ran the lockfile install, build and production prune, then ran the packaged migration, API and worker against disposable PostgreSQL 19. Swagger, the dashboard, tracker equality, health probes and processing one diagnostic worker job all passed.
- `npm run lint`, `npm run typecheck` and `npm run build` passed. `npm test` passed 244 tests, `npm run test:contract` passed 23 and `npm audit --audit-level=high` found zero vulnerabilities.
- `npm run test:integration` passed all 29 tests against a separate disposable PostgreSQL 19 cluster. Both Git whitespace checks passed.

Docker is unavailable on the workstation and WSL reported Ubuntu as Installing. The Linux image build, non-root UID check, container networking and smoke against CI PostgreSQL 18 await a hosted CI run. Registry publication, image signing and staging deployment remain open.

## Release evidence follow-up

Add the infrastructure blueprint's graceful shutdown and image scanning checks to the same CI job. Operations needs a bounded answer on whether the packaged API and worker shut down with a clean exit and a reviewable vulnerability report tied to the image actually built and smoked. The existing tests validate source behavior and local packaging. They cannot prove Linux PID 1 signal delivery or report the operating-system packages in the release image.

- After the worker processes the probe, stop the API and diagnostic worker through Docker with a 10-second grace period. Require both containers to exit with code 0 and no OOM event before cleanup. Use the existing handles and error diagnostics. Scope is idle shutdown after successful work. In-flight drain, invitation worker and staging health need their own acceptance.
- After container smoke succeeds, scan the exact CI image tag with the verified Trivy action pinned to `ed142fd0673e97e23eac54620cfb913e5ce36c25`. Use vulnerability scanning only, produce a JSON report in runner temporary storage, and upload it to the current workflow run with the artifact action pinned to `cf430e030ddbb5b0abf93d22962f4752f3646cd9`. Require the tool and upload to succeed. Report findings for release review until the team chooses a blocking severity and exception policy. Keep the current dependency audit enforcement and leave image signing and publication open.

Use no new repository dependency, production setting, public route, credential, registry write, or external deployment. Scanning the base alone would miss runtime dependencies. Scanning in the existing job avoids an image transfer. The staged Linux job is the verification boundary. The primary checks workflow configuration and shell behavior locally, verifies the dashboard and generated Swagger, and records what remains pending. Copilot owns the shutdown test in the CI script. OpenCode owns the scan and artifact steps in the workflow. Each change can be reverted independently.

### Follow-up outcome

Copilot Auto added shutdown assertions in the container smoke script. OpenCode DeepSeek V4.1 Flash Free added the pinned Trivy scan and seven-day report upload. Primary review required the local Docker image source and explicit SIGTERM, and checked for a stopped container, exit code zero, and no OOM. The workflow checks for both the scan and its artifact to succeed. Findings remain advisory, and signing and publication still require release policy and registry configuration.

- Actionlint 1.7.7, Bash syntax, static workflow checks and five mocked shutdown outcomes passed. String-indexing the PostgreSQL port mapping resolved the original Actionlint diagnostics.
- `npm run lint`, `npm run typecheck`, `npm run build` and `npm audit --audit-level=high` passed. The first focused contract run hit the existing five-second dashboard test timeout. The isolated rerun passed all four focused tests. Full checks passed with 244 unit, 23 contract and 29 integration tests on disposable PostgreSQL 19.
- The compiled Swagger and dashboard smoke confirmed the packaged-tracker description and the updated container release status. This follow-up added no HTTP contract changes.

The signed release artifact and deployed acceptance remain open. Linux PID 1 shutdown, image scanning, report upload and PostgreSQL 18 still need a hosted CI run.
