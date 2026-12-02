import { sql } from 'kysely';
import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>) {
  await sql`
    ALTER TABLE organisation_invitations
      ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
      ADD CONSTRAINT organisation_invitations_id_unique UNIQUE (id);
    CREATE INDEX organisation_invitations_pending_idx
      ON organisation_invitations (organisation_id, id) WHERE accepted_at IS NULL;
    ALTER TABLE organisation_access_audit ADD COLUMN invitation_id uuid;
  `.execute(db);
}
