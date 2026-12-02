import { describe, expect, it, vi } from 'vitest';

import {
  IdentityPrincipalSmokeError,
  readIdentityPrincipalSmokeConfig,
  runIdentityPrincipalSmoke,
} from '../../src/modules/identity/principal-smoke.js';

const env = {
  IDENTITY_SMOKE_API_URL: 'https://staging.example.test/foundation',
  IDENTITY_SMOKE_B2C_TOKEN: 'b2c.token-value',
  IDENTITY_SMOKE_B2B_TOKEN: 'b2b.token-value',
};

describe('readIdentityPrincipalSmokeConfig', () => {
  it('accepts HTTPS with a prefix and loopback HTTP', () => {
    expect(readIdentityPrincipalSmokeConfig(env).baseUrl.href)
      .toBe('https://staging.example.test/foundation');
    expect(readIdentityPrincipalSmokeConfig({
      ...env,
      IDENTITY_SMOKE_API_URL: 'http://127.10.20.30:3000',
    }).baseUrl.href).toBe('http://127.10.20.30:3000/');
  });

  it('rejects invalid URL, credentials, query, fragment and token settings', () => {
    for (const override of [
      { IDENTITY_SMOKE_API_URL: 'http://localhost:3000' },
      { IDENTITY_SMOKE_API_URL: 'https://user:pass@staging.example.test' },
      { IDENTITY_SMOKE_API_URL: 'https://staging.example.test?secret=yes' },
      { IDENTITY_SMOKE_API_URL: 'https://staging.example.test#secret' },
      { IDENTITY_SMOKE_API_URL: 'https://staging.example.test?' },
      { IDENTITY_SMOKE_API_URL: 'https://staging.example.test#' },
      { IDENTITY_SMOKE_B2C_TOKEN: 'contains whitespace' },
      { IDENTITY_SMOKE_B2B_TOKEN: 'b2c.token-value' },
    ]) {
      expect(() => readIdentityPrincipalSmokeConfig({ ...env, ...override }))
        .toThrowError(IdentityPrincipalSmokeError);
    }
  });
});

describe('runIdentityPrincipalSmoke', () => {
  it('uses the prefixed root route and sends exactly two sequential GET requests', async () => {
    const userId = '0190c512-070c-7dc0-8840-fb6592e95cb6';
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ userId }))
      .mockResolvedValueOnce(Response.json({ userId }));
    const config = readIdentityPrincipalSmokeConfig(env);

    await expect(runIdentityPrincipalSmoke(config, request)).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledTimes(2);
    expect((request.mock.calls[0]?.[0] as URL).pathname).toBe('/foundation/api/v1/me');
    expect((request.mock.calls[0]?.[0] as URL).href)
      .toBe('https://staging.example.test/foundation/api/v1/me');
    for (const [index, token] of [env.IDENTITY_SMOKE_B2C_TOKEN, env.IDENTITY_SMOKE_B2B_TOKEN].entries()) {
      expect(request.mock.calls[index]?.[1]).toMatchObject({
        method: 'GET',
        redirect: 'error',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(request.mock.calls[index]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('uses the root route and treats UUID casing as equivalent', async () => {
    const userId = '123e4567-e89b-42d3-a456-426614174000';
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ userId }))
      .mockResolvedValueOnce(Response.json({ userId: userId.toUpperCase() }));
    const config = readIdentityPrincipalSmokeConfig({
      ...env,
      IDENTITY_SMOKE_API_URL: 'http://127.0.0.1:3000/',
    });

    await runIdentityPrincipalSmoke(config, request);
    expect((request.mock.calls[0]?.[0] as URL).pathname).toBe('/api/v1/me');
  });

  it('stops at the first failed bounded read', async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('transport'));
    await expect(runIdentityPrincipalSmoke(readIdentityPrincipalSmokeConfig(env), request))
      .rejects.toMatchObject({ kind: 'transport' });
    expect(request).toHaveBeenCalledOnce();
  });

  it('rejects malformed payload and UUIDs and makes no second read', async () => {
    for (const payload of [
      null,
      [],
      {},
      { userId: 'not-a-uuid' },
    ]) {
      const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload));
      await expect(runIdentityPrincipalSmoke(readIdentityPrincipalSmokeConfig(env), request))
        .rejects.toMatchObject({ kind: 'response' });
      expect(request).toHaveBeenCalledOnce();
    }
  });

  it('rejects divergent principals with a fixed mismatch diagnostic', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ userId: '11111111-1111-4111-8111-111111111111' }))
      .mockResolvedValueOnce(Response.json({ userId: '22222222-2222-4222-8222-222222222222' }));

    await expect(runIdentityPrincipalSmoke(readIdentityPrincipalSmokeConfig(env), request))
      .rejects.toMatchObject({ kind: 'mismatch' });
    expect(request).toHaveBeenCalledTimes(2);
  });
});
