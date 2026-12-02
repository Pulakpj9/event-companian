import { randomUUID } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import {
  createInvitationGateway,
  readInvitationGatewayConfig,
} from '../../src/modules/identity/invitation-delivery-gateway.js';

const ENV = {
  INVITATION_GATEWAY_URL: 'https://gateway.example.test/mail/',
  INVITATION_GATEWAY_BEARER_TOKEN: 'synthetic-gateway-token',
};
const BASE_URL = 'https://gateway.example.test/mail';
const submissionToken = '123e4567-e89b-42d3-a456-426614174000';
const invitationId = '223e4567-e89b-42d3-a456-426614174000';
const expiresAt = new Date('2026-12-01T12:34:56.789Z');
const email = 'invitee@example.test';
const invitationToken = 'synthetic-invitation-token';

function acceptedPayload(overrides: Record<string, unknown> = {}) {
  return { submissionToken, status: 'accepted', ...overrides };
}

function gatewayFor(request: typeof fetch) {
  return createInvitationGateway(readInvitationGatewayConfig(ENV), request);
}

describe('readInvitationGatewayConfig', () => {
  it('requires both gateway settings', () => {
    expect(() => readInvitationGatewayConfig({ INVITATION_GATEWAY_BEARER_TOKEN: ENV.INVITATION_GATEWAY_BEARER_TOKEN }))
      .toThrow('INVITATION_GATEWAY_URL');
    expect(() => readInvitationGatewayConfig({ INVITATION_GATEWAY_URL: ENV.INVITATION_GATEWAY_URL }))
      .toThrow('INVITATION_GATEWAY_BEARER_TOKEN');
    expect(() => readInvitationGatewayConfig({})).toThrow('INVITATION_GATEWAY_URL');
  });

  it('normalizes an HTTPS base URL with an optional path prefix', () => {
    const config = readInvitationGatewayConfig({
      ...ENV,
      INVITATION_GATEWAY_URL: 'https://GATEWAY.example.test/mail//',
    });
    expect(config.baseUrl.href).toBe(`${BASE_URL}/`);
    expect(config.bearerToken).toBe(ENV.INVITATION_GATEWAY_BEARER_TOKEN);
  });

  it.each([
    'http://gateway.example.test',
    'ftp://gateway.example.test',
    'not a url',
    'https://user:pass@gateway.example.test',
    'https://user@gateway.example.test',
    'https://@gateway.example.test',
    'https://gateway.example.test?',
    'https://gateway.example.test#',
    'https://gateway.example.test/mail?tenant=one',
    'https://gateway.example.test/mail#fragment',
    ' https://gateway.example.test',
    'https://gateway.example.test/\t',
  ])('rejects unsafe gateway URL %j', (url) => {
    expect(() => readInvitationGatewayConfig({ ...ENV, INVITATION_GATEWAY_URL: url }))
      .toThrow('INVITATION_GATEWAY_URL');
  });

  it.each([
    '',
    'token with space',
    'token\tvalue',
    'Bearer synthetic-gateway-token',
    'has=middle',
    'x'.repeat(4097),
  ])('rejects invalid bearer token %j', (bearerToken) => {
    expect(() => readInvitationGatewayConfig({ ...ENV, INVITATION_GATEWAY_BEARER_TOKEN: bearerToken }))
      .toThrow('INVITATION_GATEWAY_BEARER_TOKEN');
  });

  it('accepts the bounded bearer token syntax', () => {
    expect(readInvitationGatewayConfig({
      ...ENV,
      INVITATION_GATEWAY_BEARER_TOKEN: `eyJhbGciOi.eyJzdWIiOi.c2ln_${'a'.repeat(100)}=`,
    }).bearerToken).toContain('eyJhbGciOi');
    expect(readInvitationGatewayConfig({
      ...ENV,
      INVITATION_GATEWAY_BEARER_TOKEN: 'a'.repeat(4096),
    }).bearerToken).toHaveLength(4096);
  });
});

describe('invitation delivery gateway', () => {
  it('posts the exact attempt with allowlisted headers, body fields, and idempotency key', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(acceptedPayload()));
    const controller = new AbortController();
    const gateway = gatewayFor(request);

    await expect(gateway.submit({
      invitationId,
      submissionToken,
      email,
      token: invitationToken,
      expiresAt,
      signal: controller.signal,
    })).resolves.toBe('accepted');

    expect(request).toHaveBeenCalledOnce();
    const [input, init] = request.mock.calls[0]!;
    expect(input).toBeInstanceOf(URL);
    expect((input as URL).href).toBe(`${BASE_URL}/v1/invitation-submissions/${submissionToken}`);
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    expect(init?.headers).toEqual({
      accept: 'application/json',
      authorization: `Bearer ${ENV.INVITATION_GATEWAY_BEARER_TOKEN}`,
      'content-type': 'application/json',
      'idempotency-key': submissionToken,
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      invitationId,
      email,
      token: invitationToken,
      expiresAt: expiresAt.toISOString(),
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal).not.toBe(controller.signal);
  });

  it('looks up the exact attempt with GET and no body', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(acceptedPayload()));
    const gateway = gatewayFor(request);

    await expect(gateway.lookup({ invitationId, submissionToken, signal: new AbortController().signal }))
      .resolves.toBe('accepted');

    const [input, init] = request.mock.calls[0]!;
    expect((input as URL).href).toBe(`${BASE_URL}/v1/invitation-submissions/${submissionToken}`);
    expect(init?.method).toBe('GET');
    expect(init).not.toHaveProperty('body');
    expect(init?.headers).toEqual({
      accept: 'application/json',
      authorization: `Bearer ${ENV.INVITATION_GATEWAY_BEARER_TOKEN}`,
    });
  });

  it.each([
    ['a mismatched submission token', { submissionToken: randomUUID(), status: 'accepted' }],
    ['a non-accepted status', { submissionToken, status: 'pending' }],
    ['an extra response field', { submissionToken, status: 'accepted', providerRef: 'provider-detail' }],
    ['a missing submission token', { status: 'accepted' }],
    ['a missing status', { submissionToken }],
    ['a non-object response', 'accepted'],
    ['an array response', [acceptedPayload()]],
    ['a null response', null],
  ])('returns unknown for %s', async (_name, payload) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload));
    const gateway = gatewayFor(request);

    await expect(gateway.lookup({ invitationId, submissionToken, signal: new AbortController().signal }))
      .resolves.toBe('unknown');
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([301, 302, 400, 500])('returns unknown for HTTP status %s', async (status) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(acceptedPayload(), { status }));
    const gateway = gatewayFor(request);

    await expect(gateway.lookup({ invitationId, submissionToken, signal: new AbortController().signal }))
      .resolves.toBe('unknown');
  });

  it('returns unknown for malformed JSON without exposing response details', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('provider secret detail', { status: 200 }),
    );
    const gateway = gatewayFor(request);

    await expect(gateway.lookup({ invitationId, submissionToken, signal: new AbortController().signal }))
      .resolves.toBe('unknown');
  });

  it('returns unknown for transport and redirect failures', async () => {
    for (const failure of [
      new TypeError('fetch failed after redirect to https://attacker.example.test'),
      new Error('connect ECONNREFUSED with bearer synthetic-gateway-token'),
    ]) {
      const request = vi.fn<typeof fetch>().mockRejectedValue(failure);
      const gateway = gatewayFor(request);
      await expect(gateway.lookup({ invitationId, submissionToken, signal: new AbortController().signal }))
        .resolves.toBe('unknown');
    }
  });

  it('bounds response bodies and cancels oversized streams', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024 + 1));
      },
      cancel,
    });
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const gateway = gatewayFor(request);

    await expect(gateway.lookup({ invitationId, submissionToken, signal: new AbortController().signal }))
      .resolves.toBe('unknown');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('returns unknown without fetching when the caller signal is already aborted', async () => {
    const caller = new AbortController();
    caller.abort();
    const request = vi.fn<typeof fetch>();
    const gateway = gatewayFor(request);

    await expect(gateway.lookup({ invitationId, submissionToken, signal: caller.signal }))
      .resolves.toBe('unknown');
    expect(request).not.toHaveBeenCalled();
  });

  it('honors caller cancellation through the combined request signal', async () => {
    const caller = new AbortController();
    let observed: AbortSignal | null | undefined;
    const request = vi.fn<typeof fetch>((_input, init) => {
      observed = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        }, { once: true });
      });
    });
    const gateway = gatewayFor(request);

    const pending = gateway.lookup({ invitationId, submissionToken, signal: caller.signal });
    caller.abort();

    await expect(pending).resolves.toBe('unknown');
    expect(observed).toBeInstanceOf(AbortSignal);
    expect(observed).not.toBe(caller.signal);
  });

  it.each([
    'not-a-uuid',
    submissionToken.toUpperCase(),
    `{${submissionToken}}`,
    `urn:uuid:${submissionToken}`,
    `${submissionToken}/../escape`,
    '',
  ])('rejects non-canonical attempt reference %j before fetching', async (badToken) => {
    const request = vi.fn<typeof fetch>();
    const gateway = gatewayFor(request);

    await expect(gateway.lookup({ invitationId, submissionToken: badToken, signal: new AbortController().signal }))
      .rejects.toThrow('canonical UUID');
    expect(request).not.toHaveBeenCalled();
  });
});
