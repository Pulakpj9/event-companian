import { generateKeyPairSync, type JsonWebKey } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { runIdentityProviderPreflight } from '../../src/modules/identity/provider-preflight.js';

const issuer = 'https://idp.example.test/tenant';
const jwksUrl = 'https://idp.example.test/tenant/jwks.json';
const discoveryUrl = new URL(`${issuer}/.well-known/openid-configuration`);
const config = { issuer, jwks: new URL(jwksUrl) };

let rsaPublicA: JsonWebKey;
let rsaPublicB: JsonWebKey;
let rsaPrivateA: JsonWebKey;
let rsaPublicSmall: JsonWebKey;
let ecPublic: JsonWebKey;

beforeAll(() => {
  const rsaA = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaB = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaSmall = generateKeyPairSync('rsa', { modulusLength: 1024 });
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  rsaPublicA = rsaA.publicKey.export({ format: 'jwk' });
  rsaPrivateA = rsaA.privateKey.export({ format: 'jwk' });
  rsaPublicB = rsaB.publicKey.export({ format: 'jwk' });
  rsaPublicSmall = rsaSmall.publicKey.export({ format: 'jwk' });
  ecPublic = ec.publicKey.export({ format: 'jwk' });
});

function discoveryMetadata(overrides: Record<string, unknown> = {}) {
  return { issuer, jwks_uri: jwksUrl, ...overrides };
}

function jsonFetch(routes: Record<string, unknown>) {
  return vi.fn<typeof fetch>(async input => {
    const href = input instanceof URL ? input.href : input instanceof Request ? input.url : input;
    if (typeof href !== 'string' || !Object.hasOwn(routes, href)) {
      throw new Error('Unexpected preflight endpoint.');
    }
    return Response.json(routes[href]);
  });
}

function requestedHrefs(request: ReturnType<typeof jsonFetch>) {
  return request.mock.calls.map(([input]) => input instanceof URL ? input.href : input instanceof Request ? input.url : input);
}

describe('identity provider preflight', () => {
  it('counts usable RS256 verification keys from the configured JWKS only', async () => {
    const request = jsonFetch({
      [discoveryUrl.href]: discoveryMetadata(),
      [jwksUrl]: {
        keys: [
          rsaPublicA,
          { ...rsaPublicB, alg: 'RS256', use: 'sig', key_ops: ['verify'], kid: 'key-b' },
          ecPublic,
          rsaPrivateA,
          rsaPublicSmall,
          { ...rsaPublicA, n: 'not-base64url' },
        ],
      },
    });

    await expect(runIdentityProviderPreflight(config, request)).resolves.toBe(2);
    expect(requestedHrefs(request)).toEqual([discoveryUrl.href, jwksUrl]);
  });

  it('builds the discovery URL from the issuer path without a duplicate trailing slash', async () => {
    const trailingSlashIssuer = `${issuer}/`;
    const request = jsonFetch({
      [discoveryUrl.href]: discoveryMetadata({ issuer: trailingSlashIssuer }),
      [jwksUrl]: { keys: [rsaPublicA] },
    });

    await expect(runIdentityProviderPreflight({ issuer: trailingSlashIssuer, jwks: config.jwks }, request))
      .resolves.toBe(1);
    expect(requestedHrefs(request)).toEqual([discoveryUrl.href, jwksUrl]);
  });

  it.each([
    ['a non-HTTPS advertised JWKS URI', discoveryMetadata({ jwks_uri: jwksUrl.replace('https:', 'http:') })],
    ['an unconfigured JWKS host', discoveryMetadata({ jwks_uri: 'https://attacker.example.test/jwks.json' })],
    ['a different configured-host path', discoveryMetadata({ jwks_uri: 'https://idp.example.test/other/jwks.json' })],
  ])('rejects discovery metadata with %s before fetching JWKS', async (_name, metadata) => {
    const request = jsonFetch({ [discoveryUrl.href]: metadata });

    await expect(runIdentityProviderPreflight(config, request)).rejects.toThrow('JWKS URI');
    expect(requestedHrefs(request)).toEqual([discoveryUrl.href]);
  });

  it('rejects a discovery issuer mismatch separately from JWKS URI failures', async () => {
    const request = jsonFetch({
      [discoveryUrl.href]: discoveryMetadata({ issuer: 'https://other-idp.example.test/tenant' }),
    });

    await expect(runIdentityProviderPreflight(config, request))
      .rejects.toThrow('issuer does not match the configured issuer');
    expect(requestedHrefs(request)).toEqual([discoveryUrl.href]);
  });

  it.each(['?tenant=one', '#fragment', '?', '#'])(
    'rejects issuer discovery input with %s before any endpoint fetch',
    async suffix => {
      const request = jsonFetch({});
      await expect(runIdentityProviderPreflight({ issuer: `${issuer}${suffix}`, jwks: config.jwks }, request))
        .rejects.toThrow('without credentials, query, or fragment');
      expect(request).not.toHaveBeenCalled();
    },
  );

  it('rejects a JWKS response with no usable RS256 verification key', async () => {
    const unusableKeys = [
      ecPublic,
      rsaPrivateA,
      rsaPublicSmall,
      { ...rsaPublicA, alg: 'RS384' },
      { ...rsaPublicA, use: 'enc' },
      { ...rsaPublicA, key_ops: ['sign'] },
      { ...rsaPublicA, kid: 7 },
      { ...rsaPublicA, d: 'private-material' },
      { ...rsaPublicA, n: 'not-base64url' },
      null,
      'not-a-jwk',
    ];
    const request = jsonFetch({
      [discoveryUrl.href]: discoveryMetadata(),
      [jwksUrl]: { keys: unusableKeys },
    });

    await expect(runIdentityProviderPreflight(config, request))
      .rejects.toThrow('no usable RS256 verification key');
  });

  it('rejects malformed discovery and JWKS documents with fixed diagnostics', async () => {
    const invalidMetadata = jsonFetch({ [discoveryUrl.href]: { issuer } });
    await expect(runIdentityProviderPreflight(config, invalidMetadata))
      .rejects.toThrow('JWKS URI is not the configured HTTPS JWKS address');

    const invalidJwks = jsonFetch({
      [discoveryUrl.href]: discoveryMetadata(),
      [jwksUrl]: { keys: 'not-an-array' },
    });
    await expect(runIdentityProviderPreflight(config, invalidJwks))
      .rejects.toThrow('Identity JWKS response is invalid.');
  });

  it('surfaces only the shared sanitized endpoint error for unusable JSON', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('provider secret detail', { status: 503 }));

    await expect(runIdentityProviderPreflight(config, request))
      .rejects.toThrow('Preflight endpoint did not return a usable JSON response.');
    expect(request).toHaveBeenCalledOnce();
  });
});
