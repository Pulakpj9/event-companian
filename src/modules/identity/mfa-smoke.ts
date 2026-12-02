import { identitySmokeEndpoint, parseIdentitySmokeApiUrl, validIdentitySmokeTokenPair } from './smoke-config.js';

export type IdentityMfaSmokeErrorKind = 'config' | 'transport' | 'weak' | 'strong';

export class IdentityMfaSmokeError extends Error {
  constructor(readonly kind: IdentityMfaSmokeErrorKind, message: string) {
    super(message);
    this.name = 'IdentityMfaSmokeError';
  }
}

export interface IdentityMfaSmokeConfig {
  readonly baseUrl: URL;
  readonly orgId: string;
  readonly weakToken: string;
  readonly assuredToken: string;
  readonly acr: string;
}

const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const invalidConfig = () => new IdentityMfaSmokeError('config', 'Identity MFA smoke configuration is missing or invalid.');

function escapeQuotedString(value: string): string {
  return value.replace(/["\\]/g, char => `\\${char}`);
}

export function readIdentityMfaSmokeConfig(env: NodeJS.ProcessEnv): IdentityMfaSmokeConfig {
  const baseUrl = parseIdentitySmokeApiUrl(env.IDENTITY_SMOKE_API_URL);
  const orgId = env.IDENTITY_SMOKE_ORG_ID;
  const weakToken = env.IDENTITY_SMOKE_WEAK_TOKEN;
  const assuredToken = env.IDENTITY_SMOKE_ASSURED_TOKEN;
  const acr = env.AUTH_PRIVILEGED_ACR;

  if (!baseUrl || !orgId || !uuidPattern.test(orgId) || !weakToken || !assuredToken
    || !validIdentitySmokeTokenPair(weakToken, assuredToken) || !acr || !/^[!-~]{1,255}$/.test(acr)) {
    throw invalidConfig();
  }

  return { baseUrl, orgId, weakToken, assuredToken, acr };
}

async function checkMembers(url: URL, token: string, request: typeof fetch) {
  try {
    const response = await request(url, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });
    if (response.body) void response.body.cancel().catch(() => {});
    return { status: response.status, challenge: response.headers.get('www-authenticate') };
  } catch {
    throw new IdentityMfaSmokeError('transport', 'Identity MFA smoke request failed.');
  }
}

export async function runIdentityMfaSmoke(
  config: IdentityMfaSmokeConfig,
  request: typeof fetch = fetch,
): Promise<void> {
  const url = identitySmokeEndpoint(config.baseUrl, `/api/v1/organisations/${config.orgId}/members`);
  const weak = await checkMembers(url, config.weakToken, request);
  const expectedChallenge = `Bearer error="insufficient_user_authentication", acr_values="${escapeQuotedString(config.acr)}"`;
  if (weak.status !== 401 || weak.challenge !== expectedChallenge) {
    throw new IdentityMfaSmokeError('weak', 'Identity MFA smoke weak-check failed.');
  }
  const assured = await checkMembers(url, config.assuredToken, request);
  if (assured.status !== 200) {
    throw new IdentityMfaSmokeError('strong', 'Identity MFA smoke assured-check failed.');
  }
}
