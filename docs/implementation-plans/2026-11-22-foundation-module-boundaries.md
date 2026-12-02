# Foundation module import boundaries

- **Status:** Implemented and verified locally
- **Date:** 2026-11-22
- **Owner:** Platform engineering
- **Decision:** Guard existing module seams with the installed ESLint toolchain. Add no runtime layer.

## Problem, design and outcomes

The Foundation roadmap requires CI enforcement. Existing lint only catches selected imports in domain directories. Production imports currently show explicit Events-to-Identity and Events-to-Discovery dependencies. Make those entries reviewable and reject all other cross-module source imports. Shared code must stay independent of modules, delivery/platform, migrations and framework/database imports. Existing type-only PlatformDatabase references are intentional persistence adapter coupling and remain accepted. Test fixtures can still access internals. Measure whether a prohibited reference fails lint before merge. No revenue claim.

## Implementation and review

Use native ESLint configuration or a small local rule using the existing TypeScript ESLint parser, whichever can enforce the matrix on current relative imports without speculative paths. Use normalized path resolution, including Windows and traversal segments. Cover import declarations, re-exports and literal dynamic imports; document unresolved computed imports and scope to the repository's current relative specifiers. Allow Events to reference only Identity access.ts, service.ts and routes.ts and Discovery consumer.ts. Domain code cannot cross into other modules even through allowed app seams. Preserve and verify the current no-restricted-imports domain rule. Shared may import within shared plus standard/runtime dependencies appropriate to pure values. No runtime files, dependencies, migrations, API routes or CI changes necessary because CI already runs npm run lint. Add focused rule acceptance/rejection tests without assuming arbitrary filesystem paths. Avoid reworking module architecture, compiler aliases, and full dependency graph tooling.

## Rollout and acceptance

Run focused tests, npm run lint, typecheck, build, unit and contracts. Primary reviews no false positives on existing seams and expected rejection of a cross-context internal import. Rollback is configuration-only. Dashboard reflects verified enforcement. Swagger remains generated from unchanged routes.

## Outcome

Devin SWE-2 Flash Medium delivered the lint rule and tightened path handling after review. Scope is anchored to the actual src directory. Tests cover shared imports outside src, nested paths, Windows separators and inline TypeScript import types. The primary verified the 18 focused cases, lint, typecheck, build and all 66 unit tests. The default parallel contract run hit three existing five-second timeouts, then all 14 contracts passed with --maxWorkers=1, including Swagger and the progress dashboard. The whitespace diff check passed.

The tracker marks enforcement complete. No application routes or database paths changed. PostgreSQL tests and actual Ubuntu CI execution were outside this run. Computed imports and future path aliases still require code review.
