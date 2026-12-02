import tseslint from 'typescript-eslint';
import moduleBoundaries from './tools/eslint/module-boundaries.mjs';

export default tseslint.config(
  { ignores: ['dist/**', 'coverage/**'] },
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    plugins: {
      'module-boundaries': { rules: { 'module-boundaries': moduleBoundaries } },
    },
    rules: {
      'module-boundaries/module-boundaries': 'error',
    },
  },
  {
    files: ['src/modules/**/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: ['fastify', 'kysely', 'pg'],
        patterns: ['@fastify/*', '**/platform/*', '**/infrastructure/*', '**/application/*', '**/api/*'],
      }],
    },
  },
);
