import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Approved cross-module seams. A module may only reach another module through
// these module-relative entry files; everything else is rejected. Domain code
// (any */domain/ directory) may not cross module boundaries at all.
const CROSS_MODULE_SEAMS = {
  events: {
    identity: new Set(['access', 'service', 'routes']),
    discovery: new Set(['consumer']),
  },
};

const NON_MODULE_AREAS = new Set(['shared', 'platform', 'migrations']);

// Classification is anchored to this repository's real src/ directory so that
// paths merely containing a 'src' segment elsewhere (tests, fixtures, nested
// vendor trees) are never mistaken for module code.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC_ROOT_POSIX = toPosix(path.join(REPO_ROOT, 'src'));

function toPosix(value) {
  return value.replace(/\\/g, '/');
}

function stripExtension(relPath) {
  return relPath.replace(/\.[^./]+$/, '');
}

// Classifies a path that lives under <repo>/src/.
// Returns { kind: 'module', name, rel, isDomain } | { kind } | null.
function classify(filePath) {
  const rel = path.posix.relative(SRC_ROOT_POSIX, toPosix(filePath));
  if (rel === '' || rel === '..' || rel.startsWith('../') || path.posix.isAbsolute(rel)) {
    return null;
  }
  const [top, second, ...tail] = rel.split('/');
  if (top === 'modules' && second) {
    return {
      kind: 'module',
      name: second,
      rel: tail.join('/'),
      isDomain: tail.slice(0, -1).includes('domain'),
    };
  }
  if (NON_MODULE_AREAS.has(top)) return { kind: top };
  if (/\.[^./]+$/.test(top)) return { kind: 'delivery' };
  return null;
}

function isRelativeSpecifier(source) {
  return source.startsWith('./') || source.startsWith('../') || source === '.' || source === '..';
}

function checkSource(context, reportNode, rawSource) {
  const source = toPosix(rawSource);
  // Normalize separators before dirname/resolve so Windows-style filenames
  // (backslashes) classify identically on every platform.
  const filename = toPosix(context.filename ?? context.getFilename());
  const importer = classify(filename);
  if (importer === null) return;

  if (!isRelativeSpecifier(source)) {
    // Bare specifiers: shared code may only use node: builtins.
    if (importer.kind === 'shared' && !source.startsWith('node:')) {
      context.report({
        node: reportNode,
        message: `Shared code must stay pure; bare import '${source}' is not allowed.`,
      });
    }
    return;
  }

  const target = classify(path.resolve(path.dirname(filename), source));

  if (importer.kind === 'shared') {
    // Shared code may only reach src/shared. Anything resolving elsewhere —
    // modules, platform, delivery entrypoints, or paths outside src entirely
    // (root files, tools/, tests/) — is rejected.
    if (target === null || target.kind !== 'shared') {
      context.report({
        node: reportNode,
        message: `Shared code must stay independent; '${source}' resolves outside src/shared.`,
      });
    }
    return;
  }

  if (target === null) return;

  if (importer.kind === 'module' && target.kind === 'module' && target.name !== importer.name) {
    if (importer.isDomain) {
      context.report({
        node: reportNode,
        message: `Domain code in module '${importer.name}' must not import module '${target.name}' (${source}).`,
      });
      return;
    }
    const allowed = CROSS_MODULE_SEAMS[importer.name]?.[target.name];
    const targetStem = stripExtension(target.rel);
    if (!allowed?.has(targetStem)) {
      context.report({
        node: reportNode,
        message:
          `Module '${importer.name}' may not import '${target.name}/${targetStem}' ` +
          `(source '${source}'); only approved seam files are allowed.`,
      });
    }
    return;
  }
}

function literalSource(node) {
  return node.type === 'Literal' && typeof node.value === 'string' ? node.value : null;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Enforce foundation module import boundaries for relative specifiers.',
    },
    schema: [],
    messages: {},
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        const source = literalSource(node.source);
        if (source !== null) checkSource(context, node.source, source);
      },
      ExportNamedDeclaration(node) {
        if (node.source) {
          const source = literalSource(node.source);
          if (source !== null) checkSource(context, node.source, source);
        }
      },
      ExportAllDeclaration(node) {
        const source = literalSource(node.source);
        if (source !== null) checkSource(context, node.source, source);
      },
      ImportExpression(node) {
        const arg = node.source;
        const source = literalSource(arg);
        if (source !== null) {
          checkSource(context, arg, source);
        } else if (
          arg.type === 'TemplateLiteral' &&
          arg.expressions.length === 0 &&
          arg.quasis.length === 1
        ) {
          checkSource(context, arg, arg.quasis[0].value.cooked);
        }
        // Non-literal dynamic imports cannot be resolved statically and are
        // out of scope; reviewers must catch them in code review.
      },
      // TypeScript inline import types: `type T = import('../x.js').T`.
      // Only produced by the typescript-eslint parser; absent under espree.
      TSImportType(node) {
        const source = literalSource(node.source);
        if (source !== null) checkSource(context, node.source, source);
      },
    };
  },
};
