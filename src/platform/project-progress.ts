import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import { Value } from 'typebox/value';

const id = Type.String({ pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$', maxLength: 64 });
const phase = Type.Object({ id, name: Type.String({ minLength: 1, maxLength: 80 }) }, { additionalProperties: false });
const task = Type.Object({
  id, phase: id,
  title: Type.String({ minLength: 1, maxLength: 120 }),
  status: Type.Enum(['completed', 'in_progress', 'pending'], {
    type: 'string',
    description: 'completed means the task’s stated scope is done, in_progress means work has started, and pending means work or prerequisites remain. A local check can be completed while its staging rollout is still open. Read the summary for outstanding rollout requirements.',
  }),
  summary: Type.String({ minLength: 1, maxLength: 500, description: 'Current evidence and any remaining prerequisite for the tracked task.' }),
}, { additionalProperties: false });
const tracker = Type.Object({
  phases: Type.Array(phase, { minItems: 1, maxItems: 30 }),
  tasks: Type.Array(task, { maxItems: 500 }),
}, { additionalProperties: false });
const unavailable = Type.Object({ message: Type.String() }, { description: 'Dashboard asset or tracker data is unavailable' });
const assets = new URL('../../docs/project-progress/', import.meta.url);

export async function registerProjectProgress(instance: FastifyInstance, {
  directory = assets,
}: { directory?: URL }) {
  const app = instance.withTypeProvider<TypeBoxTypeProvider>();
  app.addHook('onRequest', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
  });
  app.get('/project-progress', { schema: {
    tags: ['Project progress'], summary: 'Open the interactive project dashboard',
    description: 'Serves the interactive HTML dashboard on instances with API documentation enabled. The page loads the current tracker from GET /api/v1/project-progress and refreshes every 15 seconds while visible.',
    response: { 200: { content: { 'text/html': { schema: Type.String() } } }, 503: unavailable },
  } }, async (request, reply) => {
    try {
      const template = await readFile(new URL('dashboard.html', directory), 'utf8');
      const nonce = randomBytes(18).toString('base64');
      return reply.header('Content-Security-Policy',
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`)
        .type('text/html; charset=utf-8').send(template.replace('%%DASHBOARD_NONCE%%', nonce));
    } catch (error) {
      request.log.warn({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'Progress dashboard unavailable');
      return reply.code(503).send({ message: 'Progress dashboard unavailable.' });
    }
  });
  app.get('/api/v1/project-progress', { schema: {
    tags: ['Project progress'], summary: 'Get the project phases and tracked tasks',
    description: 'Available on instances with API documentation enabled. Reads the instance’s tracker file on each request. For a container deployment, the file is packaged in the image. Status reflects each task’s scope, including any rollout prerequisites described in the summary. Responses are served with Cache-Control: no-store.',
    response: { 200: tracker, 503: unavailable },
  } }, async (request, reply) => {
    try {
      const data: unknown = JSON.parse(await readFile(new URL('tracker.json', directory), 'utf8'));
      if (!Value.Check(tracker, data)) throw new Error('Invalid tracker schema.');
      const phases = new Set(data.phases.map(item => item.id));
      const tasks = new Set(data.tasks.map(item => item.id));
      if (phases.size !== data.phases.length || tasks.size !== data.tasks.length || data.tasks.some(item => !phases.has(item.phase))) {
        throw new Error('Invalid tracker identifiers.');
      }
      return data;
    } catch (error) {
      request.log.warn({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'Progress tracker unavailable');
      return reply.code(503).send({ message: 'Progress tracker unavailable.' });
    }
  });
}
