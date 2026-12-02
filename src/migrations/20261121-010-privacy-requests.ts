import { sql } from 'kysely';
import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE identity_privacy_requests (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES identity_users(id),
      kind text NOT NULL CHECK (kind IN ('export', 'deletion')),
      client_id text NOT NULL,
      requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      cancelled_at timestamptz
    );
    CREATE UNIQUE INDEX identity_privacy_requests_open_idx
      ON identity_privacy_requests (user_id, kind) WHERE cancelled_at IS NULL;
  `.execute(db);
}
