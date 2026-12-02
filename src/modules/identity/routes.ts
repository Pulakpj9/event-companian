import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { Type } from 'typebox';
import { permissions, roles } from './access.js';
import { marketingChannels, PersonalSettingsError } from './personal-settings.js';
import { privacyRequestKinds, privacyRequestStatuses } from './privacy-requests.js';
import { IdentityError, MfaRequiredError } from './service.js';
import type { createIdentityService } from './service.js';
import type { IdentityClaims } from './tokens.js';
import { emptyBody, messageError, unauthorizedError, withBearerChallenge } from '../../platform/http-schema.js';

export interface IdentityRoutes {
  service: ReturnType<typeof createIdentityService>;
  verifyToken(token: string): Promise<IdentityClaims>;
  b2b: ReadonlySet<string>;
  acrValues?: string;
}

function escapeQuotedString(value: string) {
  return value.replace(/["\\]/g, char => `\\${char}`);
}

export function sendMfaChallenge(reply: FastifyReply, error: MfaRequiredError, acrValues?: string) {
  const acrHint = acrValues ? `, acr_values="${escapeQuotedString(acrValues)}"` : '';
  return reply.header('WWW-Authenticate', `Bearer error="insufficient_user_authentication"${acrHint}`)
    .code(401).send({ code: 'MFA_REQUIRED', message: error.message });
}

export function createRequestActor({ service, verifyToken, b2b }: IdentityRoutes) {
  return async function actor(request: FastifyRequest, reply: FastifyReply, business: boolean) {
    const token = /^Bearer ([A-Za-z0-9._-]{1,8192})$/i.exec(request.headers.authorization ?? '')?.[1];
    let claims;
    if (token) {
      try { claims = await verifyToken(token); } catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : undefined;
        if (error instanceof TypeError || code === 'ERR_JWKS_TIMEOUT' || code === 'ERR_JOSE_GENERIC') {
          throw Object.assign(new Error('Identity provider unavailable.'), { statusCode: 503 });
        }
      }
    }
    if (!claims) {
      reply.header('WWW-Authenticate', 'Bearer');
      throw Object.assign(new Error('Valid access token required.'), { statusCode: 401 });
    }
    if (business && !b2b.has(claims.clientId)) throw new IdentityError(403, 'Business client required.');
    return { userId: await service.principal(claims), mfaVerified: claims.mfaVerified, claims };
  };
}

const profile = Type.Object({
  displayName: Type.Union([Type.String({ minLength: 1, maxLength: 120 }), Type.Null()]),
  locale: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
  timeZone: Type.Union([Type.String({ minLength: 1, maxLength: 100 }), Type.Null()]),
});
const channel = Type.Enum(marketingChannels);
const consent = Type.Object({
  channel, granted: Type.Boolean(), updatedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
});
const uuid = Type.String({ format: 'uuid' });
const requestKind = Type.Enum(privacyRequestKinds);
const privacyRequest = Type.Object({
  id: uuid, kind: requestKind, status: Type.Enum(privacyRequestStatuses),
  requestedAt: Type.String({ format: 'date-time' }),
  cancelledAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
});
const organisation = Type.Object({ id: uuid, name: Type.String() });
const role = Type.Enum(roles);
const permission = Type.Enum(permissions);
const accessFields = {
  roles: Type.Array(role, { uniqueItems: true, maxItems: roles.length }),
  permissions: Type.Array(permission, { uniqueItems: true, maxItems: permissions.length }),
};
const access = Type.Object(accessFields, { additionalProperties: false });
const invite = Type.Object({ ...accessFields, email: Type.String({ maxLength: 254, pattern: '^[^\\s@]+@[^\\s@]+$' }) },
  { additionalProperties: false });
const cursor = Type.Object({ after: Type.Optional(uuid) });
const orgParams = Type.Object({ orgId: uuid });
const invitationParams = Type.Object({ orgId: uuid, invitationId: uuid });
const memberParams = Type.Object({ orgId: uuid, userId: uuid });
const page = <T extends ReturnType<typeof Type.Object>>(item: T) => Type.Object({
  items: Type.Array(item), nextCursor: Type.Union([uuid, Type.Null()]),
});

export async function registerIdentityRoutes(instance: FastifyInstance, { service, verifyToken, b2b, acrValues }: IdentityRoutes) {
  const app = instance.withTypeProvider<TypeBoxTypeProvider>();
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof PersonalSettingsError) return reply.code(400).send({ message: error.message });
    if (error instanceof MfaRequiredError) return sendMfaChallenge(reply, error, acrValues);
    if (error instanceof IdentityError) return reply.code(error.status).send({ message: error.message });
    if (typeof error === 'object' && error !== null && 'statusCode' in error &&
      typeof error.statusCode === 'number' && [400, 401, 403, 413, 415, 503].includes(error.statusCode)) {
      return reply.code(error.statusCode).send({ message: error instanceof Error ? error.message : 'Request failed.' });
    }
    request.log.error({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'Identity request failed');
    return reply.code(500).send({ message: 'An internal error occurred.' });
  });
  app.addHook('onRequest', async (_request, reply) => { reply.header('Cache-Control', 'no-store'); });

  const actor = createRequestActor({ service, verifyToken, b2b });
  const secure = { security: [{ bearerAuth: [] }] };
  const errors = {
    badRequest: messageError,
    unauthorized: withBearerChallenge(messageError),
    unauthorizedMfa: withBearerChallenge(unauthorizedError, true),
    forbidden: messageError,
    notFound: messageError,
    conflict: messageError,
    unavailable: messageError,
    internal: messageError,
  };
  const authOnly = { 401: errors.unauthorized, 503: errors.unavailable, 500: errors.internal };
  const authMfa = { 401: errors.unauthorizedMfa, 503: errors.unavailable, 500: errors.internal };
  app.get('/api/v1/me', {
    schema: { ...secure,
      description: 'Resolve a B2C or B2B bearer access token to a principal user ID. Tokens with the same issuer and subject resolve to the same ID across client registrations. The first successful request can provision the principal. MFA is optional.',
      response: { 200: Type.Object({ userId: uuid }), ...authOnly },
    },
  }, async (request, reply) => {
    const { userId } = await actor(request, reply, false);
    return { userId };
  });
  app.get('/api/v1/users/me/profile', { schema: { ...secure, response: { 200: profile, ...authOnly } } }, async (request, reply) =>
    service.personal.profile((await actor(request, reply, false)).userId));
  app.patch('/api/v1/users/me/profile', {
    schema: { ...secure, body: Type.Partial(profile), response: { 200: profile, 400: errors.badRequest, 413: messageError, 415: messageError, ...authOnly },
      description: 'Update or clear personal display name, locale and time zone. Empty display names are rejected; null clears a field.' },
  }, async (request, reply) => service.personal.updateProfile((await actor(request, reply, false)).userId, request.body));
  app.get('/api/v1/users/me/privacy', {
    schema: { ...secure, response: { 200: Type.Object({ noticeVersion: Type.String(), marketing: Type.Array(consent) }), ...authOnly } },
  }, async (request, reply) => service.personal.privacy((await actor(request, reply, false)).userId));
  app.put('/api/v1/users/me/privacy/marketing/:channel', {
    preValidation: async (request) => {
      if (typeof request.body?.granted !== 'boolean') {
        throw new PersonalSettingsError('Supply an explicit true or false consent decision.');
      }
    },
    schema: {
      ...secure, params: Type.Object({ channel }),
      body: Type.Object({ granted: Type.Boolean(), noticeVersion: Type.Optional(Type.String({ maxLength: 64 })) }),
      response: { 200: consent, 400: errors.badRequest, 413: messageError, 415: messageError, ...authOnly },
      description: 'Grant or withdraw marketing consent for one channel. Opting in requires the current noticeVersion; each changed decision appends a consent row, and an identical retry returns the current decision without appending another.',
    },
  }, async (request, reply) => {
    const { userId, claims } = await actor(request, reply, false);
    return service.personal.setMarketingConsent(userId, claims.clientId, request.params.channel,
      request.body.granted, request.body.noticeVersion);
  });
  const privacyPath = '/api/v1/users/me/privacy/requests';
  app.get(privacyPath, {
    schema: { ...secure, response: { 200: Type.Object({ items: Type.Array(privacyRequest) }), ...authOnly } },
  }, async (request, reply) => service.privacyRequests.listOpen((await actor(request, reply, false)).userId));
  app.post(privacyPath, {
    schema: { ...secure, body: Type.Object({ kind: requestKind }),
      response: { 200: privacyRequest, 400: errors.badRequest, 413: messageError, 415: messageError, ...authOnly },
      description: 'Submit an export or deletion request for operator review. Returns the existing open request of the same kind instead of creating a duplicate. A reviewed request is acknowledged and remains open. This endpoint does not perform export or deletion.' },
  }, async (request, reply) => {
    const { userId, claims } = await actor(request, reply, false);
    return service.privacyRequests.submit(userId, claims.clientId, request.body.kind);
  });
  const requestSchema = { ...secure, params: Type.Object({ id: uuid }), response: { 200: privacyRequest, 400: errors.badRequest, 404: errors.notFound, ...authOnly } };
  const cancelSchema = { ...requestSchema,
    response: { ...requestSchema.response, 413: messageError, 415: messageError },
    description: 'Cancel your open privacy request, including after review. Repeated cancellation returns the same cancelled result.' };
  app.get(privacyPath + '/:id', { schema: requestSchema }, async (request, reply) => {
    const { userId } = await actor(request, reply, false);
    const result = await service.privacyRequests.get(userId, request.params.id);
    if (!result) throw new IdentityError(404, 'Privacy request unavailable.');
    return result;
  });
  app.post(privacyPath + '/:id/cancel', { schema: cancelSchema }, async (request, reply) => {
    const { userId } = await actor(request, reply, false);
    const result = await service.privacyRequests.cancel(userId, request.params.id);
    if (!result) throw new IdentityError(404, 'Privacy request unavailable.');
    return result;
  });
  app.get('/api/v1/organisations', { schema: { ...secure, querystring: cursor, response: {
    200: page(Type.Object({ ...organisation.properties, owner: Type.Boolean(), permissions: Type.Array(permission) })),
    400: errors.badRequest, 403: errors.forbidden, ...authOnly,
  } } }, async (request, reply) => {
    const { userId } = await actor(request, reply, true);
    return service.organisations(userId, request.query.after);
  });
  app.post('/api/v1/organisations', {
    schema: { ...secure, body: Type.Object({
      name: Type.String({ minLength: 1, maxLength: 120, pattern: '\\S' }),
    }, { additionalProperties: false }), response: {
      201: organisation, 400: errors.badRequest, 403: errors.forbidden, 413: messageError, 415: messageError, ...authMfa,
    }, description: 'Create an organisation owned by the caller. Requires a B2B client token with MFA verification.' },
  }, async (request, reply) => {
    const caller = await actor(request, reply, true);
    return reply.code(201).send(await service.createOrganisation(caller, request.body.name.trim()));
  });
  app.get('/api/v1/organisations/:orgId/members', { schema: { ...secure, params: orgParams, querystring: cursor,
    description: 'List a page of workspace members. Requires a B2B access token and team.manage permission. A caller with permission and insufficient assurance receives MFA_REQUIRED and a Bearer challenge. Retry with an MFA-assured token to get the member page.',
    response: { 200: page(Type.Object({ userId: uuid, ...accessFields, owner: Type.Boolean(), active: Type.Boolean(),
      effectivePermissions: Type.Array(permission) })),
      400: errors.badRequest, 403: errors.forbidden, 404: errors.notFound, ...authMfa } },
  }, async (request, reply) => {
    const caller = await actor(request, reply, true);
    return service.listTeam(request.params.orgId, caller, request.query.after);
  });
  const invitationPath = '/api/v1/organisations/:orgId/invitations';
  app.get(invitationPath, { schema: { ...secure, params: orgParams, querystring: cursor,
    response: { 200: page(Type.Object({ id: uuid, ...invite.properties, expiresAt: Type.String({ format: 'date-time' }) })),
      400: errors.badRequest, 403: errors.forbidden, 404: errors.notFound, ...authMfa } },
  }, async (request, reply) => {
    const caller = await actor(request, reply, true);
    return service.listInvitations(request.params.orgId, caller, request.query.after);
  });
  app.delete(invitationPath + '/:invitationId', {
    schema: { ...secure, params: invitationParams, response: {
      204: emptyBody, 400: errors.badRequest, 403: errors.forbidden, 404: errors.notFound, 409: errors.conflict, 413: messageError, 415: messageError, ...authMfa },
      description: 'Revoke a pending invitation. Returns 204 for unknown, expired or already withdrawn invitations; 409 when the invitation was already accepted. Only owners can revoke privileged invitations.' },
  }, async (request, reply) => {
    const caller = await actor(request, reply, true);
    await service.revokeInvitation(request.params.orgId, caller, request.params.invitationId);
    return reply.code(204).send(null);
  });
  app.post(invitationPath, {
    schema: { ...secure, params: orgParams, body: invite,
      response: { 201: Type.Object({ id: uuid, token: Type.String(), expiresAt: Type.String({ format: 'date-time' }) }),
        400: errors.badRequest, 403: errors.forbidden, 404: errors.notFound, 413: messageError, 415: messageError, ...authMfa },
      description: 'Issue a one-time invitation token (valid 48 hours) for an email address with the given roles and permissions. Only owners can grant privileged access. When invitation delivery encryption is configured, the server also records an encrypted delivery intent in the same transaction. The separately deployed invitation worker can submit it asynchronously. A 201 confirms invitation creation. Gateway acceptance and mailbox delivery are separate outcomes. The response contains no delivery status.' },
  }, async (request, reply) => {
    const caller = await actor(request, reply, true);
    const { email, ...grants } = request.body;
    return reply.code(201).send(await service.invite(request.params.orgId, caller, email.toLowerCase(), grants));
  });
  app.post('/api/v1/invitations/accept', {
    schema: { ...secure, body: Type.Object({
      token: Type.String({ pattern: '^[A-Za-z0-9_-]{43}$' }),
    }, { additionalProperties: false }), response: {
      200: Type.Object({ id: uuid }), 400: errors.badRequest, 403: errors.forbidden, 404: errors.notFound, 409: errors.conflict, 413: messageError, 415: messageError, ...authMfa },
      description: 'Redeem a one-time invitation token. The caller must hold a verified email matching the invitation; privileged invitations require MFA.' },
  }, async (request, reply) => {
    const caller = await actor(request, reply, true);
    return service.accept(caller, caller.claims.verifiedEmail, request.body.token);
  });
  app.put('/api/v1/organisations/:orgId/members/:userId/access', {
    schema: { ...secure, params: memberParams, body: access, response: {
      204: emptyBody, 400: errors.badRequest, 403: errors.forbidden, 404: errors.notFound, 413: messageError, 415: messageError, ...authMfa },
      description: 'Replace a team member\'s roles and custom permissions. Owner and self access are protected; only owners can grant or revoke privileged access.' },
  }, async (request, reply) => {
    const caller = await actor(request, reply, true);
    await service.changeAccess(request.params.orgId, caller, request.params.userId, request.body);
    return reply.code(204).send(null);
  });
  app.delete('/api/v1/organisations/:orgId/members/:userId', {
    schema: { ...secure, params: memberParams, response: {
      204: emptyBody, 400: errors.badRequest, 403: errors.forbidden, 404: errors.notFound, 413: messageError, 415: messageError, ...authMfa },
      description: 'Deactivate a team member, clear their access grants and revoke their pending invitations.' },
  }, async (request, reply) => {
    const caller = await actor(request, reply, true);
    await service.changeAccess(request.params.orgId, caller, request.params.userId, null);
    return reply.code(204).send(null);
  });
}
