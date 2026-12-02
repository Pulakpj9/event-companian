import { fetchPreflightJson } from '../../platform/preflight-json.js';
import { identitySmokeEndpoint, parseIdentitySmokeApiUrl, validIdentitySmokeTokenPair } from './smoke-config.js';

export type IdentityPrincipalSmokeErrorKind = 'config' | 'transport' | 'response' | 'mismatch';

export class IdentityPrincipalSmokeError extends Error {
  constructor(readonly kind: IdentityPrincipalSmokeErrorKind, message: string) {
    super(message);
    this.name = 'IdentityPrincipalSmokeError';
  }
}

export interface IdentityPrincipalSmokeConfig {
  readonly baseUrl: URL;
  readonly b2cToken: string;
  readonly b2bToken: string;
}

const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const invalidConfig = () => new IdentityPrincipalSmokeError(
  'config',
  'Identity principal smoke configuration is missing or invalid.',
);

export function readIdentityPrincipalSmokeConfig(env: NodeJS.ProcessEnv): IdentityPrincipalSmokeConfig {
  const baseUrl = parseIdentitySmokeApiUrl(env.IDENTITY_SMOKE_API_URL);
  const b2cToken = env.IDENTITY_SMOKE_B2C_TOKEN;
  const b2bToken = env.IDENTITY_SMOKE_B2B_TOKEN;

  if (!baseUrl || !b2cToken || !b2bToken || !validIdentitySmokeTokenPair(b2cToken, b2bToken)) {
    throw invalidConfig();
  }

  return { baseUrl, b2cToken, b2bToken };
}

async function readPrincipal(
  url: URL,
  token: string,
  request: typeof fetch,
): Promise<string> {
  let payload: unknown;
  try {
    payload = await fetchPreflightJson(url, (input, defaults) => request(input, {
      ...defaults,
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
      },
    }));
  } catch {
    throw new IdentityPrincipalSmokeError(
      'transport',
      'Identity principal smoke request failed.',
    );
  }

  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new IdentityPrincipalSmokeError(
      'response',
      'Identity principal smoke response is missing or invalid.',
    );
  }
  const userId = (payload as { userId?: unknown }).userId;
  if (typeof userId !== 'string' || !uuidPattern.test(userId)) {
    throw new IdentityPrincipalSmokeError(
      'response',
      'Identity principal smoke response is missing or invalid.',
    );
  }
  return userId.toLowerCase();
}

export async function runIdentityPrincipalSmoke(
  config: IdentityPrincipalSmokeConfig,
  request: typeof fetch = fetch,
): Promise<void> {
  const url = identitySmokeEndpoint(config.baseUrl, '/api/v1/me');
  const b2cUserId = await readPrincipal(url, config.b2cToken, request);
  const b2bUserId = await readPrincipal(url, config.b2bToken, request);
  if (b2cUserId !== b2bUserId) {
    throw new IdentityPrincipalSmokeError(
      'mismatch',
      'Identity principal continuity check found a mismatch.',
    );
  }
}
