import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import type { PlatformDatabase } from './database.js';
import { Migrator } from 'kysely/migration';
import * as foundation from '../migrations/20261120-001-foundation.js';
import * as identity from '../migrations/20261120-002-identity.js';
import * as durableJobs from '../migrations/20261120-003-durable-jobs.js';
import * as search from '../migrations/20261120-004-search.js';
import * as providerInbox from '../migrations/20261121-006-provider-inbox.js';
import * as discoveryInbox from '../migrations/20261121-007-discovery-inbox.js';
import * as events from '../migrations/20261121-008-events.js';
import * as profileConsent from '../migrations/20261121-009-profile-consent.js';
import * as privacyReview from '../migrations/20261121-011-privacy-review.js';
import * as privacyRequests from '../migrations/20261121-010-privacy-requests.js';
import * as invitationManagement from '../migrations/20261121-012-invitation-management.js';
import * as invitationDelivery from '../migrations/20261122-013-invitation-delivery.js';
import * as invitationCleanup from '../migrations/20261122-014-invitation-delivery-cleanup.js';
import * as invitationQueueStatus from '../migrations/20261123-015-invitation-queue-status.js';
import * as invitationDeliveryClaims from '../migrations/20261123-016-invitation-delivery-claims.js';
import * as invitationDeliveryConfirmation from '../migrations/20261123-017-invitation-delivery-confirmation.js';
import * as fixedFees from '../migrations/20261121-005-commercial-fixed-fees.js';

export const migrations: Readonly<Record<string, Migration>> = Object.freeze({
  '20261120-001-foundation': foundation,
  '20261120-002-identity': identity,
  '20261120-003-durable-jobs': durableJobs,
  '20261120-004-search': search,
  '20261121-005-commercial-fixed-fees': fixedFees,
  '20261121-006-provider-inbox': providerInbox,
  '20261121-007-discovery-inbox': discoveryInbox,
  '20261121-008-events': events,
  '20261121-009-profile-consent': profileConsent,
  '20261121-010-privacy-requests': privacyRequests,
  '20261121-011-privacy-review': privacyReview,
  '20261121-012-invitation-management': invitationManagement,
  '20261122-013-invitation-delivery': invitationDelivery,
  '20261122-014-invitation-delivery-cleanup': invitationCleanup,
  '20261123-015-invitation-queue-status': invitationQueueStatus,
  '20261123-016-invitation-delivery-claims': invitationDeliveryClaims,
  '20261123-017-invitation-delivery-confirmation': invitationDeliveryConfirmation,
});

export async function migrateDatabase(db: Kysely<PlatformDatabase>) {
  const migrator = new Migrator({
    db,
    provider: { async getMigrations() { return migrations; } },
  });
  const result = await migrator.migrateToLatest();
  if (result.error) throw new Error('PostgreSQL migration failed.', { cause: result.error });
  return result.results ?? [];
}
