import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import type { TSchema } from 'typebox';
import type { searchPublicDocuments } from './public-search.js';

export interface DiscoveryRoutes {
  search: (query: string, kind?: 'event' | 'listing') => ReturnType<typeof searchPublicDocuments>;
}

const kind = Type.Enum(['event', 'listing'], {
  description: 'A public document kind: an event or a listing.',
});
const error = Type.Object({ message: Type.String() });
const cacheControl = {
  'Cache-Control': {
    type: 'string',
    description: 'Every response on this route is sent with Cache-Control: no-store and must not be stored by caches.',
  },
};

// `headers` and `x-response-description` are documentation-only keys consumed by
// @fastify/swagger; the runtime serializer ignores them, so validation, payloads
// and serialization are unchanged.
const documented = <T extends TSchema>(schema: T, responseDescription: string) => ({
  ...schema,
  headers: cacheControl,
  'x-response-description': responseDescription,
});

const searchItem = Type.Object({
  id: Type.String({ format: 'uuid', description: 'Public document identifier.' }),
  kind,
  title: Type.String({ description: 'Public title.' }),
  summary: Type.Union([Type.String(), Type.Null()], {
    description: 'Public summary text, or null when the document has no public summary.',
  }),
}, { description: 'One bounded public search result; only public fields are exposed.' });

export async function registerDiscoveryRoutes(app: FastifyInstance, options: DiscoveryRoutes) {
  app.withTypeProvider<TypeBoxTypeProvider>().get('/api/v1/search', {
    schema: {
      description: 'Search public events and listings. No bearer authentication or request body is required.',
      querystring: Type.Object({
        q: Type.String({
          minLength: 1, maxLength: 120, pattern: '\\S',
          description: 'Required free-text search query of 1-120 characters containing at least one non-whitespace character; surrounding whitespace is ignored.',
        }),
        kind: Type.Optional(kind),
      }),
      response: {
        200: documented(Type.Object({
          items: Type.Array(searchItem, {
            maxItems: 25,
            description: 'Matching public documents ordered by relevance, capped at 25 results.',
          }),
        }, { description: 'Bounded public search results.' }), 'Up to 25 matching public documents.'),
        400: documented(error, 'Invalid search query: q is missing, blank, longer than 120 characters, or kind is not event or listing.'),
        503: documented(error, 'The search dependency is unavailable; the body carries no internal detail.'),
      },
    },
    onRequest: async (_request, reply) => { reply.header('Cache-Control', 'no-store'); },
  }, async (request, reply) => {
    try {
      return reply.code(200).send({ items: await options.search(request.query.q, request.query.kind) });
    } catch {
      request.log.error('Public search query failed.');
      return reply.code(503).send({ message: 'Search unavailable.' });
    }
  });
}
