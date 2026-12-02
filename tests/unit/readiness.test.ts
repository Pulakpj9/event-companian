import { describe, expect, it } from 'vitest';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import type { CompiledQuery, DatabaseConnection, Driver } from 'kysely';
import { createReadinessCheck, type ReadinessFeatures } from '../../src/platform/readiness.js';
import type { PlatformDatabase } from '../../src/platform/database.js';

class RecordingDriver extends DummyDriver {
  readonly queries: CompiledQuery[] = [];
  failOn?: RegExp;

  override async acquireConnection(): Promise<DatabaseConnection> {
    return {
      executeQuery: async (compiled) => {
        this.queries.push(compiled);
        if (this.failOn?.test(compiled.sql)) throw new Error('relation "missing" does not exist');
        return { rows: [] };
      },
      streamQuery: async function* () {},
    };
  }
}

function createTestDb(driver: Driver) {
  return new Kysely<PlatformDatabase>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}

const none: ReadinessFeatures = { identity: false, events: false, providerInbox: false };

function probedTables(driver: RecordingDriver) {
  return driver.queries.map((query) => /from "([^"]+)"/.exec(query.sql)?.[1]);
}

describe('readiness probes', () => {
  it('checks only baseline relations when every feature is disabled', async () => {
    const driver = new RecordingDriver();
    const db = createTestDb(driver);
    const check = createReadinessCheck(db, none);

    await check();

    expect(probedTables(driver)).toEqual(['platform_outbox', 'public_search_documents']);
    for (const query of driver.queries) expect(query.sql).toContain('limit');
    await db.destroy();
  });

  it('verifies migration-added columns on the baseline outbox', async () => {
    const driver = new RecordingDriver();
    const db = createTestDb(driver);
    await createReadinessCheck(db, none)();

    const outbox = driver.queries.find((query) => query.sql.includes('"platform_outbox"'));
    expect(outbox?.sql).toContain('"attempts"');
    expect(outbox?.sql).toContain('"lease_token"');
    expect(outbox?.sql).toContain('"lease_expires_at"');
    expect(outbox?.sql).toContain('"dead_at"');
    await db.destroy();
  });

  it('adds every identity relation when identity is enabled', async () => {
    const driver = new RecordingDriver();
    const db = createTestDb(driver);
    await createReadinessCheck(db, { ...none, identity: true })();

    expect(probedTables(driver)).toEqual([
      'platform_outbox',
      'public_search_documents',
      'identity_users',
      'organisations',
      'organisation_members',
      'organisation_invitations',
      'organisation_access_audit',
      'identity_marketing_consent',
      'identity_privacy_requests',
      'organisation_invitation_deliveries',
    ]);

    const audit = driver.queries.find((query) => query.sql.includes('"organisation_access_audit"'));
    expect(audit?.sql).toContain('"invitation_id"');
    const privacy = driver.queries.find((query) => query.sql.includes('"identity_privacy_requests"'));
    expect(privacy?.sql).toContain('"reviewed_at"');
    expect(privacy?.sql).toContain('"reviewed_by"');
    const deliveries = driver.queries.find((query) => query.sql.includes('"organisation_invitation_deliveries"'));
    expect(deliveries?.sql).toContain('"sealed_token"');
    const users = driver.queries.find((query) => query.sql.includes('"identity_users"'));
    expect(users?.sql).toContain('"display_name"');
    expect(users?.sql).toContain('"locale"');
    expect(users?.sql).toContain('"time_zone"');
    await db.destroy();
  });

  it('probes the invitation delivery outbox whenever identity is enabled', async () => {
    const driver = new RecordingDriver();
    const db = createTestDb(driver);
    await createReadinessCheck(db, { ...none, identity: true })();

    expect(probedTables(driver)).toContain('organisation_invitation_deliveries');
    await db.destroy();
  });

  it('adds events, revisions and the discovery inbox only when events are enabled', async () => {
    const driver = new RecordingDriver();
    const db = createTestDb(driver);
    await createReadinessCheck(db, { ...none, events: true })();

    expect(probedTables(driver)).toEqual([
      'platform_outbox',
      'public_search_documents',
      'events',
      'event_revisions',
      'discovery_event_inbox',
    ]);
    await db.destroy();
  });

  it('adds the provider inbox only when the Razorpay inbox is enabled', async () => {
    const driver = new RecordingDriver();
    const db = createTestDb(driver);
    await createReadinessCheck(db, { ...none, providerInbox: true })();

    expect(probedTables(driver)).toEqual([
      'platform_outbox',
      'public_search_documents',
      'razorpay_payment_inbox',
    ]);
    await db.destroy();
  });

  it('probes every enabled module together', async () => {
    const driver = new RecordingDriver();
    const db = createTestDb(driver);
    await createReadinessCheck(db, { identity: true, events: true, providerInbox: true })();

    expect(probedTables(driver)).toEqual([
      'platform_outbox',
      'public_search_documents',
      'identity_users',
      'organisations',
      'organisation_members',
      'organisation_invitations',
      'organisation_access_audit',
      'identity_marketing_consent',
      'identity_privacy_requests',
      'organisation_invitation_deliveries',
      'events',
      'event_revisions',
      'discovery_event_inbox',
      'razorpay_payment_inbox',
    ]);
    await db.destroy();
  });

  it('rejects when an enabled relation is missing and tolerates it when disabled', async () => {
    const enabled = new RecordingDriver();
    enabled.failOn = /"events"/;
    const enabledDb = createTestDb(enabled);
    await expect(createReadinessCheck(enabledDb, { ...none, events: true })())
      .rejects.toThrow('relation "missing" does not exist');
    await enabledDb.destroy();

    const disabled = new RecordingDriver();
    disabled.failOn = /"events"/;
    const disabledDb = createTestDb(disabled);
    await expect(createReadinessCheck(disabledDb, none)()).resolves.toBeUndefined();
    await disabledDb.destroy();
  });
});
