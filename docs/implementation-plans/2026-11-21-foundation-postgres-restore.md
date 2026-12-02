# Foundation PostgreSQL restore drill

- **Status:** Implemented and verified locally
- **Date:** 2026-11-21
- **Owner:** Platform Operations
- **Decision:** Verify logical backup restoration on disposable PostgreSQL without provisioning production infrastructure.

## Recommendation and outcomes

Add a checked-in operator runbook and execute a non-production logical backup and restore drill. The architecture specifies encrypted backups and quarterly drills, but the current Foundation roadmap does not show a verified restore. Operators should be able to rehearse the recovery sequence with known data, measure elapsed time, and understand the deployment controls still needed. Do not infer production RPO or RTO from the local drill.

## Design and critical review

Use official pg_dump/pg_restore tooling with a custom-format archive and a fresh destination database. Use two randomly named databases on the local development PostgreSQL instance. The existing DATABASE_URL may be used as a connection reference without outputting credentials. Confirm the host is loopback and fail closed otherwise. Never modify the configured database or restore on top of a database. Seed synthetic data through existing APIs or services and apply current migrations to the source with the repository migrator. Check restoration of migration history, representative workspace data, and an unprocessed Foundation probe. Verify running the migrator on the restored copy yields a no-op and verify the worker claim/processing path through the existing probe operation if feasible. Archive and script may exist in the temporary operating-system directory during the drill. Only clean up verified scratch resources created by this drill. Do not add bespoke backup tooling, wire live collection, or change runtime, infrastructure dependencies, CI, or API. Provider snapshots/PITR are a distinct deployment control. A documented logical backup complements them for portability and rehearsals, and cannot prove encryption or actual time-point recovery.

## Sequence, verification and rollback

Delegate execution and the self-contained recovery runbook under docs/runbooks/foundation-postgres-restore.md. Document prerequisites, least privilege, compatible PostgreSQL tools, credential handling, exact commands or safe reproducible steps, restore checks and restart/reconciliation boundaries. Record actual tool versions and empirical elapsed times only when verified. Include recovery on partial failure and the cleanup criteria. Keep source files and existing database untouched. If the local connection or toolchain blocks a drill, report the blocker and leave the dashboard task in progress. No runtime rollback is needed. Update the tracker after independent acceptance.

## Implementation outcome

Devin SWE-2 Flash Medium executed the original drill and revised the runbook after primary review. The current PowerShell helper requires a literal loopback endpoint, checks for endpoint drift and limits data and cleanup commands to registered scratch databases. The helper tests a minimal probe fixture. The original richer workspace and event fixture remains recorded in the runbook.

The primary reviewer executed the documented PowerShell setup block and verified helper syntax, refusal of unregistered access, all 12 restored migrations, a no-op migrator run, processing of the restored pending probe, and removal of both scratch databases and the archive. No API changes required Swagger updates. The dashboard entry is complete. Managed backups, encryption, point-in-time recovery, and production recovery objectives still need deployment-level verification.
