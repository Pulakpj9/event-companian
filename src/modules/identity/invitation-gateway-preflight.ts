import {
  createInvitationGateway,
  readInvitationGatewayConfig,
  type InvitationGatewayConfig,
} from './invitation-delivery-gateway.js';

const canonicalUuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export class InvitationGatewayPreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvitationGatewayPreflightError';
  }
}

export interface InvitationGatewayPreflightConfig {
  readonly gateway: InvitationGatewayConfig;
  readonly invitationId: string;
  readonly submissionToken: string;
}

const invalidConfig = () => new InvitationGatewayPreflightError(
  'Invitation gateway preflight configuration is missing or invalid.',
);
const unacceptedOutcome = () => new InvitationGatewayPreflightError(
  'Invitation gateway preflight did not observe a definitive accepted attempt.',
);

export function readInvitationGatewayPreflightConfig(env: NodeJS.ProcessEnv): InvitationGatewayPreflightConfig {
  let gateway: InvitationGatewayConfig;
  try {
    gateway = readInvitationGatewayConfig(env);
  } catch {
    throw invalidConfig();
  }

  const invitationId = env.INVITATION_GATEWAY_PREFLIGHT_INVITATION_ID ?? '';
  const submissionToken = env.INVITATION_GATEWAY_PREFLIGHT_SUBMISSION_TOKEN ?? '';
  if (!canonicalUuidPattern.test(invitationId) || !canonicalUuidPattern.test(submissionToken)) {
    throw invalidConfig();
  }

  return { gateway, invitationId, submissionToken };
}

export async function runInvitationGatewayPreflight(
  config: InvitationGatewayPreflightConfig,
  request: typeof fetch = fetch,
): Promise<void> {
  const gateway = createInvitationGateway(config.gateway, request);
  const outcome = await gateway.lookup({
    invitationId: config.invitationId,
    submissionToken: config.submissionToken,
    signal: new AbortController().signal,
  });
  if (outcome !== 'accepted') throw unacceptedOutcome();
}
