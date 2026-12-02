import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { Type } from 'typebox';
import { EventError } from './service.js';
import type { createEventsService } from './service.js';
import { IdentityError, MfaRequiredError } from '../identity/service.js';
import type { WorkspaceActor } from '../identity/access.js';
import { sendMfaChallenge } from '../identity/routes.js';
import { messageError, unauthorizedError, withBearerChallenge } from '../../platform/http-schema.js';

export interface EventRoutes {
  service: ReturnType<typeof createEventsService>;
  businessActor(request: FastifyRequest, reply: FastifyReply): Promise<WorkspaceActor>;
  acrValues?: string;
}

const uuid = Type.String({ format: 'uuid' });
const fields = {
  title: Type.String({ minLength: 1, maxLength: 300 }),
  summary: Type.String({ maxLength: 2000 }),
  startsAt: Type.String({ maxLength: 32 }),
  endsAt: Type.String({ maxLength: 32 }),
  timeZone: Type.String({ maxLength: 100 }),
};
const event = Type.Object({
  id: uuid, organisationId: uuid, ...fields,
  status: Type.Enum(['draft', 'published']), revision: Type.Integer(),
});
const path = Type.Object({ id: uuid });
const secure = { security: [{ bearerAuth: [] }] };
const errors = {
  badRequest: messageError,
  unauthorizedMfa: withBearerChallenge(unauthorizedError, true),
  forbidden: messageError,
  notFound: messageError,
  conflict: messageError,
  unavailable: messageError,
  internal: messageError,
};
const authErrors = { 401: errors.unauthorizedMfa, 503: errors.unavailable, 500: errors.internal };

export async function registerEventRoutes(instance: FastifyInstance, { service, businessActor, acrValues }: EventRoutes) {
  const app = instance.withTypeProvider<TypeBoxTypeProvider>();
  app.addHook('onRequest', async (_request, reply) => { reply.header('Cache-Control', 'no-store'); });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof MfaRequiredError) return sendMfaChallenge(reply, error, acrValues);
    if (error instanceof EventError || error instanceof IdentityError) return reply.code(error.status).send({ message: error.message });
    if (error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number' &&
        [400, 401, 403, 413, 415, 503].includes(error.statusCode)) {
      return reply.code(error.statusCode).send({ message: error instanceof Error ? error.message : 'Request failed.' });
    }
    request.log.error({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'Event request failed');
    return reply.code(500).send({ message: 'An internal error occurred.' });
  });

  app.post('/api/v1/organisations/:orgId/events', {
    schema: { ...secure, params: Type.Object({ orgId: uuid }), body: Type.Object(fields),
      response: { 201: event, 400: errors.badRequest, 403: errors.forbidden, 404: errors.notFound, 413: messageError, 415: messageError, ...authErrors },
      description: 'Create a draft event in a business workspace the caller can edit. Privileged memberships require an MFA-verified token.' },
  }, async (request, reply) => {
    const actor = await businessActor(request, reply);
    return reply.code(201).send(await service.create(request.params.orgId, actor, request.body));
  });

  app.get('/api/v1/events/:id', { schema: { ...secure, params: path,
    response: { 200: event, 400: errors.badRequest, 403: errors.forbidden, 404: errors.notFound, ...authErrors } } },
    async (request, reply) => service.get(request.params.id, await businessActor(request, reply)));

  app.patch('/api/v1/events/:id', {
    schema: {
      ...secure, params: path, body: Type.Intersect([
        Type.Partial(Type.Object(fields)),
        Type.Object({ revision: Type.Integer({ minimum: 1, maximum: 2147483647 }) }),
      ]), response: { 200: event, 400: errors.badRequest, 403: errors.forbidden, 404: errors.notFound, 409: errors.conflict, 413: messageError, 415: messageError, ...authErrors },
      description: 'Edit draft event fields using optimistic concurrency: supply the current revision. Changing any schedule field requires both times and the time zone. Returns 409 on a stale revision or non-draft status.' },
  }, async (request, reply) => {
    const actor = await businessActor(request, reply);
    const { revision, ...draft } = request.body;
    return service.edit(request.params.id, actor, revision, draft);
  });

  for (const [action, status] of [['publish', 'published'], ['unpublish', 'draft']] as const) {
    app.post('/api/v1/events/:id/' + action, {
      schema: { ...secure, params: path,
        response: { 200: event, 400: errors.badRequest, 403: errors.forbidden, 404: errors.notFound, 413: messageError, 415: messageError, ...authErrors },
        description: action === 'publish'
          ? 'Publish the event so it becomes visible to discovery. Publishing an already published event returns it unchanged.'
          : 'Withdraw the event from discovery. Unpublishing an already draft event returns it unchanged.' },
    }, async (request, reply) => service.publish(request.params.id, await businessActor(request, reply), status));
  }
}
