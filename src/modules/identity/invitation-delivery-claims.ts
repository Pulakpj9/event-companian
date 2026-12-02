import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { PlatformDatabase } from '../../platform/database.js';

export interface InvitationDeliveryClaim {
  invitationId: string;
  leaseToken: string;
}

export interface InvitationDeliverySubmission {
  invitationId: string;
  submissionToken: string;
  email: string;
  sealedToken: Buffer;
  expiresAt: Date;
}

export interface InvitationDeliveryConfirmation {
  invitationId: string;
  submissionToken: string;
}

export async function claimInvitationDelivery(
  db: Kysely<PlatformDatabase>,
): Promise<InvitationDeliveryClaim | undefined> {
  return db.transaction().execute(async tx => {
    const candidate = await tx.selectFrom('organisation_invitation_deliveries')
      .select('invitation_id')
      .where(eb => eb.exists(
        eb.selectFrom('organisation_invitations')
          .select('id')
          .whereRef('id', '=', 'organisation_invitation_deliveries.invitation_id')
          .where('accepted_at', 'is', null)
          .where('expires_at', '>', sql<Date>`clock_timestamp()`),
      ))
      .where(eb => eb.or([
        eb('lease_token', 'is', null),
        eb('lease_expires_at', '<=', sql<Date>`clock_timestamp()`),
      ]))
      .where('submission_started_at', 'is', null)
      .orderBy('queued_at').orderBy('invitation_id')
      .forUpdate().skipLocked().limit(1)
      .executeTakeFirst();
    if (!candidate) return undefined;

    const leaseToken = randomUUID();
    await tx.updateTable('organisation_invitation_deliveries')
      .set({
        lease_token: leaseToken,
        lease_expires_at: sql<Date>`clock_timestamp() + interval '30 seconds'`,
      })
      .where('invitation_id', '=', candidate.invitation_id)
      .execute();
    return { invitationId: candidate.invitation_id, leaseToken };
  });
}

export async function beginInvitationDeliverySubmission(
  db: Kysely<PlatformDatabase>, lease: InvitationDeliveryClaim,
): Promise<InvitationDeliverySubmission | undefined> {
  return db.transaction().execute(async tx => {
    const delivery = await tx.selectFrom('organisation_invitation_deliveries')
      .select('invitation_id')
      .where('invitation_id', '=', lease.invitationId)
      .forUpdate()
      .executeTakeFirst();
    if (!delivery) return undefined;

    const updated = await tx.updateTable('organisation_invitation_deliveries')
      .from('organisation_invitations as invitation')
      .set({
        submission_started_at: sql<Date>`clock_timestamp()`,
        submission_token: lease.leaseToken,
        lease_token: null,
        lease_expires_at: null,
      })
      .where('invitation_id', '=', lease.invitationId)
      .where('lease_token', '=', lease.leaseToken)
      .where('lease_expires_at', '>', sql<Date>`clock_timestamp()`)
      .where('submission_started_at', 'is', null)
      .whereRef('invitation.id', '=', 'organisation_invitation_deliveries.invitation_id')
      .where('invitation.accepted_at', 'is', null)
      .where('invitation.expires_at', '>', sql<Date>`clock_timestamp()`)
      .returning(['invitation.email', 'invitation.expires_at', 'sealed_token'])
      .executeTakeFirst();
    if (!updated) return undefined;
    if (updated.sealed_token === null) {
      throw new Error('Invitation delivery submission began without sealed token material.');
    }
    return {
      invitationId: lease.invitationId,
      submissionToken: lease.leaseToken,
      email: updated.email,
      sealedToken: updated.sealed_token,
      expiresAt: updated.expires_at,
    };
  });
}

export async function confirmInvitationDeliverySubmission(
  db: Kysely<PlatformDatabase>, confirmation: InvitationDeliveryConfirmation,
): Promise<boolean> {
  const confirmed = await db.updateTable('organisation_invitation_deliveries')
    .set({
      submission_confirmed_at: sql<Date>`COALESCE(submission_confirmed_at, clock_timestamp())`,
      sealed_token: null,
    })
    .where('invitation_id', '=', confirmation.invitationId)
    .where('submission_token', '=', confirmation.submissionToken)
    .returning('invitation_id')
    .executeTakeFirst();
  return confirmed !== undefined;
}
