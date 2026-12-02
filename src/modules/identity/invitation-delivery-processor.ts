import type { Kysely } from 'kysely';
import type { PlatformDatabase } from '../../platform/database.js';
import type { InvitationDeliverySealer } from './invitation-delivery.js';
import {
  beginInvitationDeliverySubmission,
  claimInvitationDelivery,
  confirmInvitationDeliverySubmission,
} from './invitation-delivery-claims.js';

const SUBMISSION_TIMEOUT_MS = 10_000;

export type InvitationDeliverySubmissionResult = 'idle' | 'stale' | 'preparation_failed' | 'uncertain' | 'confirmed';

export interface InvitationDeliverySubmissionRequest {
  invitationId: string;
  submissionToken: string;
  email: string;
  token: string;
  expiresAt: Date;
  signal: AbortSignal;
}

export type InvitationDeliverySubmissionAdapterResult = 'accepted' | 'unknown';
export type InvitationDeliverySubmissionAdapter = (
  request: InvitationDeliverySubmissionRequest,
) => Promise<InvitationDeliverySubmissionAdapterResult>;

export async function processNextInvitationDelivery(
  db: Kysely<PlatformDatabase>,
  sealer: Pick<InvitationDeliverySealer, 'open'>,
  submit: InvitationDeliverySubmissionAdapter,
): Promise<InvitationDeliverySubmissionResult> {
  const claim = await claimInvitationDelivery(db);
  if (!claim) return 'idle';

  const submission = await beginInvitationDeliverySubmission(db, claim);
  if (!submission) return 'stale';

  let token: string;
  try {
    token = sealer.open(submission.invitationId, submission.sealedToken);
  } catch {
    return 'preparation_failed';
  }

  const signal = AbortSignal.timeout(SUBMISSION_TIMEOUT_MS);
  let result: InvitationDeliverySubmissionAdapterResult;
  try {
    result = await submit({
      invitationId: submission.invitationId,
      submissionToken: submission.submissionToken,
      email: submission.email,
      token,
      expiresAt: submission.expiresAt,
      signal,
    });
  } catch {
    return 'uncertain';
  }

  if (result !== 'accepted') return 'uncertain';

  const confirmed = await confirmInvitationDeliverySubmission(db, {
    invitationId: submission.invitationId,
    submissionToken: submission.submissionToken,
  });
  return confirmed ? 'confirmed' : 'stale';
}
