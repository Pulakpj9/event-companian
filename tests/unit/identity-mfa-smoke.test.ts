import { describe, expect, it, vi } from 'vitest';

import {
  IdentityMfaSmokeError,
  readIdentityMfaSmokeConfig,
  runIdentityMfaSmoke,
} from '../../src/modules/identity/mfa-smoke.js';

const env = {
  IDENTITY_SMOKE_API_URL: 'https://staging.example.test/foundation',
  IDENTITY_SMOKE_ORG_ID: '123e4567-e89b-42d3-a456-426614174000',
  IDENTITY_SMOKE_WEAK_TOKEN: 'weak.token-value',
  IDENTITY_SMOKE_ASSURED_TOKEN: 'assured.token-value',
  AUTH_PRIVILEGED_ACR: 'urn:example:mfa',
};

describe('readIdentityMfaSmokeConfig', () => {
  it('accepts HTTPS with a path prefix and validates the fixture inputs', () => {
    const orgId = '0190c512-070c-7dc0-8840-fb6592e95cb6';
    const config = readIdentityMfaSmokeConfig({ ...env, IDENTITY_SMOKE_ORG_ID: orgId });
    expect(config.baseUrl.href).toBe('https://staging.example.test/foundation');
    expect(config.orgId).toBe(orgId);
  });

  it('accepts HTTP only on literal loopback', () => {
    expect(readIdentityMfaSmokeConfig({ ...env, IDENTITY_SMOKE_API_URL: 'http://127.10.20.30:3000' }).baseUrl.href)
      .toBe('http://127.10.20.30:3000/');
    expect(readIdentityMfaSmokeConfig({ ...env, IDENTITY_SMOKE_API_URL: 'http://[::1]:3000' }).baseUrl.href)
      .toBe('http://[::1]:3000/');
  });

  it('rejects malformed URL, UUID, token, ACR and non-distinct token input', () => {
    for (const override of [
      { IDENTITY_SMOKE_API_URL: 'http://localhost:3000' },
      { IDENTITY_SMOKE_API_URL: 'https://user:pass@staging.example.test' },
      { IDENTITY_SMOKE_API_URL: 'https://staging.example.test?secret=yes' },
      { IDENTITY_SMOKE_API_URL: 'https://staging.example.test#secret' },
      { IDENTITY_SMOKE_API_URL: 'https://staging.example.test?' },
      { IDENTITY_SMOKE_API_URL: 'https://staging.example.test#' },
      { IDENTITY_SMOKE_ORG_ID: 'not-a-uuid' },
      { IDENTITY_SMOKE_WEAK_TOKEN: 'contains whitespace' },
      { IDENTITY_SMOKE_ASSURED_TOKEN: 'weak.token-value' },
      { AUTH_PRIVILEGED_ACR: '' },
      { AUTH_PRIVILEGED_ACR: 'acr with space' },
    ]) {
      expect(() => readIdentityMfaSmokeConfig({ ...env, ...override }))
        .toThrowError(IdentityMfaSmokeError);
    }
  });
});

describe('runIdentityMfaSmoke', () => {
  it('uses the root route without a duplicate slash and cancels both bodies', async () => {
    const cancel = vi.fn();
    const body = () => new ReadableStream<Uint8Array>({ cancel });
    const config = readIdentityMfaSmokeConfig({ ...env, IDENTITY_SMOKE_API_URL: 'http://127.0.0.1:3000' });
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(body(), {
        status: 401,
        headers: { 'www-authenticate': 'Bearer error="insufficient_user_authentication", acr_values="urn:example:mfa"' },
      }))
      .mockResolvedValueOnce(new Response(body(), { status: 200 }));

    await runIdentityMfaSmoke(config, request);
    expect((request.mock.calls[0]?.[0] as URL).pathname).toBe(`/api/v1/organisations/${env.IDENTITY_SMOKE_ORG_ID}/members`);
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('passes weak 401 challenge and assured 200 sequentially', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, {
        status: 401,
        headers: { 'www-authenticate': 'Bearer error="insufficient_user_authentication", acr_values="urn:example:mfa"' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const config = readIdentityMfaSmokeConfig(env);

    await expect(runIdentityMfaSmoke(config, request)).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]?.[0]).toBeInstanceOf(URL);
    expect((request.mock.calls[0]?.[0] as URL).href)
      .toBe(`https://staging.example.test/foundation/api/v1/organisations/${env.IDENTITY_SMOKE_ORG_ID}/members`);

    for (const [index, token] of [env.IDENTITY_SMOKE_WEAK_TOKEN, env.IDENTITY_SMOKE_ASSURED_TOKEN].entries()) {
      const init = request.mock.calls[index]?.[1];
      expect(init).toMatchObject({
        method: 'GET',
        redirect: 'error',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('fails a weak challenge and does not make the strong request', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer error="insufficient_user_authentication"' } }));
    const config = readIdentityMfaSmokeConfig(env);

    await expect(runIdentityMfaSmoke(config, request)).rejects.toMatchObject({ kind: 'weak' });
    expect(request).toHaveBeenCalledOnce();
  });

  it('fails a non-200 assured response after the weak check passes', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, {
        status: 401,
        headers: { 'www-authenticate': 'Bearer error="insufficient_user_authentication", acr_values="urn:example:mfa"' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    const config = readIdentityMfaSmokeConfig(env);

    await expect(runIdentityMfaSmoke(config, request)).rejects.toMatchObject({ kind: 'strong' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('matches escaped quotes and backslashes in the challenge and rejects redirect/transport failures fixedly', async () => {
    const escapeEnv = { ...env, AUTH_PRIVILEGED_ACR: 'acr"with\\slash' };
    const config = readIdentityMfaSmokeConfig(escapeEnv);
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, {
        status: 401,
        headers: { 'www-authenticate': 'Bearer error="insufficient_user_authentication", acr_values="acr\\"with\\\\slash"' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(runIdentityMfaSmoke(config, request)).resolves.toBeUndefined();

    const redirect = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('redirect'));
    await expect(runIdentityMfaSmoke(config, redirect)).rejects.toMatchObject({ kind: 'transport' });
  });
});
