import { sql } from 'kysely';
import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>) {
  await sql`
    ALTER TABLE public.organisation_invitation_deliveries
      ADD COLUMN lease_token uuid,
      ADD COLUMN lease_expires_at timestamptz,
      ADD COLUMN submission_started_at timestamptz,
      ADD CONSTRAINT organisation_invitation_deliveries_lease_pair
        CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL)),
      ADD CONSTRAINT organisation_invitation_deliveries_submission_cleared_lease
        CHECK (submission_started_at IS NULL OR lease_token IS NULL);

    CREATE INDEX organisation_invitation_deliveries_claim_idx
      ON public.organisation_invitation_deliveries (queued_at, invitation_id)
      WHERE submission_started_at IS NULL;
  `.execute(db);
}
