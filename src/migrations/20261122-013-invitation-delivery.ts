import { sql } from 'kysely';
import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE organisation_invitation_deliveries (
      invitation_id uuid PRIMARY KEY REFERENCES organisation_invitations(id) ON DELETE CASCADE,
      sealed_token bytea NOT NULL,
      queued_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
  `.execute(db);
}
