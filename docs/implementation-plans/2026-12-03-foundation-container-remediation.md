# Foundation container vulnerability remediation

## Recommendation and acceptance

Reduce the shipped runtime dependency surface and refresh the Debian base while keeping Node 24.21.0, the npm build toolchain and all documented `node dist/...` entry points. Use the existing Linux smoke and advisory Trivy scan as acceptance. Record the before/after critical and high counts by package and disclose any remaining findings. The operator benefit is fewer findings to triage and a smaller runtime dependency surface. No workload or revenue assumptions change.

## Baseline and ownership

Platform owns the Dockerfile and release smoke. The checksum-verified [baseline scan](https://github.com/Pulakpj9/event-companian/actions/runs/46947223361) contained four critical and 44 high Debian findings plus 23 high findings within the globally bundled npm. The application dependency tree had no critical or high entries in this scan. Debian publishes Perl fixes and records the Bookworm `zlib` MiniZip finding as ignored because that source package does not build the affected component in Bookworm. [Debian Perl advisory](https://security-tracker.debian.org/tracker/CVE-2026-13221) · [Debian zlib advisory](https://security-tracker.debian.org/tracker/CVE-2023-45853)

## Design and trade-offs

- Pin the official same-version Node Trixie slim image by manifest digest. It keeps glibc and the existing Node/toolchain version while moving to Debian 13's security package versions. Validate library compatibility in the packaged API, workers and migrations.
- Remove npm and its launcher symlinks from the final filesystem. Keep npm in the build stage where installs, compile and pruning use it. The documented runtime only invokes Node. Add a smoke assertion verifying npm is absent. Keep the shipped app dependency lockfile and non-root UID behavior.
- Bookworm package upgrades would fix several findings and leave others with no Bookworm fix. A distroless image would remove more system tools but introduces a separate runtime source and changes the supported operational environment. Use the official Node image for this change. Do not suppress scan results or weaken existing assertions.

## Verification, rollout and rollback

Verify the manifest, run shell syntax and whitespace checks, then run the existing hosted backend and observability workflows on the approved Foundation CI branch. Verify the report archive checksum and compare the new report with the baseline. Release and staging use the existing evidence gates. Revert the image packaging changes to recover build compatibility if necessary. No API, schema, data migration, dependency contract, capacity or SLO change is planned. No delegation is needed.

## Outcome

Pending hosted verification.
