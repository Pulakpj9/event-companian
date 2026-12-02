import { acknowledgePrivacyRequest, listPendingPrivacyRequests } from '../../src/modules/identity/privacy-review.js';
import { createEventsService } from '../../src/modules/events/service.js';
import { createRequestActor } from '../../src/modules/identity/routes.js';
import { consumePublicDocumentChange } from '../../src/modules/discovery/consumer.js';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { acceptPaymentObservation } from '../../src/modules/commerce/provider-inbox/store.js';
import { createWorkerMetrics } from '../../src/platform/metrics.js';
import { Money } from '../../src/shared/values/money.js';
import { approveFixedFee, approvedFixedFee, draftFixedFee, previewFixedFee } from '../../src/modules/commerce/fixed-fee-store.js';
import { projectPublicDocument, searchPublicDocuments } from '../../src/modules/discovery/public-search.js';
import { claimJob, completeProbe, failJob } from '../../src/platform/jobs.js';
import { createApp } from '../../src/platform/http.js';
import { createIdentityService, MfaRequiredError } from '../../src/modules/identity/service.js';
import { createTokenVerifier, readIdentityConfig } from '../../src/modules/identity/tokens.js';
import { createInvitationDeliverySealer } from '../../src/modules/identity/invitation-delivery.js';
import { cleanupExpiredInvitationDeliveries } from '../../src/modules/identity/invitation-cleanup.js';
import { readInvitationDeliveryQueueStatus } from '../../src/modules/identity/invitation-queue-status.js';
import {
  beginInvitationDeliverySubmission, claimInvitationDelivery, confirmInvitationDeliverySubmission,
} from '../../src/modules/identity/invitation-delivery-claims.js';
import { processNextInvitationDelivery } from '../../src/modules/identity/invitation-delivery-processor.js';
import { runInvitationDeliveryWorker } from '../../src/modules/identity/invitation-delivery-worker.js';
import {
  listInvitationDeliveryReconciliationCandidates, reconcileInvitationDeliverySubmission,
} from '../../src/modules/identity/invitation-delivery-reconciliation.js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { createDatabase } from '../../src/platform/database.js';
import { migrateDatabase, migrations } from '../../src/platform/migrations.js';
import { enqueueProbe, processNextProbe } from '../../src/platform/probe.js';

let db: ReturnType<typeof createDatabase> | undefined;

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('Set TEST_DATABASE_URL to a fresh, disposable PostgreSQL database.');
  db = createDatabase(url, 4);
});

afterAll(async () => {
  await db?.destroy();
});

it('upgrades a revision-011 database and treats migration reruns as no-ops', async () => {
  const database = db!;
  const issuer = 'https://upgrade.example.test';
  const migrator = new Migrator({
    db: database,
    provider: { async getMigrations() { return migrations; } },
  });
  const through011 = await migrator.migrateTo('20261121-011-privacy-review');
  expect(through011.error).toBeUndefined();
  expect(through011.results).toHaveLength(11);
  expect(through011.results?.at(-1)?.migrationName).toBe('20261121-011-privacy-review');

  const ownerId = randomUUID();
  const organisationId = randomUUID();
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  await database.insertInto('identity_users').values({ id: ownerId, issuer, subject: 'owner' }).execute();
  await database.insertInto('organisations').values({ id: organisationId, name: 'Upgrade fixture', owner_id: ownerId }).execute();
  await database.insertInto('organisation_members').values({
    organisation_id: organisationId, user_id: ownerId, roles: [], permissions: [], active: true, revoked_at: null,
  }).execute();
  await database.insertInto('organisation_invitations').values({
    token_hash: tokenHash, organisation_id: organisationId, inviter_id: ownerId,
    email: 'member@example.test', roles: ['check_in_staff'], permissions: [],
    expires_at: sql<Date>`clock_timestamp() + interval '48 hours'`, accepted_at: null,
  }).execute();

  const through016 = await migrator.migrateTo('20261123-016-invitation-delivery-claims');
  expect(through016.error).toBeUndefined();
  expect(through016.results?.map(result => result.migrationName)).toEqual([
    '20261121-012-invitation-management',
    '20261122-013-invitation-delivery',
    '20261122-014-invitation-delivery-cleanup',
    '20261123-015-invitation-queue-status',
    '20261123-016-invitation-delivery-claims',
  ]);
  const invite = await database.selectFrom('organisation_invitations').selectAll()
    .where('token_hash', '=', tokenHash).executeTakeFirstOrThrow();
  expect(invite.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

  const sealer = createInvitationDeliverySealer(Buffer.alloc(32, 17));
  const ciphertext = sealer.seal(invite.id, token);
  const legacy = await database.insertInto('organisation_invitation_deliveries')
    .values({
      invitation_id: invite.id, sealed_token: ciphertext,
      submission_started_at: sql<Date>`clock_timestamp()`,
    })
    .returning('submission_started_at').executeTakeFirstOrThrow();
  expect(legacy.submission_started_at).toBeInstanceOf(Date);

  const operator = 'companion_test_upgrade_queue_operator';
  const outsider = 'companion_test_upgrade_queue_outsider';
  await sql`
    CREATE ROLE companion_test_upgrade_queue_operator NOLOGIN;
    CREATE ROLE companion_test_upgrade_queue_outsider NOLOGIN;
    GRANT EXECUTE ON FUNCTION public.invitation_delivery_queue_status()
      TO companion_test_upgrade_queue_operator;
  `.execute(database);

  const asActor = <T>(name: string, action: (conn: typeof database) => Promise<T>) =>
    database.connection().execute(async conn => {
      await sql`SET SESSION AUTHORIZATION ${sql.id(name)}`.execute(conn);
      try { return await action(conn); }
      finally { await sql`RESET SESSION AUTHORIZATION`.execute(conn); }
    });

  try {
    const applied = await migrateDatabase(database);
    expect(applied[0]?.migrationName).toBe('20261123-017-invitation-delivery-confirmation');
    expect(await migrateDatabase(database)).toEqual([]);
    const stable = await database.selectFrom('organisation_invitations').select('id')
      .where('token_hash', '=', tokenHash).executeTakeFirstOrThrow();
    expect(stable.id).toBe(invite.id);

    const upgraded = await database.selectFrom('organisation_invitation_deliveries')
      .select([
        'sealed_token', 'submission_started_at', 'lease_token', 'lease_expires_at',
        'submission_token', 'submission_confirmed_at',
      ])
      .where('invitation_id', '=', invite.id).executeTakeFirstOrThrow();
    expect(upgraded.sealed_token).toEqual(ciphertext);
    expect(upgraded.submission_started_at).toEqual(legacy.submission_started_at);
    expect(upgraded.lease_token).toBeNull();
    expect(upgraded.lease_expires_at).toBeNull();
    expect(upgraded.submission_token).toBeNull();
    expect(upgraded.submission_confirmed_at).toBeNull();
    expect(sealer.open(invite.id, upgraded.sealed_token!)).toBe(token);

    await expect(claimInvitationDelivery(database)).resolves.toBeUndefined();
    await expect(confirmInvitationDeliverySubmission(database, {
      invitationId: invite.id, submissionToken: randomUUID(),
    })).resolves.toBe(false);
    await expect(asActor(outsider, conn => readInvitationDeliveryQueueStatus(conn)))
      .rejects.toMatchObject({ code: '42501' });
    await expect(asActor(operator, conn => readInvitationDeliveryQueueStatus(conn)))
      .resolves.toMatchObject({ pending: '1', expired: '0' });

    const identity = createIdentityService(database);
    const invitee = await identity.principal({ issuer, subject: 'member', clientId: 'business', mfaVerified: true });
    const actor = { userId: invitee, mfaVerified: true };
    await expect(identity.accept(actor, 'member@example.test', token)).resolves.toEqual({ id: organisationId });
    expect(await database.selectFrom('organisation_members').select(['roles', 'permissions', 'active'])
      .where('organisation_id', '=', organisationId).where('user_id', '=', invitee).executeTakeFirstOrThrow())
      .toEqual({ roles: ['check_in_staff'], permissions: [], active: true });
    expect(await database.selectFrom('organisation_access_audit').select(['action', 'actor_id', 'invitation_id'])
      .where('organisation_id', '=', organisationId).execute())
      .toEqual([{ action: 'team.joined', actor_id: invitee, invitation_id: invite.id }]);
    await expect(identity.accept(actor, 'member@example.test', token)).rejects.toMatchObject({ status: 404 });
  } finally {
    await database.deleteFrom('organisation_invitation_deliveries')
      .where('invitation_id', '=', invite.id).execute();
    await sql`
      REVOKE EXECUTE ON FUNCTION public.invitation_delivery_queue_status()
        FROM companion_test_upgrade_queue_operator;
      DROP ROLE companion_test_upgrade_queue_operator, companion_test_upgrade_queue_outsider;
    `.execute(database);
  }
});

it('reports zero counts and no oldest age for an empty invitation delivery queue', async () => {
  await expect(readInvitationDeliveryQueueStatus(db!)).resolves.toEqual({
    pending: '0', expired: '0', oldestPendingAgeSeconds: null,
  });
});

it('reclaims expired invitation leases and fences repeated or revoked submissions', async () => {
  const database = db!;
  const sealer = createInvitationDeliverySealer(Buffer.alloc(32, 17));
  const identity = createIdentityService(database, sealer);
  const issuer = 'https://delivery-claims.example.test';
  const userId = await identity.principal({ issuer, subject: randomUUID(), clientId: 'business', mfaVerified: true });
  const owner = { userId, mfaVerified: true };
  const organisation = await identity.createOrganisation(owner, 'Delivery claim fixture');
  const first = await identity.invite(organisation.id, owner, 'first@example.test', { roles: [], permissions: [] });
  const second = await identity.invite(organisation.id, owner, 'second@example.test', { roles: [], permissions: [] });
  const expired = await identity.invite(organisation.id, owner, 'expired@example.test', { roles: [], permissions: [] });
  const legacy = await identity.invite(organisation.id, owner, 'legacy@example.test', { roles: [], permissions: [] });
  await database.updateTable('organisation_invitation_deliveries')
    .set({ submission_started_at: sql<Date>`clock_timestamp()` }).where('invitation_id', '=', legacy.id).execute();
  await database.updateTable('organisation_invitations')
    .set({ expires_at: sql<Date>`clock_timestamp() - interval '1 second'` }).where('id', '=', expired.id).execute();
  await expect(database.updateTable('organisation_invitation_deliveries')
    .set({ lease_token: randomUUID() }).where('invitation_id', '=', first.id).execute())
    .rejects.toMatchObject({ code: '23514' });
  const leases = (await Promise.all(Array.from({ length: 3 }, () => claimInvitationDelivery(database)))).filter(lease => lease !== undefined);
  expect(leases.map(lease => lease.invitationId).sort()).toEqual([first.id, second.id].sort());
  const firstLease = leases.find(lease => lease.invitationId === first.id)!;
  const secondLease = leases.find(lease => lease.invitationId === second.id)!;
  expect(Object.keys(firstLease).sort()).toEqual(['invitationId', 'leaseToken']);

  await database.updateTable('organisation_invitation_deliveries')
    .set({ lease_expires_at: sql<Date>`clock_timestamp() - interval '1 second'` })
    .where('invitation_id', '=', first.id).execute();
  await expect(beginInvitationDeliverySubmission(database, firstLease)).resolves.toBeUndefined();
  const reclaimed = (await claimInvitationDelivery(database))!;
  expect(reclaimed.invitationId).toBe(first.id);
  expect(reclaimed.leaseToken).not.toBe(firstLease.leaseToken);
  await expect(beginInvitationDeliverySubmission(database, firstLease)).resolves.toBeUndefined();

  const attempts = (await Promise.all([
    beginInvitationDeliverySubmission(database, reclaimed),
    beginInvitationDeliverySubmission(database, reclaimed),
  ])).filter(payload => payload !== undefined);
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toMatchObject({
    invitationId: first.id, submissionToken: reclaimed.leaseToken, email: 'first@example.test', expiresAt: expect.any(Date),
  });
  expect(sealer.open(first.id, attempts[0]!.sealedToken)).toBe(first.token);
  const submitted = await database.selectFrom('organisation_invitation_deliveries')
    .select(['submission_started_at', 'lease_token', 'lease_expires_at'])
    .where('invitation_id', '=', first.id).executeTakeFirstOrThrow();
  expect(submitted).toEqual({ submission_started_at: expect.any(Date), lease_token: null, lease_expires_at: null });
  await expect(claimInvitationDelivery(database)).resolves.toBeUndefined();

  const receipt = { invitationId: first.id, submissionToken: attempts[0]!.submissionToken };
  const queueOutcome = () => database.selectFrom('organisation_invitation_deliveries')
    .select(['submission_confirmed_at', 'sealed_token'])
    .where('invitation_id', '=', first.id).executeTakeFirstOrThrow();
  await expect(confirmInvitationDeliverySubmission(database, { ...receipt, submissionToken: firstLease.leaseToken })).resolves.toBe(false);
  await expect(confirmInvitationDeliverySubmission(database, { ...receipt, invitationId: legacy.id })).resolves.toBe(false);
  await expect(confirmInvitationDeliverySubmission(database, { ...receipt, invitationId: second.id })).resolves.toBe(false);
  const beforeConfirmation = await readInvitationDeliveryQueueStatus(database);
  expect(await queueOutcome()).toEqual({ submission_confirmed_at: null, sealed_token: attempts[0]!.sealedToken });
  await expect(database.updateTable('organisation_invitation_deliveries')
    .set({ sealed_token: null }).where('invitation_id', '=', first.id).execute())
    .rejects.toMatchObject({ code: '23514' });

  await expect(confirmInvitationDeliverySubmission(database, receipt)).resolves.toBe(true);
  const confirmed = await queueOutcome();
  expect(confirmed).toEqual({ submission_confirmed_at: expect.any(Date), sealed_token: null });
  await expect(confirmInvitationDeliverySubmission(database, receipt)).resolves.toBe(true);
  expect(await queueOutcome()).toEqual(confirmed);
  expect((await readInvitationDeliveryQueueStatus(database)).pending).toBe((BigInt(beforeConfirmation.pending) - 1n).toString());
  await expect(claimInvitationDelivery(database)).resolves.toBeUndefined();

  await identity.revokeInvitation(organisation.id, owner, second.id);
  await identity.revokeInvitation(organisation.id, owner, legacy.id);
  await expect(beginInvitationDeliverySubmission(database, secondLease)).resolves.toBeUndefined();
  await database.updateTable('organisation_invitations')
    .set({ expires_at: sql<Date>`clock_timestamp() - interval '1 second'` }).where('id', '=', first.id).execute();
  await expect(cleanupExpiredInvitationDeliveries(database)).resolves.toBe(2);
  await expect(confirmInvitationDeliverySubmission(database, receipt)).resolves.toBe(false);
  await expect(claimInvitationDelivery(database)).resolves.toBeUndefined();
});

it('submits and reconciles invitations outside transactions with no resend on uncertainty', async () => {
  const database = db!;
  const sealer = createInvitationDeliverySealer(Buffer.alloc(32, 21));
  const identity = createIdentityService(database, sealer);
  const userId = await identity.principal({
    issuer: 'https://delivery-adapter.example.test', subject: randomUUID(), clientId: 'business', mfaVerified: true,
  });
  const owner = { userId, mfaVerified: true };
  const organisation = await identity.createOrganisation(owner, 'Delivery adapter fixture');
  const invite = (email: string) => identity.invite(organisation.id, owner, email, { roles: [], permissions: [] });
  const readOutcomeWithLock = (invitationId: string) => database.transaction().execute(tx =>
    tx.selectFrom('organisation_invitation_deliveries')
      .select(['submission_token', 'submission_started_at', 'submission_confirmed_at', 'sealed_token'])
      .where('invitation_id', '=', invitationId).forUpdate().noWait().executeTakeFirstOrThrow(),
  );
  const first = await invite('accepted@example.test');
  const inspectSubmission = vi.fn<Parameters<typeof processNextInvitationDelivery>[2]>(async request => {
    expect(request).toEqual({
      invitationId: first.id, email: 'accepted@example.test', token: first.token,
      submissionToken: expect.any(String), expiresAt: expect.any(Date), signal: expect.any(AbortSignal),
    });
    const row = await readOutcomeWithLock(first.id);
    expect(row.submission_token).toBe(request.submissionToken);
    expect(row.submission_started_at).toBeInstanceOf(Date);
    expect(row.submission_confirmed_at).toBeNull();
    return 'accepted';
  });
  await expect(processNextInvitationDelivery(database, sealer, inspectSubmission)).resolves.toBe('confirmed');
  expect(inspectSubmission).toHaveBeenCalledOnce();
  expect(await readOutcomeWithLock(first.id)).toMatchObject({
    sealed_token: null, submission_confirmed_at: expect.any(Date),
  });

  const second = await invite('uncertain@example.test');
  const uncertainSubmit = vi.fn<Parameters<typeof processNextInvitationDelivery>[2]>()
    .mockRejectedValue(new Error('Simulated ambiguous provider response.'));
  await expect(processNextInvitationDelivery(database, sealer, uncertainSubmit)).resolves.toBe('uncertain');
  await expect(processNextInvitationDelivery(database, sealer, uncertainSubmit)).resolves.toBe('idle');
  expect(uncertainSubmit).toHaveBeenCalledOnce();
  const candidates = await listInvitationDeliveryReconciliationCandidates(database);
  expect(candidates).toEqual([{
    invitationId: second.id, submissionToken: expect.any(String), startedAt: expect.any(Date),
  }]);
  const candidate = candidates[0]!;
  const lookup = vi.fn<Parameters<typeof reconcileInvitationDeliverySubmission>[2]>()
    .mockResolvedValueOnce('unknown').mockRejectedValueOnce(new Error('Simulated lookup failure.'));
  await expect(database.transaction().execute(tx => reconcileInvitationDeliverySubmission(tx, candidate, lookup)))
    .rejects.toThrow('requires a non-transactional database connection');
  await expect(reconcileInvitationDeliverySubmission(database, { ...candidate, submissionToken: randomUUID() }, lookup)).resolves.toBe('stale');
  expect(lookup).not.toHaveBeenCalled();
  await expect(reconcileInvitationDeliverySubmission(database, candidate, lookup)).resolves.toBe('uncertain');
  await expect(reconcileInvitationDeliverySubmission(database, candidate, lookup)).resolves.toBe('uncertain');
  expect(await readOutcomeWithLock(second.id)).toMatchObject({ submission_confirmed_at: null, sealed_token: expect.any(Buffer) });
  const suppliedCandidate = { ...candidate };
  await expect(reconcileInvitationDeliverySubmission(database, suppliedCandidate, async request => {
    expect(request).toEqual({
      invitationId: second.id, submissionToken: candidate.submissionToken, signal: expect.any(AbortSignal),
    });
    expect((await readOutcomeWithLock(second.id)).submission_confirmed_at).toBeNull();
    suppliedCandidate.submissionToken = randomUUID();
    return 'accepted';
  })).resolves.toBe('confirmed');
  expect(await listInvitationDeliveryReconciliationCandidates(database)).toEqual([]);
  await expect(reconcileInvitationDeliverySubmission(database, candidate, lookup)).resolves.toBe('stale');
  expect(lookup).toHaveBeenCalledTimes(2);

  const badKey = await invite('bad-key@example.test');
  const wrongSealer = createInvitationDeliverySealer(Buffer.alloc(32, 22));
  await expect(processNextInvitationDelivery(database, wrongSealer, uncertainSubmit)).resolves.toBe('preparation_failed');
  expect(uncertainSubmit).toHaveBeenCalledOnce();
  await expect(processNextInvitationDelivery(database, sealer, uncertainSubmit)).resolves.toBe('idle');
  await identity.revokeInvitation(organisation.id, owner, badKey.id);

  const revoked = await invite('revoked@example.test');
  await expect(processNextInvitationDelivery(database, sealer, async () => {
    await identity.revokeInvitation(organisation.id, owner, revoked.id);
    return 'accepted';
  })).resolves.toBe('stale');
  expect(await listInvitationDeliveryReconciliationCandidates(database)).toEqual([]);
});

it('runs the invitation worker through uncertain submission, lookup and graceful shutdown', async () => {
  const database = db!;
  const sealer = createInvitationDeliverySealer(Buffer.alloc(32, 23));
  const identity = createIdentityService(database, sealer);
  const userId = await identity.principal({
    issuer: 'https://invitation-worker.example.test', subject: randomUUID(), clientId: 'business', mfaVerified: true,
  });
  const owner = { userId, mfaVerified: true };
  const organisation = await identity.createOrganisation(owner, 'Invitation worker fixture');
  const invite = (email: string) => identity.invite(organisation.id, owner, email, { roles: [], permissions: [] });
  const pending = await invite('worker@example.test');
  const stop = new AbortController();
  const progress: string[] = [];
  let submittedReference: string | undefined;
  const submit = vi.fn<Parameters<typeof processNextInvitationDelivery>[2]>(async request => {
    expect(request.token).toBe(pending.token);
    submittedReference = request.submissionToken;
    return 'unknown';
  });
  const lookup = vi.fn<Parameters<typeof reconcileInvitationDeliverySubmission>[2]>(async request => {
    expect(request).toMatchObject({ invitationId: pending.id, submissionToken: submittedReference });
    stop.abort();
    expect(request.signal.aborted).toBe(true);
    return 'accepted';
  });
  await runInvitationDeliveryWorker(
    database, sealer, { submit, lookup }, stop.signal,
    (operation, outcome) => progress.push(operation + ':' + outcome),
  );
  expect(submit).toHaveBeenCalledOnce();
  expect(lookup).toHaveBeenCalledOnce();
  expect(progress).toContain('submission:uncertain');
  expect(progress).toContain('reconciliation:confirmed');
  const state = await database.selectFrom('organisation_invitation_deliveries')
    .select(['sealed_token', 'submission_confirmed_at']).where('invitation_id', '=', pending.id).executeTakeFirstOrThrow();
  expect(state).toEqual({ sealed_token: null, submission_confirmed_at: expect.any(Date) });

  const interrupted = await invite('interrupted@example.test');
  const shutdown = new AbortController();
  const abortSubmit = vi.fn<Parameters<typeof processNextInvitationDelivery>[2]>(async request => {
    shutdown.abort();
    request.signal.throwIfAborted();
    return 'accepted';
  });
  lookup.mockClear();
  progress.length = 0;
  await runInvitationDeliveryWorker(
    database, sealer, { submit: abortSubmit, lookup }, shutdown.signal,
    (operation, outcome) => progress.push(operation + ':' + outcome),
  );
  expect(abortSubmit).toHaveBeenCalledOnce();
  expect(lookup).not.toHaveBeenCalled();
  expect(progress).toEqual(['submission:uncertain']);
  expect((await listInvitationDeliveryReconciliationCandidates(database)).map(row => row.invitationId)).toEqual([interrupted.id]);
  await identity.revokeInvitation(organisation.id, owner, interrupted.id);

  const queued = [await invite('key-one@example.test'), await invite('key-two@example.test')];
  submit.mockClear();
  await expect(runInvitationDeliveryWorker(
    database, createInvitationDeliverySealer(Buffer.alloc(32, 99)), { submit, lookup }, new AbortController().signal,
  )).rejects.toThrow('Invitation preparation failed.');
  expect(submit).not.toHaveBeenCalled();
  const backlog = await database.selectFrom('organisation_invitation_deliveries').select('submission_started_at')
    .where('invitation_id', 'in', queued.map(invitation => invitation.id)).execute();
  expect(backlog.filter(row => row.submission_started_at !== null)).toHaveLength(1);
  for (const invitation of queued) await identity.revokeInvitation(organisation.id, owner, invitation.id);
});

it('paginates unresolved invitation attempts and skips legacy rows without a lookup token', async () => {
  const database = db!;
  const identity = createIdentityService(database);
  const userId = await identity.principal({
    issuer: 'https://reconciliation-page.example.test', subject: randomUUID(), clientId: 'business', mfaVerified: true,
  });
  const organisation = await identity.createOrganisation({ userId, mfaVerified: true }, 'Reconciliation page fixture');
  await sql`
    WITH invitations AS (
      INSERT INTO organisation_invitations
        (token_hash, organisation_id, inviter_id, email, roles, permissions, expires_at)
      SELECT 'reconciliation-page-' || g, ${organisation.id}::uuid, ${userId}::uuid,
        'reconciliation-' || g || '@example.test', '{}'::text[], '{}'::text[],
        clock_timestamp() - interval '1 second'
      FROM generate_series(1, 52) AS g
      RETURNING id, token_hash
    )
    INSERT INTO organisation_invitation_deliveries
      (invitation_id, sealed_token, submission_started_at, submission_token)
    SELECT id, decode('00', 'hex'), clock_timestamp(),
      CASE WHEN token_hash <> 'reconciliation-page-52' THEN gen_random_uuid() END
    FROM invitations
  `.execute(database);

  const first = await listInvitationDeliveryReconciliationCandidates(database);
  expect(first).toHaveLength(50);
  await expect(listInvitationDeliveryReconciliationCandidates(database, first[0]!.invitationId, 1))
    .resolves.toEqual(first.slice(1, 2));
  const second = await listInvitationDeliveryReconciliationCandidates(database, first[49]!.invitationId);
  expect(second).toHaveLength(1);
  const ids = [...first, ...second].map(candidate => candidate.invitationId);
  expect(new Set(ids).size).toBe(51);
  expect(ids).toEqual([...ids].sort());
  expect(await listInvitationDeliveryReconciliationCandidates(database, second[0]!.invitationId)).toEqual([]);
  await expect(cleanupExpiredInvitationDeliveries(database)).resolves.toBe(52);
});

it('resolves exact workspace permission from current membership and MFA in the transaction', async () => {
  const database = db!;
  const identity = createIdentityService(database);
  const issuer = 'https://workspace-permission.example.test';
  const principal = () => identity.principal({ issuer, subject: randomUUID(), clientId: 'business', mfaVerified: true });
  const owner = { userId: await principal(), mfaVerified: true };
  const staff = { userId: await principal(), mfaVerified: false };
  const workspace = await identity.createOrganisation(owner, 'Permission fixture');
  const other = await identity.createOrganisation(owner, 'Other permission fixture');
  const invitation = await identity.invite(workspace.id, owner, 'staff@example.test', { roles: ['event_manager'], permissions: [] });
  await identity.accept(staff, 'staff@example.test', invitation.token);

  const eventPermission = (organisationId: string) => database.transaction().execute(
    tx => identity.authorizeOrganisationPermission(tx, organisationId, staff, 'events.view'),
  );
  await expect(eventPermission(workspace.id)).resolves.toEqual({
    organisationId: workspace.id, userId: staff.userId, permission: 'events.view',
  });
  await expect(eventPermission(other.id)).rejects.toMatchObject({ status: 404 });
  await expect(database.transaction().execute(
    tx => identity.authorizeOrganisationPermission(tx, workspace.id, staff, 'finance.view'),
  )).rejects.toMatchObject({ status: 403 });

  await identity.changeAccess(workspace.id, owner, staff.userId, { roles: ['event_manager', 'finance'], permissions: [] });
  await expect(eventPermission(workspace.id)).rejects.toBeInstanceOf(MfaRequiredError);
  await expect(database.transaction().execute(
    tx => identity.authorizeOrganisationPermission(tx, workspace.id, { ...staff, mfaVerified: true }, 'finance.view'),
  )).resolves.toEqual({ organisationId: workspace.id, userId: staff.userId, permission: 'finance.view' });
  await identity.changeAccess(workspace.id, owner, staff.userId, null);
  await expect(eventPermission(workspace.id)).rejects.toMatchObject({ status: 404 });
});

it('verifies signed tokens through the real routes and service with ephemeral JWKS keys', async () => {
  const database = db!;
  const issuer = 'https://signed-rehearsal-idp.example.test';
  const jwksUrl = issuer + '/jwks.json';
  const audience = 'companion-rehearsal-api';
  const b2cClient = 'rehearsal-attendee';
  const b2bClient = 'rehearsal-business';
  const privilegedAcr = 'urn:rehearsal:companion:mfa';
  const auth = readIdentityConfig({
    AUTH_ISSUER: issuer,
    AUTH_JWKS_URL: jwksUrl,
    AUTH_AUDIENCE: audience,
    AUTH_B2C_CLIENT_IDS: b2cClient,
    AUTH_B2B_CLIENT_IDS: b2bClient,
    AUTH_PRIVILEGED_ACR: privilegedAcr,
  })!;
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'rehearsal-key-1', alg: 'RS256', use: 'sig' };

  const realFetch = globalThis.fetch;
  let jwksUnavailable = false;
  globalThis.fetch = async input => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url !== jwksUrl) throw new TypeError('Rehearsal attempted an unexpected external fetch.');
    if (jwksUnavailable) throw new TypeError('fetch failed');
    return Response.json({ keys: [jwk] });
  };

  const subject = 'rehearsal-person-' + randomUUID();
  const sign = (clientId: string, acr?: string) => new SignJWT({
    client_id: clientId, email: 'rehearsal@example.test', email_verified: true, acr,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'rehearsal-key-1', typ: 'at+jwt' })
    .setSubject(subject).setIssuer(issuer).setAudience(audience)
    .setIssuedAt().setExpirationTime('5m').setJti(randomUUID()).sign(privateKey);
  const apps: Awaited<ReturnType<typeof createApp>>[] = [];
  try {
    const app = await createApp(async () => {}, false, {
      service: createIdentityService(database),
      verifyToken: createTokenVerifier(auth),
      b2b: auth.b2b,
      acrValues: auth.privilegedAcr,
    });
    apps.push(app);
    const root = '/api/v1';
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    const attendee = bearer(await sign(b2cClient));
    const weakBusiness = bearer(await sign(b2bClient));
    const assuredBusiness = bearer(await sign(b2bClient, privilegedAcr));

    const personal = await app.inject({ url: root + '/me', headers: attendee });
    expect(personal.statusCode).toBe(200);
    const business = await app.inject({ url: root + '/me', headers: assuredBusiness });
    expect(business.statusCode).toBe(200);
    expect(business.json()).toEqual(personal.json());
    const userId = personal.json().userId;

    expect((await app.inject({ url: root + '/organisations', headers: attendee })).statusCode).toBe(403);

    const weakCreate = await app.inject({
      method: 'POST', url: root + '/organisations', headers: weakBusiness, payload: { name: 'Rehearsal workspace' },
    });
    expect(weakCreate.statusCode).toBe(401);
    expect(weakCreate.json()).toMatchObject({ code: 'MFA_REQUIRED' });
    expect(weakCreate.headers['www-authenticate'])
      .toBe(`Bearer error="insufficient_user_authentication", acr_values="${privilegedAcr}"`);

    const created = await app.inject({
      method: 'POST', url: root + '/organisations', headers: assuredBusiness, payload: { name: 'Rehearsal workspace' },
    });
    expect(created.statusCode).toBe(201);
    const organisationId = created.json().id;
    expect((await app.inject({ url: root + '/organisations', headers: assuredBusiness })).json().items)
      .toEqual([expect.objectContaining({ id: organisationId, owner: true })]);

    expect(await database.selectFrom('identity_users').select('id')
      .where('issuer', '=', issuer).where('subject', '=', subject).executeTakeFirst())
      .toEqual({ id: userId });
    expect(await database.selectFrom('organisations').select('owner_id').where('id', '=', organisationId).executeTakeFirst())
      .toEqual({ owner_id: userId });
    expect(await database.selectFrom('organisation_members').select('active')
      .where('organisation_id', '=', organisationId).where('user_id', '=', userId).executeTakeFirst())
      .toEqual({ active: true });

    jwksUnavailable = true;
    const outageApp = await createApp(async () => {}, false, {
      service: createIdentityService(database),
      verifyToken: createTokenVerifier(auth),
      b2b: auth.b2b,
      acrValues: auth.privilegedAcr,
    });
    apps.push(outageApp);
    const outage = await outageApp.inject({ url: root + '/me', headers: assuredBusiness });
    expect(outage.statusCode).toBe(503);
    expect(outage.json()).toEqual({ message: 'Identity provider unavailable.' });
    expect(outage.headers['www-authenticate']).toBeUndefined();
  } finally {
    try {
      await Promise.all(apps.map(instance => instance.close()));
    } finally {
      globalThis.fetch = realFetch;
    }
  }
});

it('rolls back the diagnostic write if the outbox insert fails', async () => {
  const database = db!;
  const existing = await enqueueProbe(database);
  const collision = randomUUID();
  await database.updateTable('platform_outbox').set({ id: collision }).where('id', '=', existing).execute();
  await expect(enqueueProbe(database, collision)).rejects.toMatchObject({ code: '23505' });
  expect(await database.selectFrom('foundation_probe').select('id').where('id', '=', collision).executeTakeFirst())
    .toBeUndefined();
  expect(await processNextProbe(database)).toBe(true);
});

it('applies a diagnostic event exactly once across concurrent worker claims', async () => {
  const database = db!;
  const id = await enqueueProbe(database);
  const claims = await Promise.all([processNextProbe(database), processNextProbe(database)]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  expect(await processNextProbe(database)).toBe(false);
  const result = await sql<{ same_commit: boolean }>`
    SELECT p.processed_at IS NOT NULL AND p.processed_at = o.processed_at AS same_commit
    FROM foundation_probe p JOIN platform_outbox o ON p.id = o.probe_id WHERE p.id = ${id}
  `.execute(database);
  expect(result.rows).toEqual([{ same_commit: true }]);
});

it('uses one identity across clients and enforces team permissions, invite replay and next-request revocation', async () => {
  const database = db!;
  const app = await createApp(async () => {}, false, {
    service: createIdentityService(database),
    b2b: new Set(['business']),
    async verifyToken(token) {
      const [subject, clientId] = token.split('.');
      if (!subject || !clientId) throw new Error('Invalid token');
      return { issuer: 'https://issuer.example.test', subject, clientId, mfaVerified: true, verifiedEmail: `${subject}@example.test` };
    },
  });
  const headers = (person: string, client = 'business') => ({ authorization: `Bearer ${person}.${client}` });
  const root = '/api/v1';
  try {
    const personal = await app.inject({ url: root + '/me', headers: headers('owner', 'personal') });
    expect(personal.statusCode).toBe(200);
    const business = await app.inject({ url: root + '/me', headers: headers('owner') });
    expect(business.json()).toEqual(personal.json());
    expect((await app.inject({ url: root + '/organisations', headers: headers('owner', 'personal') })).statusCode).toBe(403);

    const created = await app.inject({ method: 'POST', url: root + '/organisations', headers: headers('owner'), payload: { name: 'Pilot' } });
    expect(created.statusCode).toBe(201);
    const orgId = created.json().id;
    const org = root + '/organisations/' + orgId;
    expect((await app.inject({ url: org + '/members', headers: headers('outside') })).statusCode).toBe(404);
    const invitation = await app.inject({
      method: 'POST', url: org + '/invitations', headers: headers('owner'),
      payload: { email: 'member@example.test', roles: ['admin'], permissions: [] },
    });
    expect(invitation.statusCode).toBe(201);
    const { token } = invitation.json();
    expect(invitation.headers['cache-control']).toBe('no-store');
    const secondInvite = await app.inject({
      method: 'POST', url: org + '/invitations', headers: headers('owner'),
      payload: { email: 'member@example.test', roles: ['admin'], permissions: [] },
    });
    expect(secondInvite.statusCode).toBe(201);
    const accept = (person: string, invitationToken = token) => app.inject({
      method: 'POST', url: root + '/invitations/accept', headers: headers(person), payload: { token: invitationToken },
    });
    expect((await accept('outside')).statusCode).toBe(404);
    const race = await Promise.all([accept('member'), accept('member')]);
    expect(race.map(response => response.statusCode).sort()).toEqual([200, 404]);

    const team = await app.inject({ url: org + '/members', headers: headers('member') });
    expect(team.statusCode).toBe(200);
    const member = team.json().items.find((item: { owner: boolean }) => !item.owner);
    expect((await app.inject({
      method: 'DELETE', url: org + '/members/' + personal.json().userId, headers: headers('member'),
    })).statusCode).toBe(403);
    const access = await app.inject({
      method: 'PUT', url: org + '/members/' + member.userId + '/access', headers: headers('owner'),
      payload: { roles: ['check_in_staff'], permissions: ['marketplace.view'] },
    });
    expect(access.statusCode).toBe(204);
    expect((await app.inject({ url: org + '/members', headers: headers('member') })).statusCode).toBe(403);
    const workspaces = await app.inject({ url: root + '/organisations', headers: headers('member') });
    expect(workspaces.json().items).toEqual([expect.objectContaining({
      id: orgId, permissions: ['events.view', 'events.check_in', 'marketplace.view'],
    })]);
    expect((await app.inject({
      method: 'DELETE', url: org + '/members/' + member.userId, headers: headers('owner'),
    })).statusCode).toBe(204);
    expect((await app.inject({ url: org + '/members', headers: headers('member') })).statusCode).toBe(404);
    expect((await app.inject({ url: root + '/me', headers: headers('member', 'personal') })).json()).toEqual({ userId: member.userId });
    expect((await accept('member', secondInvite.json().token)).statusCode).toBe(404);
    const audit = await database.selectFrom('organisation_access_audit').select('action').where('organisation_id', '=', orgId).execute();
    expect(audit.map(row => row.action).sort()).toEqual([
      'organisation.created', 'team.access_changed', 'team.invited', 'team.invited', 'team.joined', 'team.removed',
    ]);
  } finally {
    await app.close();
  }
});

it('recovers an expired claim and fences the previous worker', async () => {
  const database = db!;
  const id = await enqueueProbe(database);
  const type = 'foundation.probe.requested.v1';
  const original = await claimJob(database, type);
  expect(original?.id).toBe(id);
  expect(await claimJob(database, type)).toBeUndefined();
  await database.updateTable('platform_outbox').set({ lease_expires_at: sql<Date>`clock_timestamp() - interval '1 second'` })
    .where('id', '=', id).execute();
  expect(await completeProbe(database, original!)).toBe(false);
  const recovered = await claimJob(database, type);
  expect(recovered).toMatchObject({ id, attempt: 2 });
  expect(recovered?.token).not.toBe(original?.token);
  expect(await failJob(database, original!)).toBe('stale');
  expect(await completeProbe(database, recovered!)).toBe(true);
});

it('backs off a failed attempt, then dead-letters repeated failure and expired final attempts', async () => {
  const database = db!;
  const type = 'foundation.probe.requested.v1';
  for (const failure of ['processing_failed', 'lease_expired']) {
    const id = await enqueueProbe(database);
    for (let attempt = 1; attempt <= 5; attempt++) {
      const lease = await claimJob(database, type);
      expect(lease).toMatchObject({ id, attempt });
      if (attempt === 5 && failure === 'lease_expired') {
        await database.updateTable('platform_outbox').set({ lease_expires_at: sql<Date>`clock_timestamp() - interval '1 second'` })
          .where('id', '=', id).execute();
        break;
      }
      expect(await failJob(database, lease!)).toBe(attempt === 5 ? 'dead' : 'retry');
      expect(await claimJob(database, type)).toBeUndefined();
      await database.updateTable('platform_outbox').set({ available_at: sql<Date>`clock_timestamp() - interval '1 second'` })
        .where('id', '=', id).execute();
    }
    expect(await claimJob(database, type)).toBeUndefined();
    const terminal = await database.selectFrom('platform_outbox').select(['attempts', 'dead_at', 'processed_at', 'last_failure'])
      .where('id', '=', id).executeTakeFirstOrThrow();
    expect(terminal).toMatchObject({ attempts: 5, dead_at: expect.any(Date), processed_at: null, last_failure: failure });
  }
});

it('searches public text and titles and keeps withdrawn revisions out of results', async () => {
  const database = db!;
  const event = { kind: 'event', id: randomUUID(), revision: 1 } as const;
  const listing = { kind: 'listing', id: randomUUID(), revision: 1 } as const;
  const document = { title: 'Companion Expo', summary: 'Trade fair for exhibitors' };
  await projectPublicDocument(database, event, document);
  await projectPublicDocument(database, listing, document);
  expect(await searchPublicDocuments(database, 'exhibitors', 'event')).toEqual([
    { kind: 'event', id: event.id, ...document },
  ]);
  expect(await searchPublicDocuments(database, 'Companion Exop', 'listing')).toHaveLength(1);
  await projectPublicDocument(database, { ...event, revision: 2 }, null);
  await projectPublicDocument(database, event, document);
  await projectPublicDocument(database, { ...event, revision: 2 }, document);
  expect(await searchPublicDocuments(database, 'exhibitors', 'event')).toEqual([]);
  await projectPublicDocument(database, { ...event, revision: 3 }, document);
  expect(await searchPublicDocuments(database, 'exhibitors', 'event')).toHaveLength(1);
});

it('persists exact fixed fees and enforces separate, non-overlapping approvals', async () => {
  const database = db!;
  const transactionKind = 'ticket' as const;
  const effectiveFrom = Date.now() + 3_600_000;
  const rule = {
    id: randomUUID(), version: 1, transactionKind, effectiveFrom, effectiveUntil: effectiveFrom + 1000,
    priority: 1, fee: Money.of(9007199254740993n, 'INR'),
  };
  const other = { ...rule, id: randomUUID() };
  const adjacent = { ...rule, id: randomUUID(), effectiveFrom: rule.effectiveUntil, effectiveUntil: null };
  const input = { transactionKind, currency: 'INR', at: effectiveFrom };
  const author = 'companion_test_fee_author';
  const checker = 'companion_test_fee_checker';
  const nobody = 'companion_test_fee_outsider';

  await sql`
    CREATE ROLE companion_test_fee_author NOLOGIN;
    CREATE ROLE companion_test_fee_checker NOLOGIN;
    CREATE ROLE companion_test_fee_outsider NOLOGIN;
    GRANT EXECUTE ON FUNCTION public.draft_fixed_fee(uuid, integer, text, text, bigint, integer, bigint, bigint)
      TO companion_test_fee_author;
    GRANT EXECUTE ON FUNCTION public.approve_fixed_fee(uuid, integer)
      TO companion_test_fee_author, companion_test_fee_checker;
  `.execute(database);

  const asActor = <T>(name: string, action: (conn: typeof database) => Promise<T>) =>
    database.connection().execute(async conn => {
      // The disposable CI database uses a superuser. Exercise database ACLs under restricted sessions.
      await sql`SET SESSION AUTHORIZATION ${sql.id(name)}`.execute(conn);
      try { return await action(conn); }
      finally { await sql`RESET SESSION AUTHORIZATION`.execute(conn); }
    });
  try {
    await expect(asActor(nobody, conn => draftFixedFee(conn, rule))).rejects.toMatchObject({ code: '42501' });
    await asActor(author, async conn => {
      await draftFixedFee(conn, rule);
      await draftFixedFee(conn, other);
      await draftFixedFee(conn, adjacent);
      await expect(approveFixedFee(conn, rule)).rejects.toMatchObject({ code: '42501' });
    });
    expect(await previewFixedFee(database, input)).toEqual({ status: 'missing' });
    expect(await previewFixedFee(database, input, rule)).toMatchObject({
      status: 'resolved', snapshot: { ruleId: rule.id, amountMinor: '9007199254740993' },
    });
    const race = await Promise.allSettled([rule, other].map(key => asActor(checker, conn => approveFixedFee(conn, key))));
    expect(race.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(race.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: '23P01' } });
    const winner = race[0]?.status === 'fulfilled' ? rule : other;
    expect(await asActor(checker, conn => approveFixedFee(conn, winner))).toBe(false);
    expect(await previewFixedFee(database, input)).toMatchObject({ status: 'resolved', snapshot: { ruleId: winner.id } });
    expect(await asActor(checker, conn => approveFixedFee(conn, adjacent))).toBe(true);
    const audit = await database.selectFrom('commercial_fixed_fee_versions').select(['drafted_by', 'approved_by', 'approved_at'])
      .where('rule_id', '=', winner.id).executeTakeFirstOrThrow();
    expect(audit).toEqual({ drafted_by: author, approved_by: checker, approved_at: expect.any(Date) });
  } finally {
    await sql`
      DROP OWNED BY companion_test_fee_author, companion_test_fee_checker, companion_test_fee_outsider;
      DROP ROLE companion_test_fee_author, companion_test_fee_checker, companion_test_fee_outsider;
    `.execute(database);
  }
});

it('resolves only approved fixed fees for checkout with exact amounts and boundaries', async () => {
  const database = db!;
  const effectiveFrom = 1_700_000_000_000;
  const effectiveUntil = effectiveFrom + 60_000;
  const draftedAt = new Date('2026-01-01T00:00:00.000Z');
  const approvedAt = new Date('2026-01-01T00:01:00.000Z');
  const approvedTicket = {
    rule_id: randomUUID(), version: 1, transaction_kind: 'ticket' as const, currency: 'INR',
    amount_minor: '9007199254740993', priority: 1,
    effective_from: String(effectiveFrom), effective_until: String(effectiveUntil),
    drafted_by: 'fee_author', drafted_at: draftedAt,
    approved_by: 'fee_checker', approved_at: approvedAt,
  };
  const draftTicket = {
    ...approvedTicket, rule_id: randomUUID(), priority: 9,
    effective_until: null, approved_by: null, approved_at: null,
  };
  const zeroFee = {
    ...approvedTicket, rule_id: randomUUID(), transaction_kind: 'booth' as const,
    amount_minor: '0', effective_until: null,
  };
  const ambiguousOne = { ...approvedTicket, rule_id: randomUUID(), transaction_kind: 'sponsorship' as const };
  const ambiguousTwo = { ...ambiguousOne, rule_id: randomUUID(), version: 2 };

  await database.insertInto('commercial_fixed_fee_versions')
    .values([approvedTicket, draftTicket, zeroFee, ambiguousOne, ambiguousTwo]).execute();

  const ticket = { transactionKind: 'ticket' as const, currency: 'INR', at: effectiveFrom };

  await database.transaction().execute(async tx => {
    expect(await approvedFixedFee(tx, { ...ticket, at: effectiveFrom - 1 })).toEqual({ status: 'missing' });
    expect(await approvedFixedFee(tx, ticket)).toEqual({
      status: 'resolved',
      snapshot: {
        ruleId: approvedTicket.rule_id, version: 1, currency: 'INR',
        amountMinor: '9007199254740993', evaluatedAt: effectiveFrom,
      },
    });
    expect(await approvedFixedFee(tx, { ...ticket, at: effectiveUntil })).toEqual({ status: 'missing' });
    expect(await approvedFixedFee(tx, { ...ticket, currency: 'USD' })).toEqual({ status: 'missing' });
    expect(await approvedFixedFee(tx, { transactionKind: 'booth', currency: 'INR', at: effectiveFrom })).toEqual({
      status: 'resolved',
      snapshot: {
        ruleId: zeroFee.rule_id, version: 1, currency: 'INR',
        amountMinor: '0', evaluatedAt: effectiveFrom,
      },
    });
    expect(await approvedFixedFee(tx, { transactionKind: 'sponsorship', currency: 'INR', at: effectiveFrom }))
      .toEqual({ status: 'ambiguous' });
  });
});

it('exports live diagnostic queue states and worker outcomes', async () => {
  const database = db!;
  const metrics = createWorkerMetrics(database);
  const id = await enqueueProbe(database);
  await database.updateTable('platform_outbox').set({ available_at: sql<Date>`clock_timestamp() - interval '1 second'` })
    .where('id', '=', id).execute();
  await metrics.collect();
  const before = await metrics.registry.metrics();
  expect(before).toContain('companion_worker_queue_jobs{state="ready"} 1');
  expect(before).toContain('companion_worker_queue_jobs{state="dead"} 2');
  expect(await processNextProbe(database, metrics.observe)).toBe(true);
  await metrics.collect();
  const after = await metrics.registry.metrics();
  expect(after).toContain('companion_worker_queue_jobs{state="ready"} 0');
  expect(after).toContain('companion_worker_jobs_total{outcome="completed"} 1');
});

it('commits Razorpay intake once under concurrent deliveries and reports stored delivery conflicts', async () => {
  const database = db!;
  const accountId = 'acc_integration';
  const secret = 'test-integration';
  const app = await createApp(async () => {}, false, undefined, undefined, {
    config: { accountId, secrets: [secret] }, accept: event => acceptPaymentObservation(database, event),
  });
  const send = (amount: number, eventId: string) => {
    const body = JSON.stringify({
      account_id: accountId, event: 'payment.authorized', entity: 'event', created_at: 1700000000,
      payload: { payment: { entity: { id: 'pay_fixture', entity: 'payment', status: 'authorized', amount, currency: 'INR' } } },
    });
    return app.inject({ method: 'POST', url: '/api/v1/payment-webhooks/razorpay', payload: body, headers: {
      'content-type': 'application/json', 'x-razorpay-event-id': eventId,
      'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex'),
    } });
  };
  try {
    const responses = await Promise.all([send(5000, 'evt_first'), send(5000, 'evt_first')]);
    expect(responses.map(response => response.statusCode)).toEqual([204, 204]);
    expect((await send(5000, 'evt_same_body')).statusCode).toBe(204);
    expect((await send(6000, 'evt_first')).statusCode).toBe(409);
    expect(await database.selectFrom('razorpay_payment_inbox').selectAll().where('account_id', '=', accountId).execute())
      .toEqual([expect.objectContaining({ event_id: 'evt_first', amount_minor: '5000', order_id: null })]);
  } finally { await app.close(); }
});

it('commits a discovery receipt and public projection together and safely handles replay', async () => {
  const database = db!;
  const event = {
    type: 'discovery.public_document_changed.v1', eventId: randomUUID(), kind: 'event',
    documentId: randomUUID(), revision: 1, document: { title: 'Consumer Summit', summary: 'projectionreceipt' },
  } as const;
  expect((await Promise.all([consumePublicDocumentChange(database, event), consumePublicDocumentChange(database, event)])).sort())
    .toEqual(['applied', 'duplicate']);
  expect(await consumePublicDocumentChange(database, { ...event, revision: 2 })).toBe('conflict');

  const app = await createApp(async () => {}, false, undefined, undefined, undefined, {
    search: (query, kind) => searchPublicDocuments(database, query, kind),
  });
  try {
    const find = () => app.inject('/api/v1/search?q=projectionreceipt&kind=event');
    expect((await find()).json()).toEqual({ items: [{ id: event.documentId, kind: 'event', ...event.document }] });
    const withdrawal = { ...event, eventId: randomUUID(), revision: 2, document: null };
    expect(await consumePublicDocumentChange(database, withdrawal)).toBe('applied');
    expect(await consumePublicDocumentChange(database, { ...event, eventId: randomUUID() })).toBe('applied');
    expect((await find()).json()).toEqual({ items: [] });

    const invalid = { ...event, eventId: randomUUID(), revision: 3, document: { title: ' ', summary: '' } };
    await expect(consumePublicDocumentChange(database, invalid)).rejects.toThrow(RangeError);
    expect(await database.selectFrom('discovery_event_inbox').select('event_id').where('event_id', '=', invalid.eventId).executeTakeFirst())
      .toBeUndefined();
  } finally { await app.close(); }
});

it('enforces event access and commits publishing, withdrawal and their discovery effects', async () => {
  const database = db!;
  const identity = {
    service: createIdentityService(database),
    b2b: new Set(['business']),
    async verifyToken(token: string) {
      const [subject, clientId, session] = token.split('.');
      if (!subject || !clientId) throw new Error('Invalid token');
      return { issuer: 'https://event-issuer.example.test', subject, clientId, mfaVerified: session !== 'weak', verifiedEmail: subject + '@example.test' };
    },
  };
  const claims = (subject: string) => ({ issuer: 'https://event-issuer.example.test', subject, clientId: 'business', mfaVerified: true });
  const owner = await identity.service.principal(claims('organiser'));
  const other = await identity.service.principal(claims('outsider'));
  const workspace = await identity.service.createOrganisation({ userId: owner, mfaVerified: true }, 'Publishing fixture');
  await identity.service.createOrganisation({ userId: other, mfaVerified: true }, 'Other fixture');
  const actor = createRequestActor(identity);
  const app = await createApp(async () => {}, false, identity, undefined, undefined, {
    search: (query, kind) => searchPublicDocuments(database, query, kind),
  }, {
    service: createEventsService(database, identity.service),
    businessActor: (request, reply) => actor(request, reply, true),
  });
  const base = '/api/v1';
  const auth = (person = 'organiser', client = 'business', session = 'strong') => ({ authorization: `Bearer ${person}.${client}.${session}` });
  const draft = {
    title: 'Harvest Forum', summary: 'harvestpublication', timeZone: 'Asia/Kolkata',
    startsAt: '2030-11-21T10:00:00+05:30', endsAt: '2030-11-22T17:00:00+05:30',
  };
  const create = (payload: typeof draft) => app.inject({
    method: 'POST', url: base + '/organisations/' + workspace.id + '/events', headers: auth(), payload,
  });
  const search = () => app.inject(base + '/search?q=harvestpublication&kind=event');
  try {
    expect((await create({ ...draft, startsAt: '2030-11-21T10:00:00Z' })).statusCode).toBe(400);
    const created = await create(draft);
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ status: 'draft', revision: 1, startsAt: '2030-11-21T04:30:00.000Z' });
    const id = created.json().id;
    const url = base + '/events/' + id;
    expect((await app.inject({ url, headers: auth('outsider', 'business', 'weak') })).statusCode).toBe(404);
    const weak = (subject = 'organiser') => auth(subject, 'business', 'weak');
    const expectMfa = (response: { statusCode: number; headers: Record<string, unknown>; json: () => unknown }) => {
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer error="insufficient_user_authentication"');
      expect(response.json()).toMatchObject({ code: 'MFA_REQUIRED' });
    };
    const organisations = base + '/organisations';
    const workspacePath = organisations + '/' + workspace.id;
    expectMfa(await app.inject({ method: 'POST', url: organisations, headers: weak(), payload: { name: 'Requires MFA' } }));
    expectMfa(await app.inject({ url: workspacePath + '/members', headers: weak() }));
    expectMfa(await app.inject({ url, headers: weak() }));
    expect((await app.inject({ url: organisations, headers: weak() })).json().items).toHaveLength(1);
    expect((await app.inject({ url: base + '/me', headers: auth('organiser', 'personal', 'weak') })).statusCode).toBe(200);

    const invite = async (subject: string, roles: string[]) => {
      const response = await app.inject({ method: 'POST', url: workspacePath + '/invitations', headers: auth(),
        payload: { email: subject + '@example.test', roles, permissions: [] },
      });
      expect(response.statusCode).toBe(201);
      return response.json().token as string;
    };
    const accept = (token: string, headers: Record<string, string>) => app.inject({
      method: 'POST', url: base + '/invitations/accept', headers, payload: { token },
    });
    const admin = await invite('event-admin', ['admin']);
    expectMfa(await accept(admin, weak('event-admin')));
    expect((await accept(admin, auth('event-admin'))).statusCode).toBe(200);
    expectMfa(await app.inject({ url: workspacePath + '/invitations', headers: weak('event-admin') }));
    const staff = await invite('event-staff', ['event_manager']);
    expect((await accept(staff, weak('event-staff'))).statusCode).toBe(200);
    expect((await app.inject({ url, headers: weak('event-staff') })).statusCode).toBe(200);
    const { userId: staffId } = (await app.inject({ url: base + '/me', headers: weak('event-staff') })).json();
    const changePath = workspacePath + '/members/' + staffId + '/access';
    const grants = { roles: ['event_manager'], permissions: ['finance.view'] };
    expectMfa(await app.inject({ method: 'PUT', url: changePath, headers: weak(), payload: grants }));
    expect((await app.inject({ url, headers: weak('event-staff') })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: changePath, headers: auth(), payload: grants })).statusCode).toBe(204);
    expectMfa(await app.inject({ url, headers: weak('event-staff') }));
    expect((await app.inject({ url, headers: auth('event-staff') })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: url + '/publish', headers: auth('organiser', 'personal') })).statusCode).toBe(403);
    expect((await search()).json()).toEqual({ items: [] });
    const edit = (revision: number) => app.inject({
      method: 'PATCH', url, headers: auth(), payload: { revision, title: 'Harvest Trade Forum' },
    });
    expect((await edit(1)).json()).toMatchObject({ revision: 2, title: 'Harvest Trade Forum' });
    expect((await edit(1)).statusCode).toBe(409);
    const publish = () => app.inject({ method: 'POST', url: url + '/publish', headers: auth() });
    await sql`ALTER TABLE public_search_documents ADD CONSTRAINT fixture_projection_failure CHECK (title <> 'Harvest Trade Forum')`.execute(database);
    try {
      expect((await publish()).statusCode).toBe(500);
      expect((await app.inject({ url, headers: auth() })).json()).toMatchObject({ revision: 2, status: 'draft' });
      expect((await search()).json()).toEqual({ items: [] });
    } finally {
      await sql`ALTER TABLE public_search_documents DROP CONSTRAINT fixture_projection_failure`.execute(database);
    }
    const concurrent = await Promise.all([publish(), publish()]);
    expect(concurrent.map(response => response.json().revision)).toEqual([3, 3]);
    expect((await search()).json()).toEqual({ items: [{ id, kind: 'event', title: 'Harvest Trade Forum', summary: draft.summary }] });
    expect((await edit(3)).statusCode).toBe(409);
    const withdraw = await app.inject({ method: 'POST', url: url + '/unpublish', headers: auth() });
    expect(withdraw.json()).toMatchObject({ revision: 4, status: 'draft' });
    expect((await search()).json()).toEqual({ items: [] });
    const revisions = await database.selectFrom('event_revisions').select('action').where('event_id', '=', id)
      .orderBy('revision').execute();
    expect(revisions.map(row => row.action)).toEqual(['created', 'edited', 'published', 'unpublished']);
  } finally { await app.close(); }
});

it('keeps personal preferences across clients and records explicit marketing consent changes', async () => {
  const database = db!;
  const service = createIdentityService(database);
  const app = await createApp(async () => {}, false, {
    service, b2b: new Set(['business']),
    async verifyToken(token) {
      const [subject, clientId] = token.split('.');
      if (!subject || !clientId) throw new Error('Invalid fixture token.');
      return { issuer: 'https://preferences.example.test', subject, clientId, mfaVerified: false };
    },
  });
  const profile = '/api/v1/users/me/profile';
  const privacy = '/api/v1/users/me/privacy';
  const email = privacy + '/marketing/email';
  const consumer = { authorization: 'Bearer person.consumer' };
  const business = { authorization: 'Bearer person.business' };
  try {
    expect((await app.inject(profile)).statusCode).toBe(401);
    expect((await app.inject({ url: profile, headers: consumer })).json()).toEqual({
      displayName: null, locale: null, timeZone: null,
    });
    const change = await app.inject({
      method: 'PATCH', url: profile, headers: consumer,
      payload: { displayName: '  Fixture  ', locale: 'en-us-u-nu-latn', timeZone: 'Asia/Kolkata' },
    });
    expect(change.statusCode).toBe(200);
    expect(change.json()).toEqual({ displayName: 'Fixture', locale: 'en-US-u-nu-latn', timeZone: 'Asia/Kolkata' });
    expect((await app.inject({ url: profile, headers: business })).json()).toEqual(change.json());
    expect((await app.inject({ url: profile, headers: { authorization: 'Bearer another.business' } })).json())
      .toEqual({ displayName: null, locale: null, timeZone: null });
    for (const payload of [{ locale: 'en_US' }, { timeZone: '+01:00' }, { displayName: '  ' }]) {
      expect((await app.inject({ method: 'PATCH', url: profile, headers: business, payload })).statusCode).toBe(400);
    }
    expect((await app.inject({ method: 'PATCH', url: profile, headers: business, payload: { displayName: null } })).json())
      .toEqual({ ...change.json(), displayName: null });
    const initial = (await app.inject({ url: privacy, headers: consumer })).json();
    expect(initial.marketing).toEqual(['email', 'sms', 'whatsapp', 'push'].map(channel => ({
      channel, granted: false, updatedAt: null,
    })));

    const grant = (noticeVersion?: string) => app.inject({
      method: 'PUT', url: email, headers: consumer, payload: { granted: true, noticeVersion },
    });
    expect((await grant()).statusCode).toBe(400);
    expect((await grant('stale-notice')).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: email, headers: consumer,
      payload: { granted: 'true', noticeVersion: initial.noticeVersion },
    })).statusCode).toBe(400);
    const grants = await Promise.all([grant(initial.noticeVersion), grant(initial.noticeVersion)]);
    expect(grants.map(response => response.statusCode)).toEqual([200, 200]);
    expect(grants[0]?.json()).toEqual(grants[1]?.json());
    const withdrawal = await app.inject({ method: 'PUT', url: email, headers: business, payload: { granted: false } });
    expect(withdrawal.statusCode).toBe(200);
    expect((await app.inject({ url: privacy, headers: consumer })).json().marketing[0]).toEqual(withdrawal.json());
    const userId = (await app.inject({ url: '/api/v1/me', headers: consumer })).json().userId;
    expect(await database.selectFrom('identity_marketing_consent').select(['granted', 'client_id', 'notice_version'])
      .where('user_id', '=', userId).orderBy('id').execute()).toEqual([
      { granted: true, client_id: 'consumer', notice_version: initial.noticeVersion },
      { granted: false, client_id: 'business', notice_version: initial.noticeVersion },
    ]);
  } finally { await app.close(); }
});

it('accepts one open privacy request per kind and limits access to its owner', async () => {
  const database = db!;
  const app = await createApp(async () => {}, false, {
    service: createIdentityService(database), b2b: new Set(['business']),
    async verifyToken(token) {
      const [subject, clientId] = token.split('.');
      if (!subject || !clientId) throw new Error('Invalid fixture token.');
      return { issuer: 'https://privacy.example.test', subject, clientId, mfaVerified: false };
    },
  });
  const path = '/api/v1/users/me/privacy/requests';
  const owner = { authorization: 'Bearer owner.consumer' };
  const business = { authorization: 'Bearer owner.business' };
  const outsider = { authorization: 'Bearer outsider.business' };
  const submit = (kind: string) => app.inject({ method: 'POST', url: path, headers: owner, payload: { kind } });
  const cancel = (id: string, headers = owner) => app.inject({ method: 'POST', url: path + '/' + id + '/cancel', headers });
  try {
    expect((await app.inject(path)).statusCode).toBe(401);
    expect((await submit('unknown')).statusCode).toBe(400);
    const attempts = await Promise.all([submit('export'), submit('export')]);
    expect(attempts.map(response => response.statusCode)).toEqual([200, 200]);
    const request = attempts[0]!.json();
    expect(attempts[1]!.json()).toEqual(request);
    expect(request).toMatchObject({ kind: 'export', status: 'pending_review', cancelledAt: null });
    expect((await app.inject({ url: path + '/' + request.id, headers: business })).json()).toEqual(request);
    expect((await app.inject({ url: path + '/' + request.id, headers: outsider })).statusCode).toBe(404);
    expect((await cancel(request.id, outsider)).statusCode).toBe(404);
    const deletion = await submit('deletion');
    expect(deletion.json()).toMatchObject({ kind: 'deletion', status: 'pending_review' });
    expect((await app.inject({ url: path, headers: business })).json().items).toHaveLength(2);
    expect(await acknowledgePrivacyRequest(database, request.id)).toBe('reviewed');
    const reviewed = (await app.inject({ url: path + '/' + request.id, headers: business })).json();
    expect(reviewed).toEqual({ ...request, status: 'reviewed' });
    expect((await submit('export')).json()).toEqual(reviewed);
    const cancelled = await cancel(request.id);
    expect(cancelled.json()).toMatchObject({ status: 'cancelled', cancelledAt: expect.any(String) });
    expect((await cancel(request.id)).json()).toEqual(cancelled.json());
    expect((await app.inject({ url: path, headers: business })).json()).toEqual({ items: [deletion.json()] });
    expect((await submit('export')).json().id).not.toBe(request.id);
    expect(await database.selectFrom('identity_privacy_requests').select('client_id')
      .where('id', '=', request.id).executeTakeFirst()).toEqual({ client_id: 'consumer' });
  } finally { await app.close(); }
});

it('restricts privacy review to operator sessions and preserves the first decision through cancellation', async () => {
  const database = db!;
  const identity = createIdentityService(database);
  const user = await identity.principal({ issuer: 'https://privacy.example.test', subject: randomUUID(), clientId: 'consumer', mfaVerified: false });
  const request = await identity.privacyRequests.submit(user, 'consumer', 'export');
  const racer = await identity.privacyRequests.submit(user, 'consumer', 'deletion');
  const reviewer = 'companion_test_privacy_reviewer';
  const outsider = 'companion_test_privacy_outsider';
  await sql`
    CREATE ROLE companion_test_privacy_reviewer NOLOGIN;
    CREATE ROLE companion_test_privacy_outsider NOLOGIN;
    GRANT EXECUTE ON FUNCTION public.list_pending_privacy_requests(), public.acknowledge_privacy_request(uuid)
      TO companion_test_privacy_reviewer;
  `.execute(database);

  const asActor = <T>(name: string, action: (conn: typeof database) => Promise<T>) =>
    database.connection().execute(async conn => {
      await sql`SET SESSION AUTHORIZATION ${sql.id(name)}`.execute(conn);
      try { return await action(conn); }
      finally { await sql`RESET SESSION AUTHORIZATION`.execute(conn); }
    });
  try {
    await expect(asActor(outsider, listPendingPrivacyRequests)).rejects.toMatchObject({ code: '42501' });
    await expect(asActor(outsider, conn => acknowledgePrivacyRequest(conn, request.id))).rejects.toMatchObject({ code: '42501' });
    await expect(asActor(reviewer, conn => conn.selectFrom('identity_privacy_requests').select('user_id').execute()))
      .rejects.toMatchObject({ code: '42501' });
    const queue = await asActor(reviewer, listPendingPrivacyRequests);
    expect(queue).toContainEqual({ id: request.id, kind: 'export', requestedAt: new Date(request.requestedAt) });
    const acknowledge = (id: string) => asActor(reviewer, conn => acknowledgePrivacyRequest(conn, id));
    expect(await acknowledge(randomUUID())).toBe('not_found');
    const results = await Promise.all([acknowledge(request.id), acknowledge(request.id)]);
    expect(results.sort()).toEqual(['already_reviewed', 'reviewed']);
    const audit = (id: string) => database.selectFrom('identity_privacy_requests').select(['reviewed_at', 'reviewed_by'])
      .where('id', '=', id).executeTakeFirstOrThrow();
    const firstReview = await audit(request.id);
    expect(firstReview).toEqual({ reviewed_at: expect.any(Date), reviewed_by: reviewer });
    expect((await identity.privacyRequests.cancel(user, request.id))?.status).toBe('cancelled');
    expect(await acknowledge(request.id)).toBe('cancelled');
    expect(await audit(request.id)).toEqual(firstReview);

    const [decision, cancellation] = await Promise.all([acknowledge(racer.id), identity.privacyRequests.cancel(user, racer.id)]);
    expect(cancellation?.status).toBe('cancelled');
    expect(await audit(racer.id)).toEqual(decision === 'reviewed'
      ? { reviewed_at: expect.any(Date), reviewed_by: reviewer }
      : { reviewed_at: null, reviewed_by: null });
    expect(await acknowledge(racer.id)).toBe('cancelled');
    expect((await asActor(reviewer, listPendingPrivacyRequests)).map(item => item.id)).not.toContain(request.id);
    expect((await asActor(reviewer, listPendingPrivacyRequests)).map(item => item.id)).not.toContain(racer.id);
  } finally {
    await sql`
      DROP OWNED BY companion_test_privacy_reviewer, companion_test_privacy_outsider;
      DROP ROLE companion_test_privacy_reviewer, companion_test_privacy_outsider;
    `.execute(database);
  }
});

it('lists workspace invitations and serializes privileged revocation against acceptance', async () => {
  const database = db!;
  const app = await createApp(async () => {}, false, {
    service: createIdentityService(database), b2b: new Set(['business']),
    async verifyToken(token) {
      const [subject, clientId] = token.split('.');
      if (!subject || !clientId) throw new Error('Invalid token');
      return { issuer: 'https://team-invitations.example.test', subject, clientId, mfaVerified: true, verifiedEmail: `${subject}@example.test` };
    },
  });
  const headers = (subject: string, client = 'business') => ({ authorization: `Bearer ${subject}.${client}` });
  const root = '/api/v1/organisations';
  const create = async (subject: string) => (await app.inject({
    method: 'POST', url: root, headers: headers(subject), payload: { name: 'Invitations test workspace' },
  })).json().id as string;
  const accept = (subject: string, token: string) => app.inject({
    method: 'POST', url: '/api/v1/invitations/accept', headers: headers(subject), payload: { token },
  });
  try {
    const orgId = await create('lead');
    const otherOrg = await create('outside');
    const path = `${root}/${orgId}/invitations`;
    const invite = async (subject: string, role: 'admin' | 'check_in_staff' = 'check_in_staff') => {
      const response = await app.inject({ method: 'POST', url: path, headers: headers('lead'),
        payload: { email: `${subject}@example.test`, roles: [role], permissions: [] },
      });
      expect(response.statusCode).toBe(201);
      return response.json<{ id: string; token: string; expiresAt: string }>();
    };
    const revoke = (subject: string, id: string, workspace = orgId) => app.inject({
      method: 'DELETE', url: `${root}/${workspace}/invitations/${id}`, headers: headers(subject),
    });
    const admin = await invite('admin', 'admin');
    expect((await accept('admin', admin.token)).statusCode).toBe(200);
    const staff = await invite('staff');
    expect((await accept('staff', staff.token)).statusCode).toBe(200);
    const privileged = await invite('finance-admin', 'admin');
    const pending = await invite('invitee');
    const expired = await invite('late');
    await database.updateTable('organisation_invitations').set({ expires_at: sql<Date>`clock_timestamp() - interval '1 second'` })
      .where('id', '=', expired.id).execute();

    expect((await app.inject({ url: path, headers: headers('lead', 'personal') })).statusCode).toBe(403);
    expect((await app.inject({ url: path, headers: headers('outside') })).statusCode).toBe(404);
    expect((await app.inject({ url: path, headers: headers('staff') })).statusCode).toBe(403);
    expect((await revoke('staff', pending.id)).statusCode).toBe(403);
    expect((await revoke('admin', privileged.id)).statusCode).toBe(403);
    expect((await revoke('outside', pending.id, otherOrg)).statusCode).toBe(204);
    expect((await revoke('admin', staff.id)).statusCode).toBe(409);
    expect((await revoke('admin', expired.id)).statusCode).toBe(204);
    expect((await accept('late', expired.token)).statusCode).toBe(404);

    const list = await app.inject({ url: path, headers: headers('admin') });
    expect(list.headers['cache-control']).toBe('no-store');
    expect(list.json()).toEqual({ items: expect.arrayContaining([
      { id: pending.id, email: 'invitee@example.test', roles: ['check_in_staff'], permissions: [], expiresAt: pending.expiresAt },
      { id: privileged.id, email: 'finance-admin@example.test', roles: ['admin'], permissions: [], expiresAt: privileged.expiresAt },
    ]), nextCursor: null });
    expect(list.json().items).toHaveLength(2);
    expect((await revoke('admin', pending.id)).statusCode).toBe(204);
    expect((await revoke('admin', pending.id)).statusCode).toBe(204);
    expect((await accept('invitee', pending.token)).statusCode).toBe(404);
    const audit = await database.selectFrom('organisation_access_audit').select(['action', 'actor_id'])
      .where('invitation_id', '=', pending.id).orderBy('recorded_at').execute();
    const actor = (await app.inject({ url: '/api/v1/me', headers: headers('admin') })).json().userId;
    expect(audit).toEqual([
      { action: 'team.invited', actor_id: expect.any(String) }, { action: 'team.invitation_revoked', actor_id: actor },
    ]);

    const racing = await invite('racing');
    const [accepted, revoked] = await Promise.all([accept('racing', racing.token), revoke('admin', racing.id)]);
    expect([[200, 409], [404, 204]]).toContainEqual([accepted.statusCode, revoked.statusCode]);
    const events = await database.selectFrom('organisation_access_audit').select('action')
      .where('invitation_id', '=', racing.id).where('action', '!=', 'team.invited').execute();
    expect(events).toEqual([{ action: accepted.statusCode === 200 ? 'team.joined' : 'team.invitation_revoked' }]);

    const owner = (await app.inject({ url: '/api/v1/me', headers: headers('lead') })).json().userId;
    await database.insertInto('organisation_invitations').values(Array.from({ length: 50 }, (_, i) => ({
      token_hash: randomUUID(), organisation_id: orgId, inviter_id: owner, email: `page-${i}@example.test`,
      roles: [], permissions: [], expires_at: sql<Date>`clock_timestamp() + interval '1 hour'`, accepted_at: null,
    }))).execute();
    const page1 = (await app.inject({ url: path, headers: headers('lead') })).json();
    expect(page1.items).toHaveLength(50);
    const page2 = (await app.inject({ url: path + '?after=' + page1.nextCursor, headers: headers('lead') })).json();
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    expect(new Set([...page1.items, ...page2.items].map(item => item.id)).size).toBe(51);
  } finally { await app.close(); }
});

it('queues an encrypted delivery intent atomically and removes it on redemption or revocation', async () => {
  const database = db!;
  const sealer = createInvitationDeliverySealer(Buffer.alloc(32, 7));
  const delivery = createIdentityService(database, sealer);
  const manual = createIdentityService(database);
  const issuer = 'https://invitation-delivery.example.test';
  const owner = await delivery.principal({ issuer, subject: 'owner', clientId: 'business', mfaVerified: true });
  const actor = { userId: owner, mfaVerified: true };
  const org = await delivery.createOrganisation(actor, 'Delivery outbox fixture');
  const invite = (service: ReturnType<typeof createIdentityService>, email: string) =>
    service.invite(org.id, actor, email, { roles: ['check_in_staff'], permissions: [] });
  const queued = (id: string) => database.selectFrom('organisation_invitation_deliveries').selectAll()
    .where('invitation_id', '=', id).executeTakeFirst();

  const disabled = await invite(manual, 'manual@example.test');
  expect(await queued(disabled.id)).toBeUndefined();

  const pending = await invite(delivery, 'pending@example.test');
  const sealedToken = (await queued(pending.id))?.sealed_token;
  if (!sealedToken) throw new Error('Missing queued delivery token.');
  expect(sealedToken.includes(Buffer.from(pending.token, 'utf8'))).toBe(false);
  expect(sealer.open(pending.id, sealedToken)).toBe(pending.token);
  expect(() => sealer.open(randomUUID(), sealedToken)).toThrow();
  const tampered = Buffer.from(sealedToken);
  const last = tampered.length - 1;
  tampered[last] = tampered[last]! ^ 1;
  expect(() => sealer.open(pending.id, tampered)).toThrow();

  const revoked = await invite(delivery, 'revoked@example.test');
  await delivery.revokeInvitation(org.id, actor, revoked.id);
  expect(await queued(revoked.id)).toBeUndefined();
  expect(await database.selectFrom('organisation_invitations').select('id')
    .where('id', '=', revoked.id).executeTakeFirst()).toBeUndefined();

  const member = await delivery.principal({ issuer, subject: 'member', clientId: 'business', mfaVerified: true });
  await delivery.accept({ userId: member, mfaVerified: true }, 'pending@example.test', pending.token);
  expect(await queued(pending.id)).toBeUndefined();
});

it('clears a queued delivery intent when a keyless service redeems the invitation', async () => {
  const database = db!;
  const keyed = createIdentityService(database, createInvitationDeliverySealer(Buffer.alloc(32, 13)));
  const keyless = createIdentityService(database);
  const issuer = 'https://invitation-mixed-config.example.test';
  const owner = await keyed.principal({ issuer, subject: 'owner', clientId: 'business', mfaVerified: true });
  const actor = { userId: owner, mfaVerified: true };
  const org = await keyed.createOrganisation(actor, 'Mixed configuration fixture');
  const pending = await keyed.invite(org.id, actor, 'mixed@example.test', { roles: ['check_in_staff'], permissions: [] });
  const queued = () => database.selectFrom('organisation_invitation_deliveries').select('invitation_id')
    .where('invitation_id', '=', pending.id).executeTakeFirst();
  expect(await queued()).toBeDefined();

  const member = await keyless.principal({ issuer, subject: 'member', clientId: 'business', mfaVerified: true });
  await keyless.accept({ userId: member, mfaVerified: true }, 'mixed@example.test', pending.token);
  expect(await queued()).toBeUndefined();
});

it('rolls back the invitation when the delivery outbox insert fails', async () => {
  const database = db!;
  const sealer = createInvitationDeliverySealer(Buffer.alloc(32, 9));
  const service = createIdentityService(database, sealer);
  const issuer = 'https://invitation-delivery-failure.example.test';
  const owner = await service.principal({ issuer, subject: 'owner', clientId: 'business', mfaVerified: true });
  const actor = { userId: owner, mfaVerified: true };
  const org = await service.createOrganisation(actor, 'Delivery failure fixture');

  await sql`
    CREATE FUNCTION fixture_block_invitation_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture delivery block'; END $$;
    CREATE TRIGGER fixture_block_invitation_delivery BEFORE INSERT ON organisation_invitation_deliveries
      FOR EACH ROW EXECUTE FUNCTION fixture_block_invitation_delivery();
  `.execute(database);
  try {
    await expect(service.invite(org.id, actor, 'blocked@example.test', { roles: ['check_in_staff'], permissions: [] }))
      .rejects.toThrow('fixture delivery block');
  } finally {
    await sql`
      DROP TRIGGER fixture_block_invitation_delivery ON organisation_invitation_deliveries;
      DROP FUNCTION fixture_block_invitation_delivery();
    `.execute(database);
  }
  expect(await database.selectFrom('organisation_invitations').select('id')
    .where('email', '=', 'blocked@example.test').executeTakeFirst()).toBeUndefined();
  expect(await database.selectFrom('organisation_access_audit').select('id')
    .where('organisation_id', '=', org.id).where('action', '=', 'team.invited').execute()).toEqual([]);
});

it('removes expired invitation deliveries in bounded batches under a restricted operator role', async () => {
  const database = db!;
  const ownerId = randomUUID();
  const organisationId = randomUUID();
  await database.insertInto('identity_users').values({ id: ownerId, issuer: 'https://invitation-cleanup.example.test', subject: 'owner' }).execute();
  await database.insertInto('organisations').values({ id: organisationId, name: 'Cleanup fixture', owner_id: ownerId }).execute();
  await database.insertInto('organisation_members').values({
    organisation_id: organisationId, user_id: ownerId, roles: [], permissions: [], active: true, revoked_at: null,
  }).execute();
  await database.insertInto('organisation_access_audit').values({
    id: randomUUID(), organisation_id: organisationId, actor_id: ownerId, action: 'team.invited',
  }).execute();

  const seed = (prefix: string, count: number, offset: string) => sql`
    WITH added AS (
      INSERT INTO organisation_invitations
        (token_hash, organisation_id, inviter_id, email, roles, permissions, expires_at, accepted_at)
      SELECT ${prefix} || '-' || g, ${organisationId}::uuid, ${ownerId}::uuid,
        ${prefix} || '-' || g || '@example.test', '{check_in_staff}'::text[], '{}'::text[],
        clock_timestamp() + ${offset}::interval, NULL
      FROM generate_series(1, ${count}) AS g
      RETURNING id
    )
    INSERT INTO organisation_invitation_deliveries (invitation_id, sealed_token)
    SELECT id, decode('00', 'hex') FROM added
  `.execute(database);
  const queuedForOrg = () => database.selectFrom('organisation_invitation_deliveries as delivery')
    .innerJoin('organisation_invitations as invitation', 'invitation.id', 'delivery.invitation_id')
    .select('delivery.invitation_id').where('invitation.organisation_id', '=', organisationId).execute();

  const beforeSeed = await readInvitationDeliveryQueueStatus(database);
  await seed('expired-a', 105, '-1 hour');
  await seed('pending-b', 3, '48 hours');
  await sql`
    UPDATE organisation_invitation_deliveries AS delivery
       SET queued_at = statement_timestamp() - interval '1 hour'
      FROM organisation_invitations AS invitation
     WHERE invitation.id = delivery.invitation_id
       AND invitation.organisation_id = ${organisationId}::uuid
       AND invitation.token_hash = 'pending-b-1'
  `.execute(database);
  const backlog = await readInvitationDeliveryQueueStatus(database);
  expect(backlog.pending).toBe((BigInt(beforeSeed.pending) + 3n).toString());
  expect(backlog.expired).toBe((BigInt(beforeSeed.expired) + 105n).toString());
  expect(Number(backlog.oldestPendingAgeSeconds)).toBeGreaterThanOrEqual(3_600);
  expect(await queuedForOrg()).toHaveLength(108);

  expect(await cleanupExpiredInvitationDeliveries(database)).toBe(100);
  expect(await cleanupExpiredInvitationDeliveries(database)).toBe(5);
  expect(await cleanupExpiredInvitationDeliveries(database)).toBe(0);
  expect(await queuedForOrg()).toHaveLength(3);
  expect(await database.selectFrom('organisation_invitations').select('id')
    .where('organisation_id', '=', organisationId).execute()).toHaveLength(108);
  expect(await database.selectFrom('organisation_access_audit').select('id')
    .where('organisation_id', '=', organisationId).execute()).toHaveLength(1);

  await seed('expired-c', 12, '-2 hours');
  const concurrent = await Promise.all([
    cleanupExpiredInvitationDeliveries(database),
    cleanupExpiredInvitationDeliveries(database),
  ]);
  expect(concurrent.reduce((sum, deleted) => sum + deleted, 0)).toBe(12);
  expect(await cleanupExpiredInvitationDeliveries(database)).toBe(0);

  await seed('expired-d', 4, '-3 hours');
  await sql`
    CREATE ROLE companion_test_cleanup_operator NOLOGIN;
    CREATE ROLE companion_test_cleanup_outsider NOLOGIN;
    GRANT EXECUTE ON FUNCTION public.cleanup_expired_invitation_deliveries() TO companion_test_cleanup_operator;
    GRANT EXECUTE ON FUNCTION public.invitation_delivery_queue_status() TO companion_test_cleanup_operator;
  `.execute(database);

  const asActor = <T>(name: string, action: (conn: typeof database) => Promise<T>) =>
    database.connection().execute(async conn => {
      // The disposable CI database uses a superuser. Exercise database ACLs under restricted sessions.
      await sql`SET SESSION AUTHORIZATION ${sql.id(name)}`.execute(conn);
      try { return await action(conn); }
      finally { await sql`RESET SESSION AUTHORIZATION`.execute(conn); }
    });
  try {
    await expect(asActor('companion_test_cleanup_outsider', conn =>
      cleanupExpiredInvitationDeliveries(conn))).rejects.toMatchObject({ code: '42501' });
    await expect(asActor('companion_test_cleanup_outsider', conn =>
      readInvitationDeliveryQueueStatus(conn))).rejects.toMatchObject({ code: '42501' });
    await expect(asActor('companion_test_cleanup_outsider', conn =>
      sql`SELECT count(*) FROM public.organisation_invitation_deliveries`.execute(conn)))
      .rejects.toMatchObject({ code: '42501' });
    await expect(asActor('companion_test_cleanup_operator', conn =>
      sql`SELECT count(*) FROM public.organisation_invitation_deliveries`.execute(conn)))
      .rejects.toMatchObject({ code: '42501' });
    await expect(asActor('companion_test_cleanup_operator', conn =>
      readInvitationDeliveryQueueStatus(conn))).resolves.toMatchObject({ expired: '4' });
    await expect(asActor('companion_test_cleanup_operator', conn =>
      cleanupExpiredInvitationDeliveries(conn))).resolves.toBe(4);
  } finally {
    await sql`
      DROP OWNED BY companion_test_cleanup_operator, companion_test_cleanup_outsider;
      DROP ROLE companion_test_cleanup_operator, companion_test_cleanup_outsider;
    `.execute(database);
  }
});

it('authorizes marketing delivery only from the latest explicit grant with the current notice', async () => {
  const database = db!;
  const service = createIdentityService(database);
  const owner = await service.principal({ issuer: 'https://consent-delivery.example.test', subject: randomUUID(), clientId: 'consumer', mfaVerified: false });
  const other = await service.principal({ issuer: 'https://consent-delivery.example.test', subject: randomUUID(), clientId: 'consumer', mfaVerified: false });
  const { personal } = service;
  const noticeVersion = (await personal.privacy(owner)).noticeVersion;
  const submit = vi.fn(async (userId: string, channel: string) => ({ userId, channel }));

  for (const channel of ['email', 'sms', 'whatsapp', 'push'] as const) {
    expect(await personal.hasMarketingConsent(owner, channel)).toBe(false);
  }
  expect(await personal.hasMarketingConsent(other, 'email')).toBe(false);

  await personal.setMarketingConsent(other, 'consumer', 'email', true, noticeVersion);
  expect(await personal.hasMarketingConsent(other, 'email')).toBe(true);
  expect(await personal.hasMarketingConsent(owner, 'email')).toBe(false);
  await expect(personal.submitMarketingWithConsent(owner, 'email', submit)).resolves.toEqual({ status: 'denied' });
  expect(submit).not.toHaveBeenCalled();

  await personal.setMarketingConsent(owner, 'consumer', 'email', true, noticeVersion);
  expect(await personal.hasMarketingConsent(owner, 'email')).toBe(true);
  expect(await personal.hasMarketingConsent(owner, 'sms')).toBe(false);
  await expect(personal.submitMarketingWithConsent(owner, 'sms', submit)).resolves.toEqual({ status: 'denied' });
  await expect(personal.submitMarketingWithConsent(owner, 'email', submit)).resolves.toEqual({
    status: 'submitted', result: { userId: owner, channel: 'email' },
  });
  expect(submit).toHaveBeenCalledExactlyOnceWith(owner, 'email');

  const providerFailure = new Error('Provider boundary failed.');
  submit.mockReset().mockRejectedValueOnce(providerFailure);
  await expect(personal.submitMarketingWithConsent(owner, 'email', submit)).rejects.toBe(providerFailure);
  expect(submit).toHaveBeenCalledExactlyOnceWith(owner, 'email');

  await personal.setMarketingConsent(owner, 'consumer', 'email', false);
  expect(await personal.hasMarketingConsent(owner, 'email')).toBe(false);
  submit.mockClear();
  await expect(personal.submitMarketingWithConsent(owner, 'email', submit)).resolves.toEqual({ status: 'denied' });

  const staleGrant = { user_id: owner, client_id: 'consumer', channel: 'email' as const, granted: true, notice_version: 'marketing-v0' };
  await database.insertInto('identity_marketing_consent').values(staleGrant).execute();
  expect(await personal.hasMarketingConsent(owner, 'email')).toBe(false);
  await expect(personal.submitMarketingWithConsent(owner, 'email', submit)).resolves.toEqual({ status: 'denied' });
  await personal.setMarketingConsent(owner, 'consumer', 'email', true, noticeVersion);
  expect(await personal.hasMarketingConsent(owner, 'email')).toBe(true);
  await database.insertInto('identity_marketing_consent').values(staleGrant).execute();
  expect(await personal.hasMarketingConsent(owner, 'email')).toBe(false);

  const unreachable = createDatabase('postgresql://127.0.0.1:1/consent_unreachable', 1);
  try {
    await expect(createIdentityService(unreachable).personal.hasMarketingConsent(owner, 'email')).rejects.toThrow();
    await expect(createIdentityService(unreachable).personal.submitMarketingWithConsent(owner, 'email', submit)).rejects.toThrow();
    expect(submit).not.toHaveBeenCalled();
  } finally { await unreachable.destroy(); }
});
