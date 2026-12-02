# Foundation module boundaries runbook

Operational guidance for the module import boundary enforcement added by `docs/implementation-plans/2026-11-22-foundation-module-boundaries.md`. Enforcement is lint-time only: `npm run lint` (already run by CI) fails on violations. There is no runtime component, dashboard, or alert.

## What is enforced

The rule lives in `tools/eslint/module-boundaries.mjs` and is registered for all `src/**/*.ts` files in `eslint.config.mjs`. It evaluates `import` declarations (including `import type`), `export ... from` re-exports, `export * from`, literal dynamic `import('...')` specifiers, and TypeScript inline import types (`type T = import('...').T`).

Classification is anchored to the repository's real `src/` directory, resolved from the rule module's own `import.meta.url`. Paths that merely contain a `src` segment elsewhere (test fixtures, vendored trees, nested `src` directories inside modules) are never treated as module code. Both importer filenames and resolved targets are normalized to POSIX separators before classification, so Windows-style paths behave identically on Windows and POSIX.

- **Cross-module imports** (`src/modules/<a>/` → `src/modules/<b>/`, a ≠ b) are rejected unless the specifier resolves to an approved seam file:
  - `events` → `identity`: `access`, `service`, `routes`
  - `events` → `discovery`: `consumer`
- **Domain code** (any `src/modules/<m>/domain/` file) may not import another module at all, even through an approved seam. The pre-existing `no-restricted-imports` rule for domain directories is unchanged and still bans `fastify`, `kysely`, `pg`, `@fastify/*`, and `platform`/`infrastructure`/`application`/`api` paths.
- **Shared code** (`src/shared/`) may import only within `src/shared/` and `node:` builtins. Imports resolving to modules, platform, migrations, delivery entrypoints, non-`node:` bare packages, or any path outside `src/` entirely (root files, `tools/`, `tests/`) are rejected.
- **Platform, migrations, delivery entrypoints (`src/*.ts`), and tests** are unrestricted importers: `platform/http.ts` and `platform/database.ts` compose module routes and table types, and `api.ts`/`worker.ts`/etc. wire services. Test fixtures under `tests/` may import module internals.
- Specifiers are resolved with `path.resolve` after normalizing `\` to `/`, so Windows-style relative specifiers and `..` traversal are handled.

## Responding to a violation

1. Read the rule message: it names the importing module, the resolved target (`<module>/<file-without-extension>`), and the source specifier.
2. If the dependency is legitimate, prefer inverting it (dependency inversion through an application port owned by the importing module) or moving the shared concept into `src/shared/` if it is genuinely module-independent.
3. If a new seam is genuinely required, add the module-relative file stem to `CROSS_MODULE_SEAMS` in `tools/eslint/module-boundaries.mjs` in the same change that introduces the import, and record the decision in the relevant implementation plan. Do not widen seams to whole directories.
4. `npm run lint` and `npm test` (the rule has focused coverage in `tests/unit/module-boundaries.test.ts`) must pass before merge.

## Known limitations

- **Computed dynamic imports** (`import(variable)`, `import(`prefix/${name}`)`) cannot be resolved statically and are not checked. Reviewers must catch them in code review.
- **Path aliases / bare specifiers into `src/`** are not used by this codebase; the rule only inspects relative specifiers plus the shared-code bare-import check. If compiler aliases are introduced later, the rule must be extended.
- The rule classifies by path segments under the repository's `src/` root (anchored via `import.meta.url`); files outside `src/` (tests, tools, config) are not boundary-checked as importers. Seam matching is on the full module-relative path stem, so `identity/sub/service.js` does not satisfy the `service` seam.
- Type-only imports (`import type`, `export type ... from`) and inline import types are treated the same as runtime imports; the accepted `PlatformDatabase` type coupling from modules into `platform/database.ts` remains allowed because platform is not a restricted target for module importers.

## Rollback

Configuration-only: remove the `module-boundaries` plugin block from `eslint.config.mjs` (or set the rule to `off`). No runtime or schema changes are involved.
