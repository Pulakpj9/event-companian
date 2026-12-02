import type { Kysely } from 'kysely';
import type { PlatformDatabase } from './database.js';

export interface ReadinessFeatures {
  identity: boolean;
  events: boolean;
  providerInbox: boolean;
}

type Probe = () => Promise<unknown>;

export function createReadinessCheck(db: Kysely<PlatformDatabase>, features: ReadinessFeatures) {
  const probes: Probe[] = [
    () => db.selectFrom('platform_outbox')
      .select(['id', 'event_type', 'attempts', 'available_at', 'lease_token', 'lease_expires_at', 'dead_at', 'processed_at'])
      .limit(0).execute(),
    () => db.selectFrom('public_search_documents')
      .select(['kind', 'entity_id', 'revision', 'title', 'summary'])
      .limit(0).execute(),
  ];

  if (features.identity) {
    probes.push(
      () => db.selectFrom('identity_users')
        .select(['id', 'issuer', 'subject', 'display_name', 'locale', 'time_zone'])
        .limit(0).execute(),
      () => db.selectFrom('organisations').select(['id', 'name', 'owner_id']).limit(0).execute(),
      () => db.selectFrom('organisation_members')
        .select(['organisation_id', 'user_id', 'roles', 'permissions', 'active', 'revoked_at'])
        .limit(0).execute(),
      () => db.selectFrom('organisation_invitations')
        .select(['id', 'token_hash', 'organisation_id', 'inviter_id', 'email', 'roles', 'permissions', 'issued_at', 'expires_at', 'accepted_at'])
        .limit(0).execute(),
      () => db.selectFrom('organisation_access_audit')
        .select(['id', 'organisation_id', 'actor_id', 'target_user_id', 'action', 'recorded_at', 'invitation_id'])
        .limit(0).execute(),
      () => db.selectFrom('identity_marketing_consent')
        .select(['id', 'user_id', 'channel', 'granted', 'notice_version', 'client_id', 'recorded_at'])
        .limit(0).execute(),
      () => db.selectFrom('identity_privacy_requests')
        .select(['id', 'user_id', 'kind', 'client_id', 'requested_at', 'cancelled_at', 'reviewed_at', 'reviewed_by'])
        .limit(0).execute(),
      () => db.selectFrom('organisation_invitation_deliveries')
        .select(['invitation_id', 'sealed_token', 'queued_at'])
        .limit(0).execute(),
    );
  }

  if (features.events) {
    probes.push(
      () => db.selectFrom('events')
        .select(['id', 'organisation_id', 'title', 'summary', 'starts_at', 'ends_at', 'time_zone', 'status', 'revision'])
        .limit(0).execute(),
      () => db.selectFrom('event_revisions')
        .select(['organisation_id', 'event_id', 'revision', 'actor_id', 'action', 'recorded_at'])
        .limit(0).execute(),
      () => db.selectFrom('discovery_event_inbox')
        .select(['event_id', 'payload_digest', 'processed_at'])
        .limit(0).execute(),
    );
  }

  if (features.providerInbox) {
    probes.push(() => db.selectFrom('razorpay_payment_inbox')
      .select(['account_id', 'event_id', 'body_digest', 'event_type', 'payment_id', 'order_id', 'amount_minor', 'currency', 'occurred_at', 'received_at'])
      .limit(0).execute());
  }

  return async () => {
    for (const probe of probes) await probe();
  };
}
