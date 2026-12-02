import { describe, expect, it, vi } from 'vitest';

import {
  InvitationGatewayPreflightError,
  readInvitationGatewayPreflightConfig,
  runInvitationGatewayPreflight,
} from '../../src/modules/identity/invitation-gateway-preflight.js';

const env = {
  INVITATION_GATEWAY_URL: 'https://gateway.example.test/mail/',
  INVITATION_GATEWAY_BEARER_TOKEN: 'synthetic-gateway-token',
  INVITATION_GATEWAY_PREFLIGHT_INVITATION_ID: '223e4567-e89b-42d3-a456-426614174000',
  INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN: '123e4567-e89b-42d3-a456-426614174000',
};
const BASE_URL = 'https://gateway.example.test/mail';
const submissionToken = env.INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN;
const ENDPOINT = `${BASE_URL}/v1/invitation-submissions/${submissionToken}`;

function acceptedPayload(overrides: Record<string, unknown> = {}) {
  return { status: 'accepted', submissionToken, ...overrides };
}

function configFor(overrides: NodeJS.ProcessEnv = {}) {
  return readInvitationGatewayPreflightConfig({ ...env, ...overrides });
}

function failureOf(promise: Promise<unknown>) {
  return promise.then(
    () => { throw new Error('Expected the preflight to fail.'); },
    (error: unknown) => error,
  );
}

describe('readInvitationGatewayPreflightConfig', () => {
  it('reuses and normalizes the gateway settings while keeping both fixture references', () => {
    const config = configFor({ INVITATION_GATEWAY_URL: 'https://GATEWAY.example.test/mail//' });

    expect(config.gateway.baseUrl.href).toBe(`${BASE_URL}/`);
    expect(config.gateway.bearerToken).toBe(env.INVITATION_GATEWAY_BEARER_TOKEN);
    expect(config.invitationId).toBe(env.INVITATION_GATEWAY_PREFLIGHT_INVITATION_ID);
    expect(config.submissionToken).toBe(submissionToken);
  });

  it.each([
    ['the gateway URL', { INVITATION_GATEWAY_URL: undefined }],
    ['the gateway bearer token', { INVITATION_GATEWAY_BEARER_TOKEN: undefined }],
    ['the invitation reference', { INVITATION_GATEWAY_PREFLIGHT_INVITATION_ID: undefined }],
    ['the submission reference', { INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN: undefined }],
    ['an unsafe gateway URL', { INVITATION_GATEWAY_URL: 'http://gateway.example.test/mail' }],
    ['an unsafe gateway bearer token', { INVITATION_GATEWAY_BEARER_TOKEN: 'has space' }],
    ['an uppercase invitation reference', { INVITATION_GATEWAY_PREFLIGHT_INVITATION_ID: '223E4567-E89B-42D3-A456-426614174000' }],
    ['an uppercase submission reference', { INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN: '123E4567-E89B-42D3-A456-426614174000' }],
    ['a braced submission reference', { INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN: `{${submissionToken}}` }],
    ['a URN submission reference', { INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN: `urn:uuid:${submissionToken}` }],
    ['a dashless submission reference', { INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN: submissionToken.replaceAll('-', '') }],
    ['a non-hex submission reference', { INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN: submissionToken.replace('123e', '123z') }],
    ['an empty submission reference', { INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN: '' }],
    ['a trailing-newline submission reference', { INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN: `${submissionToken}\n` }],
  ])('rejects %s with one fixed diagnostic', (_name, override) => {
    const error = (() => {
      try {
        configFor(override);
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();

    expect(error).toBeInstanceOf(InvitationGatewayPreflightError);
    expect((error as Error).message).toBe('Invitation gateway preflight configuration is missing or invalid.');
  });
});

describe('runInvitationGatewayPreflight', () => {
  it('performs exactly one authorized GET lookup for the exact accepted attempt', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(acceptedPayload()));

    await expect(runInvitationGatewayPreflight(configFor(), request)).resolves.toBeUndefined();

    expect(request).toHaveBeenCalledOnce();
    const [input, init] = request.mock.calls[0]!;
    expect(input).toBeInstanceOf(URL);
    expect((input as URL).href).toBe(ENDPOINT);
    expect(init?.method).toBe('GET');
    expect(init?.redirect).toBe('error');
    expect(init?.headers).toEqual({
      accept: 'application/json',
      authorization: `Bearer ${env.INVITATION_GATEWAY_BEARER_TOKEN}`,
    });
    expect(init).not.toHaveProperty('body');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ['a different accepted reference', () => Response.json(acceptedPayload({ submissionToken: '323e4567-e89b-42d3-a456-426614174000' }))],
    ['a pending status', () => Response.json(acceptedPayload({ status: 'pending' }))],
    ['an extra response field', () => Response.json(acceptedPayload({ providerRef: 'provider-detail' }))],
    ['a non-object response', () => Response.json('accepted')],
    ['a null response', () => Response.json(null)],
    ['a malformed JSON response', () => new Response('provider secret detail', { status: 200 })],
    ['a rejecting HTTP status', () => Response.json(acceptedPayload(), { status: 500 })],
    ['a redirecting HTTP status', () => Response.json(acceptedPayload(), { status: 302 })],
  ])('fails fixedly for %s without a second read', async (_name, response) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(response());

    const error = await failureOf(runInvitationGatewayPreflight(configFor(), request));

    expect(error).toBeInstanceOf(InvitationGatewayPreflightError);
    expect((error as Error).message).toBe(
      'Invitation gateway preflight did not observe a definitive accepted attempt.',
    );
    expect((error as Error).message).not.toContain(submissionToken);
    expect((error as Error).message).not.toContain(env.INVITATION_GATEWAY_BEARER_TOKEN);
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[1]?.method).toBe('GET');
  });

  it('fails fixedly on a transport error without retrying', async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue(
      new TypeError('fetch failed with synthetic-gateway-token for 123e4567-e89b-42d3-a456-426614174000'),
    );

    const error = await failureOf(runInvitationGatewayPreflight(configFor(), request));

    expect(error).toBeInstanceOf(InvitationGatewayPreflightError);
    expect((error as Error).message).toBe(
      'Invitation gateway preflight did not observe a definitive accepted attempt.',
    );
    expect((error as Error).message).not.toContain(env.INVITATION_GATEWAY_BEARER_TOKEN);
    expect((error as Error).message).not.toContain(submissionToken);
    expect(request).toHaveBeenCalledOnce();
  });
});
