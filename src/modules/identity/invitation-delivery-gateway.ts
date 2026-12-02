import { fetchPreflightJson } from '../../platform/preflight-json.js';
import type { InvitationDeliveryReconciliationLookup } from './invitation-delivery-reconciliation.js';
import type { InvitationDeliverySubmissionAdapter } from './invitation-delivery-processor.js';

const maxBearerTokenLength = 4096;
const bearerTokenPattern = /^[A-Za-z0-9._~+\/-]+=*$/;
const attemptTokenPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface InvitationGatewayConfig {
  readonly baseUrl: URL;
  readonly bearerToken: string;
}

export interface InvitationDeliveryGateway {
  readonly submit: InvitationDeliverySubmissionAdapter;
  readonly lookup: InvitationDeliveryReconciliationLookup;
}

function normalizeGatewayBaseUrl(raw: string): URL {
  const authority = /^https:\/\/([^/]+)/i.exec(raw)?.[1];
  const url = URL.parse(raw);
  if (!url || !authority || authority.includes('@') || /[\s?#\\]/.test(raw)) {
    throw new Error('Set INVITATION_GATEWAY_URL to an HTTPS base URL without credentials, query, or fragment.');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/';
  return url;
}

function normalizeBearerToken(value: string): string {
  if (value.length > maxBearerTokenLength || !bearerTokenPattern.test(value)) {
    throw new Error('Set INVITATION_GATEWAY_BEARER_TOKEN to a visible bearer token of at most 4096 characters.');
  }
  return value;
}

export function readInvitationGatewayConfig(env: NodeJS.ProcessEnv): InvitationGatewayConfig {
  return {
    baseUrl: normalizeGatewayBaseUrl(env.INVITATION_GATEWAY_URL ?? ''),
    bearerToken: normalizeBearerToken(env.INVITATION_GATEWAY_BEARER_TOKEN ?? ''),
  };
}

function acceptedResponse(payload: unknown, submissionToken: string): boolean {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return false;
  const record = payload as Record<string, unknown>;
  return Object.keys(record).length === 2
    && Object.hasOwn(record, 'status') && record.status === 'accepted'
    && Object.hasOwn(record, 'submissionToken') && record.submissionToken === submissionToken;
}

export function createInvitationGateway(
  config: InvitationGatewayConfig,
  request: typeof fetch = fetch,
): InvitationDeliveryGateway {
  const baseUrl = normalizeGatewayBaseUrl(config.baseUrl.href);
  const authorization = `Bearer ${normalizeBearerToken(config.bearerToken)}`;

  async function exchange(
    method: 'GET' | 'POST',
    submissionToken: string,
    signal: AbortSignal,
    body?: Record<string, string>,
  ): Promise<'accepted' | 'unknown'> {
    if (!attemptTokenPattern.test(submissionToken)) {
      throw new Error('Invitation gateway attempt reference must be a canonical UUID.');
    }
    const endpoint = new URL(`v1/invitation-submissions/${submissionToken}`, baseUrl);
    const headers: Record<string, string> = { accept: 'application/json', authorization };
    if (method === 'POST') {
      headers['content-type'] = 'application/json';
      headers['idempotency-key'] = submissionToken;
    }

    try {
      const payload = await fetchPreflightJson(endpoint, (input, defaults) => {
        const combined = defaults?.signal ? AbortSignal.any([signal, defaults.signal]) : signal;
        combined.throwIfAborted();
        return request(input, {
          ...defaults,
          method,
          headers,
          signal: combined,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      });
      return acceptedResponse(payload, submissionToken) ? 'accepted' : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  async function submit({ invitationId, submissionToken, email, token, expiresAt, signal }: Parameters<InvitationDeliverySubmissionAdapter>[0]) {
    if (!(expiresAt instanceof Date) || Number.isNaN(expiresAt.getTime())) {
      throw new Error('Invitation gateway submission expiry must be a valid date.');
    }
    return exchange('POST', submissionToken, signal, { invitationId, email, token, expiresAt: expiresAt.toISOString() });
  }

  return {
    submit,
    lookup: ({ submissionToken, signal }) => exchange('GET', submissionToken, signal),
  };
}
