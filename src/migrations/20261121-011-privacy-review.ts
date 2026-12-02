import { sql } from 'kysely';
import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>) {
  await sql`
    ALTER TABLE public.identity_privacy_requests
      ADD COLUMN reviewed_at timestamptz,
      ADD COLUMN reviewed_by text,
      ADD CONSTRAINT identity_privacy_requests_review_audit_check
        CHECK ((reviewed_at IS NULL) = (reviewed_by IS NULL));

    CREATE INDEX identity_privacy_requests_pending_idx
      ON public.identity_privacy_requests (requested_at, id)
      WHERE cancelled_at IS NULL AND reviewed_at IS NULL;

    CREATE FUNCTION public.list_pending_privacy_requests()
      RETURNS TABLE (id uuid, kind text, requested_at timestamptz)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $review$
        SELECT request.id, request.kind, request.requested_at
        FROM public.identity_privacy_requests AS request
        WHERE request.cancelled_at IS NULL AND request.reviewed_at IS NULL
        ORDER BY request.requested_at, request.id LIMIT 50;
      $review$;

    CREATE FUNCTION public.acknowledge_privacy_request(uuid)
      RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $review$
      DECLARE
        existing_review timestamptz;
        cancellation timestamptz;
      BEGIN
        SELECT reviewed_at, cancelled_at INTO existing_review, cancellation
          FROM public.identity_privacy_requests WHERE id = $1 FOR UPDATE;
        IF NOT FOUND THEN RETURN 'not_found'; END IF;
        IF cancellation IS NOT NULL THEN RETURN 'cancelled'; END IF;
        IF existing_review IS NOT NULL THEN RETURN 'already_reviewed'; END IF;
        UPDATE public.identity_privacy_requests
          SET reviewed_at = clock_timestamp(), reviewed_by = session_user WHERE id = $1;
        RETURN 'reviewed';
      END;
      $review$;

    REVOKE ALL ON FUNCTION public.list_pending_privacy_requests() FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.acknowledge_privacy_request(uuid) FROM PUBLIC;
  `.execute(db);
}
