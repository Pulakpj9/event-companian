import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { PlatformDatabase } from '../../platform/database.js';
import type { PrivacyRequestKind } from './privacy-requests.js';

export async function listPendingPrivacyRequests(db: Kysely<PlatformDatabase>) {
  const { rows } = await sql<{ id: string; kind: PrivacyRequestKind; requestedAt: Date }>`
    SELECT id, kind, requested_at AS "requestedAt"
    FROM public.list_pending_privacy_requests()
    ORDER BY requested_at, id
  `.execute(db);
  return rows;
}

export async function acknowledgePrivacyRequest(db: Kysely<PlatformDatabase>, id: string) {
  const { rows: [result] } = await sql<{ status: 'reviewed' | 'already_reviewed' | 'cancelled' | 'not_found' }>`
    SELECT public.acknowledge_privacy_request(${id}::uuid) AS status
  `.execute(db);
  if (!result) throw new Error('Privacy review returned no result.');
  return result.status;
}
