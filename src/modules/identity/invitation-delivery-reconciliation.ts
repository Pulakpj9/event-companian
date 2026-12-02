import type { Kysely } from 'kysely';
import type { PlatformDatabase } from '../../platform/database.js';
import {
  confirmInvitationDeliverySubmission,
  type InvitationDeliveryConfirmation,
} from './invitation-delivery-claims.js';

export interface InvitationDeliveryReconciliationCandidate {
  invitationId: string;
  submissionToken: string;
  startedAt: Date;
}

export type InvitationDeliveryReconciliationResult = 'confirmed' | 'uncertain' | 'stale';

export interface InvitationDeliveryReconciliationLookupRequest {
  invitationId: string;
  submissionToken: string;
  signal: AbortSignal;
}

export type InvitationDeliveryReconciliationLookup = (
  request: InvitationDeliveryReconciliationLookupRequest,
) => Promise<'accepted' | 'unknown'>;

const LOOKUP_TIMEOUT_MS = 10_000;
const CANDIDATE_LIMIT = 50;

function unresolvedSubmissions(db: Kysely<PlatformDatabase>) {
  return db.selectFrom('organisation_invitation_deliveries')
    .where('submission_started_at', 'is not', null)
    .where('submission_confirmed_at', 'is', null);
}

export async function listInvitationDeliveryReconciliationCandidates(
  db: Kysely<PlatformDatabase>,
  after?: string,
  limit: 1 | typeof CANDIDATE_LIMIT = CANDIDATE_LIMIT,
): Promise<InvitationDeliveryReconciliationCandidate[]> {
  let query = unresolvedSubmissions(db)
    .select(['invitation_id', 'submission_token', 'submission_started_at'])
    .where('submission_token', 'is not', null)
    .$narrowType<{ submission_token: string; submission_started_at: Date }>()
    .orderBy('invitation_id')
    .limit(limit);
  if (after !== undefined) {
    query = query.where('invitation_id', '>', after);
  }
  const rows = await query.execute();
  return rows.map(row => ({
    invitationId: row.invitation_id,
    submissionToken: row.submission_token,
    startedAt: row.submission_started_at,
  }));
}

export async function reconcileInvitationDeliverySubmission(
  db: Kysely<PlatformDatabase>,
  candidate: InvitationDeliveryConfirmation,
  lookup: InvitationDeliveryReconciliationLookup,
): Promise<InvitationDeliveryReconciliationResult> {
  if (db.isTransaction) throw new Error('Invitation reconciliation requires a non-transactional database connection.');
  const { invitationId, submissionToken } = candidate;
  const attempt = await unresolvedSubmissions(db)
    .select('invitation_id')
    .where('invitation_id', '=', invitationId)
    .where('submission_token', '=', submissionToken)
    .executeTakeFirst();
  if (!attempt) return 'stale';

  let outcome: 'accepted' | 'unknown';
  try {
    outcome = await lookup({
      invitationId,
      submissionToken,
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
  } catch {
    return 'uncertain';
  }
  if (outcome !== 'accepted') return 'uncertain';

  const confirmed = await confirmInvitationDeliverySubmission(db, { invitationId, submissionToken });
  return confirmed ? 'confirmed' : 'stale';
}
