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

- The official Trixie slim trial at `c918b1e` passed [Backend CI](https://github.com/Pulakpj9/event-companian/actions/runs/47035879778) and [Observability CI](https://github.com/Pulakpj9/event-companian/actions/runs/47035879857). The checksum-verified report contained zero critical and 54 high findings, all in Debian packages. All 23 bundled npm findings were removed. Four package findings listed Trixie fixes (`apt`, `libapt-pkg7.0`, `libzstd1` and `zlib1g`). Most others were spread across command-line and login packages that Companion does not use.
- The result changes the design decision. Use the digest-pinned Debian 13 Distroless C++ runtime and copy the exact Node binary from the Debian 13 build stage. It provides glibc, the C++ runtime, certificates and time zone data. Omitting the package manager and login utilities reduces exposure without maintaining a custom package list. The trade-off is a second base image to keep current and a shell-free production image. All documented operations already have Node entry points. Keep the vendor non-root account and check the full image smoke and Trivy report again. [Distroless runtime image](https://github.com/GoogleContainerTools/distroless/tree/main/cc)
