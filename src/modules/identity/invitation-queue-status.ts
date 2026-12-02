import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { PlatformDatabase } from '../../platform/database.js';

export interface InvitationDeliveryQueueStatus {
  pending: string;
  expired: string;
  oldestPendingAgeSeconds: string | null;
}

export async function readInvitationDeliveryQueueStatus(
  db: Kysely<PlatformDatabase>,
): Promise<InvitationDeliveryQueueStatus> {
  const { rows: [result] } = await sql<InvitationDeliveryQueueStatus>`
    SELECT pending::text AS pending, expired::text AS expired,
      oldest_pending_age_seconds::text AS "oldestPendingAgeSeconds"
    FROM public.invitation_delivery_queue_status()
  `.execute(db);
  if (!result) throw new Error('Invitation delivery queue status returned no result.');
  return result;
}
