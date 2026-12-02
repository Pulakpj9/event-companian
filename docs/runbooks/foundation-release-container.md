# Foundation container release evidence runbook

Platform packaging and release operations collect evidence before a container candidate is promoted. This runbook does not publish, sign, deploy or pull an image. It binds evidence to one source commit and, only after publication, to one immutable staging or release digest.

## Release record

Record the following for every candidate:

| Field | Required value |
| --- | --- |
| Source commit | Full 40-character SHA checked out by the CI run; not a branch name or abbreviated SHA |
| CI run | Repository, workflow name, run ID, run attempt and permalink |
| CI tag | Exact `CONTAINER_IMAGE` value `companion-backend:ci-<run_id>-<run_attempt>` |
| Smoke result | Pass or fail from the `Build and smoke container image` step |
| Trivy report | Artifact `trivy-image-report-<run_attempt>` downloaded from that run |
| Report SHA-256 | Local checksum of the downloaded `trivy-image-report.json` |
| Published digest | `<registry>/<repository>@sha256:<digest>` only after publication; unknown until externally recorded |
| Staging digest | Exact immutable digest started in staging |
| Migration state | Migration set applied before API or worker start |
| Staging result | Pass, fail or blocked for each packaged-process and route check below |

Capture a source commit locally with `git rev-parse HEAD`. In GitHub Actions, the exact checkout commit is `${{ github.sha }}`. The CI tag is run-local: it uses the workflow environment from `.github/workflows/backend.yml` and is not a registry name.

Store the permalink and candidate metadata in the authorized release ticket. Keep secrets, credentials and detailed deployment logs out of the ticket. Sanitize environment names, UUIDs and database identifiers before recording evidence.

## CI evidence

The `Backend CI` workflow runs `npm ci`, lint, typecheck, build, unit tests, contract tests and integration tests, then runs `bash tools/ci/container-smoke.sh`.

Before opening the smoke gate, confirm:

- The `actions/checkout@v4` step and recorded commit identify the candidate.
- The `Build and smoke container image` step passed on the same run attempt.
- The smoke used the workflow's exact `CONTAINER_IMAGE` local tag and the job's PostgreSQL 18 service.
- The smoke result includes migrations, live and ready health, Swagger JSON and UI, the project-progress dashboard and tracker, a diagnostic worker probe, non-root execution and clean SIGTERM shutdown. It also checks that the packaged invitation worker starts against the empty delivery queue and exposes its initialized loopback metric.

The invitation worker smoke uses a synthetic key and a loopback gateway URL. Live gateway and mailbox acceptance are separate staging checks.

The smoke script also builds the Dockerfile locally in CI. It does not push or create a registry digest. Docker image tags, including this CI tag, are mutable. A successful CI tag proves that one runner's local image passed; it does not prove that a later registry pull or staging deployment used the same bytes.

After smoke, CI runs pinned Trivy vulnerability scanning of that exact local image and uploads JSON as `trivy-image-report-<run_attempt>`. The upload is GitHub Actions artifact retention for 7 days.

Scanner and report policy:

- A vulnerability finding does not fail CI under the current policy.
- Scanner execution, database scan setup, report generation and artifact upload failures must fail or block the gate.
- Any finding is advisory until the team approves a blocking severity and exception policy.
- Download and checksum the report within the 7-day artifact window.
- If the artifact is missing or expires, the gate remains open. Re-run CI or obtain a new report under the authorization of the release owner; do not extend evidence by attaching an unrelated scan.

GitHub run logs and report retention are controlled by repository and organization settings. Do not claim a report is retained beyond the workflow artifact's 7-day retention unless the release system has an independently verified copy.

## External prerequisites

The container release gate is unavailable until the following external inputs exist:

- A hosted GitHub Actions run on Linux with Docker available.
- An authorized operator able to read the workflow run and download its artifact.
- A staging environment with a PostgreSQL database and migration authority.
- The deployed staging configuration, including database, host/port, API-doc access and process commands.
- A published `<registry>/<repository>@sha256:<digest>` chosen by the release system, if publication is part of this release.
- A signing policy and signing identity, if the release requires signature verification.

Use the hosted Linux CI result for release acceptance. Follow the approved deployment platform's registry, signing and credential procedures.

## Staging verification

Do not begin a staging check until the release record identifies the source commit and the CI tag or workflow run. After a digest is published, verify the deployment starts that immutable digest and record the registry digest separately from the mutable CI tag.

Run the packaged migration command as the migration role before starting the candidate API or worker. Review compatibility with any version still running during the rollout and with the previous digest if you need to roll back.

Use the staging API base URL and deploy-time secret mechanism. The following packaged behavior is required:

1. `/health/live` returns HTTP 200 with `{ "status": "ok" }`.
2. `/health/ready` returns HTTP 200 with `{ "status": "ready" }` only after PostgreSQL can query the required baseline and enabled-module tables.
3. With `API_DOCS_ENABLED=true`, verify `/docs/` and `/docs/json` on the authorized staging route. Check that protected operations still require normal authorization and that OpenAPI lists only registered modules.
4. With docs enabled, verify `/project-progress` serves the dashboard and `/api/v1/project-progress` returns the tracker from the candidate commit. With docs disabled, verify all four documentation and progress routes are unregistered.
5. The migration command, API command and diagnostic worker command run from the same candidate image.
6. If enabled, verify the diagnostic worker consumes an enqueue probe through the staging database and the API remains healthy during it.
7. Stop the API and diagnostic worker only through the staging platform's normal shutdown control and verify clean process termination. Invitation worker activation has separate gateway and provider acceptance prerequisites.

Record HTTP status, sanitized response shape and process outcome. Do not attach database rows, bearer tokens, recipient data or provider payloads.

The exact CI smoke additionally verifies `/api/v1/search` in OpenAPI and `/project-progress` security headers, but those route assertions are not proof of deployed staging configuration. Staging must verify the actual routes under its configured base path and ingress.

## Rollback

Before changing traffic, record:

- Candidate and current immutable digests.
- Migration names and applied timestamps.
- Whether the candidate migration set is backward-compatible with the previous digest.
- Whether the previous image was already CI-smoked and had report evidence.
- Who authorized the rollback and the exact rollback window.

If staging fails, stop promotion. If a deployed release fails, first stop further API or worker starts and confirm whether applied migrations are compatible with the previous release. Roll back to an earlier validated immutable digest only when it can operate with the current schema. Do not assume an ordinary process rollback reverses migrations; data and schema are not automatically rolled back with the image.

Roll back to an earlier image only with the deployment platform's approved mechanism. Use no repository change, registry command or publication as a substitute for the recorded staging rollback decision.

## Evidence gate

The container lane passes only when all applicable items are present:

- Exact candidate commit and CI run attempt.
- Pass for the Linux container smoke.
- Downloaded, checksummed Trivy report with no scanner/upload error.
- Scanner findings reviewed under the existing advisory policy.
- Published candidate digest matches the deployed staging process, if publication is in scope.
- Staging migration compatibility, route and process smoke results are recorded.
- Rollback digest and compatibility decision are recorded before traffic promotion.

Missing evidence, an expired report, a mismatch between commit, tag, digest or deployed bytes, or unresolved migration compatibility leaves the gate blocked.
