# Foundation approved fixed-fee lookup

- **Status:** Implemented and verified locally
- **Owner:** Commerce
- **Date:** 2026-11-22

## Recommendation and scope

Expose a named approved-only fee lookup for future checkout orchestration. Today fixed-fee selection is exposed through the private authoring/preview store. A checkout needs a typed seam whose callers cannot supply a draft key. Finance needs the exact fee, rule revision and evaluation instant for a future snapshot. This slice does not create a checkout, persist snapshots, move money, or change the authoring command.

## Design and alternatives

Reuse the current approved filter, half-open effective window and exact Money conversion in fixed-fee-store.ts. A thin named export may reuse the common lookup through a private function. Preserve the preview API and its cap, and accept the existing database type so the caller can pass a Kysely transaction. Retain missing and ambiguous outcomes, including explicit zero fee as resolved; the future caller must handle unavailable fees without inferring zero. No data changes, new dependency, grants, route or external integration. Duplicating SQL or introducing a new abstraction is unjustified. Product and Finance still own market/checkout policy. Rollback is code-only.

## Sequence and verification

Delegate Commerce store, a dedicated test, and optional scope-specific runbook. Add real regression coverage inside the existing fixed-fee test or via an independent test fixture without owning Platform readiness files. Check approved-only, draft exclusion, effective boundary, exact decimals, and missing behavior. CI remains the same. Primary owns tracker and review.

## Implementation outcome

Devin SWE-2 Flash Medium implemented this slice. Commerce now exposes a named approved-only fee lookup compatible with an existing transaction. The preview path remains compatible. PostgreSQL verification covered draft exclusion, exact minor units, effective dates, absence, zero, and ambiguous rules. Checkout and snapshot persistence remain future work. No HTTP contract changed.

Primary verification passed lint, typecheck, build, 73 unit tests, 16 HTTP contract tests with one worker, all 18 PostgreSQL integration tests on a disposable database, and the dependency audit with zero reported vulnerabilities.
