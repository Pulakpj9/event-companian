import { sql } from 'kysely';
import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>) {
  await sql`
    ALTER TABLE identity_users
      ADD COLUMN display_name text CHECK (char_length(display_name) BETWEEN 1 AND 120),
      ADD COLUMN locale text CHECK (char_length(locale) BETWEEN 1 AND 128),
      ADD COLUMN time_zone text CHECK (char_length(time_zone) BETWEEN 1 AND 100);

    CREATE TABLE identity_marketing_consent (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES identity_users(id),
      channel text NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp', 'push')),
      granted boolean NOT NULL,
      notice_version text NOT NULL,
      client_id text NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX identity_marketing_consent_latest_idx
      ON identity_marketing_consent (user_id, channel, id DESC);
  `.execute(db);
}
