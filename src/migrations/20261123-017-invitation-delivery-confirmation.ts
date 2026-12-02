import { sql } from 'kysely';
import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>) {
  await sql`
    ALTER TABLE public.organisation_invitation_deliveries
      ALTER COLUMN sealed_token DROP NOT NULL,
      ADD COLUMN submission_token uuid,
      ADD COLUMN submission_confirmed_at timestamptz,
      ADD CONSTRAINT organisation_invitation_deliveries_submission_token_started
        CHECK (submission_token IS NULL OR submission_started_at IS NOT NULL),
      ADD CONSTRAINT organisation_invitation_deliveries_submission_confirmed_pair
        CHECK (submission_confirmed_at IS NULL
          OR (submission_started_at IS NOT NULL AND submission_token IS NOT NULL)),
      ADD CONSTRAINT organisation_invitation_deliveries_sealed_token_confirmation
        CHECK ((sealed_token IS NULL) = (submission_confirmed_at IS NOT NULL));

    CREATE OR REPLACE FUNCTION public.invitation_delivery_queue_status()
      RETURNS TABLE (pending bigint, expired bigint, oldest_pending_age_seconds bigint)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $status$
      WITH queue AS (
        SELECT delivery.queued_at, invitation.expires_at <= statement_timestamp() AS expired
        FROM public.organisation_invitation_deliveries AS delivery
        JOIN public.organisation_invitations AS invitation
          ON invitation.id = delivery.invitation_id
        WHERE invitation.accepted_at IS NULL
          AND delivery.submission_confirmed_at IS NULL
      )
      SELECT
        count(*) FILTER (WHERE NOT expired),
        count(*) FILTER (WHERE expired),
        max(GREATEST(0, floor(extract(epoch FROM statement_timestamp() - queued_at))))
          FILTER (WHERE NOT expired)::bigint
      FROM queue;
    $status$;
  `.execute(db);
}
