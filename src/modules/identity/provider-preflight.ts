import { importJWK, type JWK } from 'jose';
import { fetchPreflightJson } from '../../platform/preflight-json.js';

export interface IdentityProviderPreflightConfig {
  readonly issuer: string;
  readonly jwks: URL;
}

const privateRsaJwkFields = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth'] as const;
const minimumRsaModulusBits = 2048;

export class IdentityProviderPreflightError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function discoveryUrl(issuer: string): URL {
  const url = URL.parse(issuer);
  if (!url) throw new IdentityProviderPreflightError('Identity issuer is not a valid discovery URL.');
  if (url.protocol !== 'https:' || url.username || url.password || url.href.includes('?') || url.href.includes('#')) {
    throw new IdentityProviderPreflightError('Identity issuer must be an HTTPS URL without credentials, query, or fragment for discovery.');
  }
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = `${path}/.well-known/openid-configuration`;
  return url;
}

function configuredJwksUrl(jwks: URL): URL {
  if (jwks.protocol !== 'https:' || jwks.username || jwks.password || jwks.href.includes('#')) {
    throw new IdentityProviderPreflightError('Identity JWKS must be an HTTPS URL without credentials or fragment.');
  }
  return jwks;
}

function candidatePermitsRs256Verification(jwk: Record<string, unknown>): boolean {
  if (jwk.kty !== 'RSA') return false;
  if (jwk.use !== undefined && jwk.use !== 'sig') return false;
  if (jwk.alg !== undefined && jwk.alg !== 'RS256') return false;
  if (jwk.kid !== undefined && typeof jwk.kid !== 'string') return false;
  if (jwk.key_ops !== undefined) {
    if (!Array.isArray(jwk.key_ops)
      || jwk.key_ops.some(operation => typeof operation !== 'string')
      || !jwk.key_ops.includes('verify')) return false;
  }
  return !privateRsaJwkFields.some(field => Object.hasOwn(jwk, field));
}

async function isUsableRs256VerificationKey(candidate: unknown): Promise<boolean> {
  if (!isRecord(candidate) || !candidatePermitsRs256Verification(candidate)) return false;
  try {
    const key = await importJWK(candidate as JWK, 'RS256');
    if (key instanceof Uint8Array) return false;
    return key.type === 'public'
      && key.usages.includes('verify')
      && key.algorithm.name === 'RSASSA-PKCS1-v1_5'
      && 'modulusLength' in key.algorithm
      && typeof key.algorithm.modulusLength === 'number'
      && key.algorithm.modulusLength >= minimumRsaModulusBits;
  } catch {
    return false;
  }
}

export async function runIdentityProviderPreflight(
  config: IdentityProviderPreflightConfig,
  request?: typeof fetch,
): Promise<number> {
  const jwksUrl = configuredJwksUrl(config.jwks);
  const metadata = await fetchPreflightJson(discoveryUrl(config.issuer), request);
  if (!isRecord(metadata)) throw new IdentityProviderPreflightError('Identity discovery metadata is invalid.');
  if (metadata.issuer !== config.issuer) {
    throw new IdentityProviderPreflightError('Identity discovery issuer does not match the configured issuer.');
  }
  const advertisedJwks = typeof metadata.jwks_uri === 'string' ? URL.parse(metadata.jwks_uri) : null;
  if (advertisedJwks?.href !== jwksUrl.href) {
    throw new IdentityProviderPreflightError('Identity discovery JWKS URI is not the configured HTTPS JWKS address.');
  }

  const jwks = await fetchPreflightJson(jwksUrl, request);
  if (!isRecord(jwks) || !Array.isArray(jwks.keys)) {
    throw new IdentityProviderPreflightError('Identity JWKS response is invalid.');
  }

  let verificationKeyCount = 0;
  for (const candidate of jwks.keys) {
    if (await isUsableRs256VerificationKey(candidate)) verificationKeyCount += 1;
  }
  if (verificationKeyCount === 0) {
    throw new IdentityProviderPreflightError('Identity provider has no usable RS256 verification key.');
  }
  return verificationKeyCount;
}
