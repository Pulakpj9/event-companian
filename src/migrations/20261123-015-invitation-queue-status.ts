import { sql } from 'kysely';
import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE FUNCTION public.invitation_delivery_queue_status()
      RETURNS TABLE (pending bigint, expired bigint, oldest_pending_age_seconds bigint)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $status$
      WITH queue AS (
        SELECT delivery.queued_at, invitation.expires_at <= statement_timestamp() AS expired
        FROM public.organisation_invitation_deliveries AS delivery
        JOIN public.organisation_invitations AS invitation
          ON invitation.id = delivery.invitation_id
        WHERE invitation.accepted_at IS NULL
      )
      SELECT
        count(*) FILTER (WHERE NOT expired),
        count(*) FILTER (WHERE expired),
        max(GREATEST(0, floor(extract(epoch FROM statement_timestamp() - queued_at))))
          FILTER (WHERE NOT expired)::bigint
      FROM queue;
    $status$;

    REVOKE ALL ON FUNCTION public.invitation_delivery_queue_status() FROM PUBLIC;
  `.execute(db);
}
