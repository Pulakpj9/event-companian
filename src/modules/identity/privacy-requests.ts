import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { PlatformDatabase } from '../../platform/database.js';

export const privacyRequestKinds = ['export', 'deletion'] as const;

export type PrivacyRequestKind = typeof privacyRequestKinds[number];
export const privacyRequestStatuses = ['pending_review', 'reviewed', 'cancelled'] as const;
const fields = ['id', 'kind', 'requested_at', 'cancelled_at', 'reviewed_at'] as const;

function view(row: { id: string; kind: PrivacyRequestKind; requested_at: Date; cancelled_at: Date | null; reviewed_at: Date | null }) {
  return {
    id: row.id, kind: row.kind,
    status: row.cancelled_at ? 'cancelled' as const : row.reviewed_at ? 'reviewed' as const : 'pending_review' as const,
    requestedAt: row.requested_at.toISOString(),
    cancelledAt: row.cancelled_at?.toISOString() ?? null,
  };
}

export function createPrivacyRequests(db: Kysely<PlatformDatabase>) {
  function find(connection: Kysely<PlatformDatabase>, userId: string, id: string) {
    return connection.selectFrom('identity_privacy_requests').select(fields)
      .where('user_id', '=', userId).where('id', '=', id);
  }

  return {
    async submit(userId: string, clientId: string, kind: PrivacyRequestKind) {
      return db.transaction().execute(async tx => {
        await tx.selectFrom('identity_users').select('id').where('id', '=', userId).forUpdate().executeTakeFirstOrThrow();
        const existing = await tx.selectFrom('identity_privacy_requests').select(fields)
          .where('user_id', '=', userId).where('kind', '=', kind).where('cancelled_at', 'is', null)
          .executeTakeFirst();
        if (existing) return view(existing);
        const row = await tx.insertInto('identity_privacy_requests').values({
          id: randomUUID(), user_id: userId, client_id: clientId, kind, cancelled_at: null,
        }).returning(fields).executeTakeFirstOrThrow();
        return view(row);
      });
    },
    async listOpen(userId: string) {
      const rows = await db.selectFrom('identity_privacy_requests').select(fields)
        .where('user_id', '=', userId).where('cancelled_at', 'is', null).orderBy('kind').execute();
      return { items: rows.map(view) };
    },
    async get(userId: string, id: string) {
      const row = await find(db, userId, id).executeTakeFirst();
      return row && view(row);
    },
    async cancel(userId: string, id: string) {
      return db.transaction().execute(async tx => {
        await tx.selectFrom('identity_users').select('id').where('id', '=', userId).forUpdate().executeTakeFirstOrThrow();
        const row = await find(tx, userId, id).executeTakeFirst();
        if (!row) return undefined;
        if (row.cancelled_at) return view(row);
        return view(await tx.updateTable('identity_privacy_requests')
          .set({ cancelled_at: sql<Date>`clock_timestamp()` })
          .where('user_id', '=', userId).where('id', '=', id).returning(fields).executeTakeFirstOrThrow());
      });
    },
  };
}
