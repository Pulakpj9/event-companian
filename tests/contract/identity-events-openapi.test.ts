import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/platform/http.js';
import type { EventRoutes } from '../../src/modules/events/routes.js';
import type { IdentityRoutes } from '../../src/modules/identity/routes.js';
import { MfaRequiredError } from '../../src/modules/identity/service.js';
import { EventError } from '../../src/modules/events/service.js';
import type { IdentityClaims } from '../../src/modules/identity/tokens.js';

const userId = '11111111-1111-4111-8111-111111111111';
const orgId = '22222222-2222-4222-8222-222222222222';
const invitationId = '33333333-3333-4333-8333-333333333333';
const eventId = '44444444-4444-4444-8444-444444444444';

const claims: IdentityClaims = {
  issuer: 'https://issuer.example', subject: 'subject-1', clientId: 'b2b-client',
  verifiedEmail: 'member@example.com', mfaVerified: false,
};

function identityRoutes(overrides: Record<string, unknown> = {}, acrValues?: string): IdentityRoutes {
  const service = {
    personal: {
      profile: vi.fn(async () => ({ displayName: null, locale: null, timeZone: null })),
      updateProfile: vi.fn(async () => ({ displayName: null, locale: null, timeZone: null })),
      privacy: vi.fn(async () => ({ noticeVersion: 'marketing-v1', marketing: [] })),
      setMarketingConsent: vi.fn(async () => ({ channel: 'email', granted: true, updatedAt: '2026-11-21T00:00:00.000Z' })),
    },
    privacyRequests: {
      listOpen: vi.fn(async () => ({ items: [] })),
      submit: vi.fn(async () => ({ id: userId, kind: 'export', status: 'pending_review', requestedAt: '2026-11-21T00:00:00.000Z', cancelledAt: null })),
      get: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
    },
    requireOrganisationPermission: vi.fn(async () => {}),
    principal: vi.fn(async () => userId),
    createOrganisation: vi.fn(async () => ({ id: orgId, name: 'Org' })),
    organisations: vi.fn(async () => ({ items: [], nextCursor: null })),
    listTeam: vi.fn(async () => ({ items: [], nextCursor: null })),
    invite: vi.fn(async () => ({ id: invitationId, token: 't'.repeat(43), expiresAt: '2026-11-23T00:00:00.000Z' })),
    listInvitations: vi.fn(async () => ({ items: [], nextCursor: null })),
    revokeInvitation: vi.fn(async () => {}),
    accept: vi.fn(async () => ({ id: orgId })),
    changeAccess: vi.fn(async () => {}),
    ...overrides,
  };
  return {
    service: service as unknown as IdentityRoutes['service'],
    verifyToken: vi.fn(async () => claims),
    b2b: new Set(['b2b-client']),
    acrValues,
  };
}

function eventRoutes(overrides: Record<string, unknown> = {}, acrValues?: string): EventRoutes {
  const service = {
    create: vi.fn(async () => ({
      id: eventId, organisationId: orgId, title: 'Event', summary: '',
      startsAt: '2026-12-01T10:00:00.000Z', endsAt: '2026-12-01T12:00:00.000Z',
      timeZone: 'UTC', status: 'draft', revision: 1,
    })),
    get: vi.fn(async () => ({
      id: eventId, organisationId: orgId, title: 'Event', summary: '',
      startsAt: '2026-12-01T10:00:00.000Z', endsAt: '2026-12-01T12:00:00.000Z',
      timeZone: 'UTC', status: 'draft', revision: 1,
    })),
    edit: vi.fn(async () => ({
      id: eventId, organisationId: orgId, title: 'Event', summary: '',
      startsAt: '2026-12-01T10:00:00.000Z', endsAt: '2026-12-01T12:00:00.000Z',
      timeZone: 'UTC', status: 'draft', revision: 2,
    })),
    publish: vi.fn(async () => ({
      id: eventId, organisationId: orgId, title: 'Event', summary: '',
      startsAt: '2026-12-01T10:00:00.000Z', endsAt: '2026-12-01T12:00:00.000Z',
      timeZone: 'UTC', status: 'published', revision: 2,
    })),
    ...overrides,
  };
  return {
    service: service as unknown as EventRoutes['service'],
    businessActor: async (_request, reply) => {
      const token = /^Bearer ([A-Za-z0-9._-]{1,8192})$/i.exec(_request.headers.authorization ?? '')?.[1];
      if (!token) {
        reply.header('WWW-Authenticate', 'Bearer');
        throw Object.assign(new Error('Valid access token required.'), { statusCode: 401 });
      }
      return { userId, mfaVerified: false };
    },
    acrValues,
  };
}

function auth() {
  return { authorization: 'Bearer good-token' };
}

it('documents identity and event error contracts, challenges and empty responses', async () => {
  const app = await createApp(async () => {}, false, identityRoutes(), undefined, undefined, undefined, eventRoutes(), { docsEnabled: true });
  try {
    const openapi = await app.inject('/docs/json');
    expect(openapi.statusCode).toBe(200);
    const spec = openapi.json();
    const me = spec.paths['/api/v1/me'].get;
    expect(me.description).toContain('same issuer and subject');
    expect(me.description).toContain('can provision the principal');
    expect(me.responses['200'].content['application/json'].schema.properties.userId.format).toBe('uuid');
    expect(Object.keys(me.responses)).toEqual(expect.arrayContaining(['200', '401', '503', '500']));
    expect(me.responses['401'].headers['WWW-Authenticate'].schema.type).toBe('string');
    expect(me.responses['401'].content['application/json'].schema).not.toHaveProperty('anyOf');

    const createOrg = spec.paths['/api/v1/organisations'].post;
    expect(createOrg.responses['401'].headers['WWW-Authenticate'].schema.type).toBe('string');
    expect(JSON.stringify(createOrg.responses['401'].headers['WWW-Authenticate'])).toContain('acr_values');
    const mfaSchema = JSON.stringify(createOrg.responses['401'].content['application/json'].schema);
    expect(mfaSchema).toContain('MFA_REQUIRED');

    const members = spec.paths['/api/v1/organisations/{orgId}/members'].get;
    expect(members.description).toContain('team.manage');
    expect(members.description).toContain('Retry with an MFA-assured token');
    expect(members.responses['200'].content['application/json'].schema.properties.items.type).toBe('array');
    expect(members.responses['401'].headers['WWW-Authenticate'].schema.type).toBe('string');
    expect(JSON.stringify(members.responses['401'].content['application/json'].schema)).toContain('MFA_REQUIRED');

    const revoke = spec.paths['/api/v1/organisations/{orgId}/invitations/{invitationId}'].delete;
    expect(revoke.responses['204']).not.toHaveProperty('content');
    expect(revoke.responses['409']).toBeDefined();

    const invitePost = spec.paths['/api/v1/organisations/{orgId}/invitations'].post;
    expect(invitePost.description).toContain('encrypted delivery intent');
    expect(invitePost.description).toContain('separately deployed invitation worker');
    expect(invitePost.description).toContain('A 201 confirms invitation creation');
    expect(invitePost.description).toContain('Gateway acceptance and mailbox delivery are separate outcomes');
    expect(invitePost.description).toContain('The response contains no delivery status.');

    const patchEvent = spec.paths['/api/v1/events/{id}'].patch;
    expect(Object.keys(patchEvent.responses)).toEqual(expect.arrayContaining(['200', '400', '401', '403', '404', '409', '500', '503']));
    expect(JSON.stringify(patchEvent.responses['401'].content['application/json'].schema)).toContain('MFA_REQUIRED');

    const unpublish = spec.paths['/api/v1/events/{id}/unpublish'].post;
    expect(unpublish.responses).not.toHaveProperty('409');
    expect(Object.keys(unpublish.responses)).toEqual(expect.arrayContaining(['200', '400', '401', '403', '404', '413', '415', '500', '503']));

    const submitRequest = spec.paths['/api/v1/users/me/privacy/requests'].post;
    expect(submitRequest.description).toContain('A reviewed request is acknowledged and remains open.');
    expect(submitRequest.description).toContain('This endpoint does not perform export or deletion.');
    const cancelRequest = spec.paths['/api/v1/users/me/privacy/requests/{id}/cancel'].post;
    expect(Object.keys(cancelRequest.responses)).toEqual(expect.arrayContaining(['200', '400', '401', '404', '413', '415', '500', '503']));
    expect(spec.paths['/api/v1/users/me/privacy/requests/{id}'].get.responses).not.toHaveProperty('413');
  } finally {
    await app.close();
  }
});

it('returns a plain bearer challenge for a missing token and an MFA challenge body when required', async () => {
  const identity = identityRoutes({
    createOrganisation: vi.fn(async () => { throw new MfaRequiredError(); }),
  });
  const app = await createApp(async () => {}, false, identity, undefined, undefined, undefined,
    eventRoutes({ create: vi.fn(async () => { throw new MfaRequiredError(); }) }));
  try {
    const missing = await app.inject('/api/v1/organisations');
    expect(missing.statusCode).toBe(401);
    expect(missing.headers['www-authenticate']).toBe('Bearer');
    expect(missing.json()).toEqual({ message: 'Valid access token required.' });

    const mfa = await app.inject({
      method: 'POST', url: '/api/v1/organisations', headers: auth(),
      payload: { name: 'Org' },
    });
    expect(mfa.statusCode).toBe(401);
    expect(mfa.headers['www-authenticate']).toBe('Bearer error="insufficient_user_authentication"');
    expect(mfa.json()).toEqual({
      code: 'MFA_REQUIRED',
      message: 'Multi-factor authentication is required for this operation.',
    });

    const eventMfa = await app.inject({
      method: 'POST', url: `/api/v1/organisations/${orgId}/events`, headers: auth(),
      payload: { title: 'E', summary: '', startsAt: '2026-12-01T10:00', endsAt: '2026-12-01T12:00', timeZone: 'UTC' },
    });
    expect(eventMfa.statusCode).toBe(401);
    expect(eventMfa.headers['www-authenticate']).toBe('Bearer error="insufficient_user_authentication"');
    expect(eventMfa.json()).toEqual({
      code: 'MFA_REQUIRED',
      message: 'Multi-factor authentication is required for this operation.',
    });
  } finally {
    await app.close();
  }
});

it('appends the configured acr_values hint to MFA challenges on identity and event routes', async () => {
  const identity = identityRoutes({
    createOrganisation: vi.fn(async () => { throw new MfaRequiredError(); }),
  }, 'urn:example:mfa');
  const events = eventRoutes({
    create: vi.fn(async () => { throw new MfaRequiredError(); }),
  }, 'urn:example:mfa');
  const app = await createApp(async () => {}, false, identity, undefined, undefined, undefined, events);
  try {
    const missing = await app.inject('/api/v1/organisations');
    expect(missing.statusCode).toBe(401);
    expect(missing.headers['www-authenticate']).toBe('Bearer');

    const mfa = await app.inject({
      method: 'POST', url: '/api/v1/organisations', headers: auth(),
      payload: { name: 'Org' },
    });
    expect(mfa.statusCode).toBe(401);
    expect(mfa.headers['www-authenticate']).toBe(
      'Bearer error="insufficient_user_authentication", acr_values="urn:example:mfa"');
    expect(mfa.json().code).toBe('MFA_REQUIRED');

    const eventMfa = await app.inject({
      method: 'POST', url: `/api/v1/organisations/${orgId}/events`, headers: auth(),
      payload: { title: 'E', summary: '', startsAt: '2026-12-01T10:00', endsAt: '2026-12-01T12:00', timeZone: 'UTC' },
    });
    expect(eventMfa.statusCode).toBe(401);
    expect(eventMfa.headers['www-authenticate']).toBe(
      'Bearer error="insufficient_user_authentication", acr_values="urn:example:mfa"');
    expect(eventMfa.json().code).toBe('MFA_REQUIRED');
  } finally {
    await app.close();
  }
});

it('escapes quote and backslash characters in the acr_values hint', async () => {
  const identity = identityRoutes({
    createOrganisation: vi.fn(async () => { throw new MfaRequiredError(); }),
  }, 'acr"with\\slash');
  const app = await createApp(async () => {}, false, identity);
  try {
    const mfa = await app.inject({
      method: 'POST', url: '/api/v1/organisations', headers: auth(),
      payload: { name: 'Org' },
    });
    expect(mfa.statusCode).toBe(401);
    expect(mfa.headers['www-authenticate']).toBe(
      'Bearer error="insufficient_user_authentication", acr_values="acr\\"with\\\\slash"');
  } finally {
    await app.close();
  }
});

it('keeps 204 responses bodyless and surfaces event domain errors', async () => {
  const identity = identityRoutes();
  const events = eventRoutes({
    edit: vi.fn(async () => { throw new EventError(409, 'Draft or revision conflict.'); }),
  });
  const app = await createApp(async () => {}, false, identity, undefined, undefined, undefined, events);
  try {
    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/v1/organisations/${orgId}/invitations/${invitationId}`,
      headers: auth(),
    });
    expect(revoked.statusCode).toBe(204);
    expect(revoked.body).toBe('');

    const memberRemoved = await app.inject({
      method: 'DELETE',
      url: `/api/v1/organisations/${orgId}/members/${userId}`,
      headers: auth(),
    });
    expect(memberRemoved.statusCode).toBe(204);
    expect(memberRemoved.body).toBe('');

    const conflict = await app.inject({
      method: 'PATCH', url: `/api/v1/events/${eventId}`, headers: auth(),
      payload: { revision: 1, title: 'New' },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({ message: 'Draft or revision conflict.' });
  } finally {
    await app.close();
  }
});
