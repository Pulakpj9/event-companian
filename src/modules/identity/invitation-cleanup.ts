import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { PlatformDatabase } from '../../platform/database.js';

const MAX_BATCHES_PATTERN = /^--max-batches=([1-9]|10)$/;

export function parseInvitationCleanupMaxBatches(args: string[]): number {
  if (args.length === 0) return 1;
  const match = args.length === 1 ? MAX_BATCHES_PATTERN.exec(args[0]!) : null;
  if (!match) {
    throw new Error('Use invitations:cleanup with at most one --max-batches=N argument, where N is an integer from 1 to 10.');
  }
  return Number(match[1]);
}

export async function cleanupExpiredInvitationDeliveries(db: Kysely<PlatformDatabase>) {
  const { rows: [result] } = await sql<{ deleted: number }>`
    SELECT public.cleanup_expired_invitation_deliveries() AS deleted
  `.execute(db);
  if (!result) throw new Error('Invitation delivery cleanup returned no result.');
  return result.deleted;
}

export async function runInvitationCleanupBatches(
  maxBatches: number,
  runBatch: () => Promise<number>,
): Promise<number> {
  let deleted = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const count = await runBatch();
    if (count === 0) break;
    deleted += count;
  }
  return deleted;
}
