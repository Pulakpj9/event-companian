import { sql } from 'kysely';
import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE INDEX organisation_invitations_expired_idx
      ON public.organisation_invitations (expires_at, id)
      WHERE accepted_at IS NULL;

    CREATE FUNCTION public.cleanup_expired_invitation_deliveries()
      RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $cleanup$
    DECLARE
      removed integer;
    BEGIN
      WITH candidates AS (
        SELECT delivery.invitation_id
        FROM public.organisation_invitation_deliveries AS delivery
        JOIN public.organisation_invitations AS invitation
          ON invitation.id = delivery.invitation_id
        WHERE invitation.accepted_at IS NULL
          AND invitation.expires_at <= statement_timestamp()
        ORDER BY invitation.expires_at, invitation.id
        LIMIT 100
        FOR UPDATE OF delivery SKIP LOCKED
      )
      DELETE FROM public.organisation_invitation_deliveries AS delivery
      USING candidates
      WHERE delivery.invitation_id = candidates.invitation_id;
      GET DIAGNOSTICS removed = ROW_COUNT;
      RETURN removed;
    END;
    $cleanup$;

    REVOKE ALL ON FUNCTION public.cleanup_expired_invitation_deliveries() FROM PUBLIC;
  `.execute(db);
}
