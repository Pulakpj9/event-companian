import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import rule from '../../tools/eslint/module-boundaries.mjs';

const linter = new Linter();

const CONFIG: Linter.Config[] = [{
  files: ['**/*.ts', '**/*.js'],
  plugins: { local: { rules: { 'module-boundaries': rule } } },
  rules: { 'local/module-boundaries': 'error' },
}];

// Same config but with the TypeScript parser so TSImportType nodes
// (`type T = import('...').T`) are produced and visited.
const TS_CONFIG: Linter.Config[] = [{
  files: ['**/*.ts'],
  languageOptions: { parser: tseslint.parser },
  plugins: { local: { rules: { 'module-boundaries': rule } } },
  rules: { 'local/module-boundaries': 'error' },
}];

// Synthetic paths are anchored to this repository's real root (derived from
// this test file's location) so they classify identically on Windows and
// Linux CI, where the rule resolves src/ from its own module URL.
const REPO_ROOT_POSIX = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
).replace(/\\/g, '/');

function lint(code: string, filename: string) {
  return linter.verify(code, CONFIG, filename);
}

function lintTs(code: string, filename: string) {
  return linter.verify(code, TS_CONFIG, filename);
}

function srcPath(rel: string) {
  return `${REPO_ROOT_POSIX}/src/${rel}`;
}

describe('module-boundaries rule', () => {
  it('accepts the approved Events seams', () => {
    const filename = srcPath('modules/events/routes.ts');
    const code = [
      "import { a } from '../identity/service.js';",
      "import { b } from '../identity/access.js';",
      "import { c } from '../identity/routes.js';",
      "import { d } from './service.js';",
    ].join('\n');
    expect(lint(code, filename)).toEqual([]);
  });

  it('accepts Events to Discovery consumer and shared values', () => {
    const filename = srcPath('modules/events/service.ts');
    const code = [
      "import { a } from '../discovery/consumer.js';",
      "import { b } from '../identity/access.js';",
      "import { c } from '../../shared/values/event-time.js';",
      "import { d } from '../../platform/database.js';",
    ].join('\n');
    expect(lint(code, filename)).toEqual([]);
  });

  it('rejects Events imports of non-seam Identity files', () => {
    const filename = srcPath('modules/events/routes.ts');
    for (const specifier of [
      '../identity/tokens.js',
      '../identity/privacy-requests.js',
      '../identity/personal-settings.js',
      '../identity/tables.js',
    ]) {
      const messages = lint(`import { x } from '${specifier}';`, filename);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.ruleId).toBe('local/module-boundaries');
    }
  });

  it('rejects nested paths that merely end in an approved seam name', () => {
    const filename = srcPath('modules/events/routes.ts');
    for (const specifier of [
      '../identity/sub/service.js',
      '../identity/service/extra.js',
      '../identity/deep/nested/access.js',
    ]) {
      const messages = lint(`import { x } from '${specifier}';`, filename);
      expect(messages, specifier).toHaveLength(1);
    }
  });

  it('rejects reverse and unrelated cross-module imports', () => {
    const cases: Array<[string, string]> = [
      ['modules/identity/service.ts', '../events/service.js'],
      ['modules/identity/routes.ts', '../discovery/routes.js'],
      ['modules/discovery/consumer.ts', '../events/tables.js'],
      ['modules/commerce/fixed-fee-store.ts', '../discovery/consumer.js'],
      ['modules/commerce/provider-inbox/store.ts', '../../events/service.js'],
    ];
    for (const [file, specifier] of cases) {
      const messages = lint(`import { x } from '${specifier}';`, srcPath(file));
      expect(messages, `${file} -> ${specifier}`).toHaveLength(1);
    }
  });

  it('rejects cross-module imports through traversal segments', () => {
    const filename = srcPath('modules/events/deep/nested/file.ts');
    const messages = lint("import { x } from '../../../identity/tokens.js';", filename);
    expect(messages).toHaveLength(1);
  });

  it('classifies correctly for files inside a nested src directory', () => {
    // A 'src' segment inside the module path must not confuse anchoring:
    // the file still belongs to module 'events'.
    const filename = srcPath('modules/events/src/routes.ts');
    expect(lint("import { x } from '../../identity/service.js';", filename)).toEqual([]);
    expect(lint("import { x } from '../../identity/tokens.js';", filename)).toHaveLength(1);
  });

  it('ignores src-shaped paths outside the repository src root', () => {
    // Fixtures or vendored trees containing 'src/modules/...' must not be
    // classified as module code.
    for (const outside of [
      'tests/fixtures/src/modules/events/routes.ts',
      'ops/vendor/src/modules/events/routes.ts',
      'src-not/src/modules/events/routes.ts',
    ]) {
      const filename = `${REPO_ROOT_POSIX}/${outside}`;
      const messages = lint("import { x } from '../identity/tokens.js';", filename);
      expect(messages, outside).toEqual([]);
    }
  });

  it('rejects domain code crossing module boundaries even via a seam', () => {
    const filename = srcPath('modules/events/domain/rules.ts');
    const messages = lint("import { x } from '../../identity/service.js';", filename);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.message).toContain('Domain code');
  });

  it('allows domain code to stay inside its module and use shared values', () => {
    const filename = srcPath('modules/commerce/domain/fixed-fee.ts');
    const code = [
      "import { a } from '../fixed-fee-store.js';",
      "import { b } from '../../../shared/values/money.js';",
    ].join('\n');
    expect(lint(code, filename)).toEqual([]);
  });

  it('keeps shared code pure', () => {
    const filename = srcPath('shared/values/money.ts');
    for (const specifier of [
      '../../platform/database.js',
      '../../modules/identity/service.js',
      '../../migrations/20261120-001-foundation.js',
      '../../api.js',
      'typebox',
      'pg',
    ]) {
      const messages = lint(`import { x } from '${specifier}';`, filename);
      expect(messages, specifier).toHaveLength(1);
    }
  });

  it('rejects shared relative imports that resolve outside src entirely', () => {
    // target === null: root files, tools/, tests/ — previously accepted silently.
    const filename = srcPath('shared/values/money.ts');
    for (const specifier of [
      '../../../package.json',
      '../../../tools/eslint/module-boundaries.mjs',
      '../../../tests/unit/module-boundaries.test.ts',
      '../../../eslint.config.mjs',
    ]) {
      const messages = lint(`import { x } from '${specifier}';`, filename);
      expect(messages, specifier).toHaveLength(1);
      expect(messages[0]?.message).toContain('outside src/shared');
    }
  });

  it('allows shared code to import shared values and node builtins', () => {
    const filename = srcPath('shared/values/money.ts');
    const code = [
      "import { a } from './event-time.js';",
      "import { b } from 'node:crypto';",
    ].join('\n');
    expect(lint(code, filename)).toEqual([]);
  });

  it('covers re-exports and export-all', () => {
    const filename = srcPath('modules/events/routes.ts');
    expect(lint("export { x } from '../identity/tokens.js';", filename)).toHaveLength(1);
    expect(lint("export * from '../identity/tokens.js';", filename)).toHaveLength(1);
    expect(lint("export { x } from '../identity/service.js';", filename)).toEqual([]);
  });

  it('covers literal dynamic imports but ignores computed ones', () => {
    const filename = srcPath('modules/events/service.ts');
    const literal = lint(
      "async function f() { return import('../identity/tokens.js'); }",
      filename,
    );
    expect(literal).toHaveLength(1);
    const template = lint(
      'async function f() { return import(`../identity/tokens.js`); }',
      filename,
    );
    expect(template).toHaveLength(1);
    const computed = lint(
      "async function f(name) { return import(name); }",
      filename,
    );
    expect(computed).toEqual([]);
  });

  it('covers TypeScript inline import types', () => {
    const filename = srcPath('modules/events/routes.ts');
    expect(lintTs("type T = import('../identity/tokens.js').T;", filename)).toHaveLength(1);
    expect(lintTs("type T = import('../identity/service.js').T;", filename)).toEqual([]);
    expect(lintTs("import type { T } from '../identity/tokens.js';", filename)).toHaveLength(1);
    expect(lintTs("import type { T } from '../identity/service.js';", filename)).toEqual([]);
  });

  it('normalizes Windows path separators in filenames and specifiers', () => {
    // Swap separators on the repo-anchored path: portable on Windows (where
    // eslint passes backslash filenames natively) and on POSIX (where the
    // rule must re-normalize before calling path.dirname).
    const posixFilename = srcPath('modules/events/routes.ts');
    const winFilename = posixFilename.replace(/\//g, '\\');
    // The linted source needs escaped backslashes (\\\\ in this file) so the
    // parsed specifier literal contains single backslashes.
    expect(lint("import { x } from '..\\\\identity\\\\tokens.js';", winFilename)).toHaveLength(1);
    expect(lint("import { x } from '..\\\\identity\\\\service.js';", winFilename)).toEqual([]);
    expect(lint("import { x } from '../identity/tokens.js';", winFilename)).toHaveLength(1);
  });

  it('treats platform, delivery and test files as unrestricted importers', () => {
    const platform = srcPath('platform/http.ts');
    expect(lint("import { x } from '../modules/identity/routes.js';", platform)).toEqual([]);

    const delivery = `${REPO_ROOT_POSIX}/src/api.ts`;
    expect(lint("import { x } from './modules/identity/service.js';", delivery)).toEqual([]);

    const testFile = `${REPO_ROOT_POSIX}/tests/unit/fixture.test.ts`;
    expect(
      lint("import { x } from '../../src/modules/identity/tokens.js';", testFile),
    ).toEqual([]);
  });
});
