import type { Generated } from 'kysely';
import type { MarketingChannel } from './personal-settings.js';
import type { Access } from './access.js';

export interface IdentityTables {
  identity_users: {
    id: string; issuer: string; subject: string;
    display_name: string | null; locale: string | null; time_zone: string | null;
  };
  identity_marketing_consent: {
    id: Generated<string>; user_id: string; channel: MarketingChannel; granted: boolean;
    notice_version: string; client_id: string; recorded_at: Generated<Date>;
  };
  identity_privacy_requests: {
    id: string; user_id: string; kind: 'export' | 'deletion'; client_id: string;
    requested_at: Generated<Date>; cancelled_at: Date | null;
    reviewed_at: Generated<Date | null>; reviewed_by: Generated<string | null>;
  };
  organisations: { id: string; name: string; owner_id: string };
  organisation_members: Access & { organisation_id: string; user_id: string; active: boolean; revoked_at: Date | null };
  organisation_invitations: Access & {
    id: Generated<string>; token_hash: string; organisation_id: string; inviter_id: string;
    email: string; issued_at: Generated<Date>; expires_at: Date; accepted_at: Date | null;
  };
  organisation_invitation_deliveries: {
    invitation_id: string; sealed_token: Buffer | null; queued_at: Generated<Date>;
    lease_token: string | null; lease_expires_at: Date | null; submission_started_at: Date | null;
    submission_token: string | null; submission_confirmed_at: Date | null;
  };
  organisation_access_audit: {
    id: string; organisation_id: string; actor_id: string; target_user_id: string | null;
    action: string; recorded_at: Generated<Date>; invitation_id: Generated<string | null>;
  };
}
