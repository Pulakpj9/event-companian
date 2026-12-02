import { setTimeout } from 'node:timers/promises';
import type { Kysely } from 'kysely';
import type { PlatformDatabase } from '../../platform/database.js';
import type { InvitationDeliverySealer } from './invitation-delivery.js';
import {
  processNextInvitationDelivery,
  type InvitationDeliverySubmissionAdapter,
  type InvitationDeliverySubmissionResult,
} from './invitation-delivery-processor.js';
import {
  listInvitationDeliveryReconciliationCandidates,
  reconcileInvitationDeliverySubmission,
  type InvitationDeliveryReconciliationLookup,
  type InvitationDeliveryReconciliationResult,
} from './invitation-delivery-reconciliation.js';

const loopDelayMs = 1_000;
const reconciliationIntervalMs = 5_000;

export interface InvitationDeliveryWorkerGateway {
  submit: InvitationDeliverySubmissionAdapter;
  lookup: InvitationDeliveryReconciliationLookup;
}

export type InvitationDeliveryWorkerObserver = (
  operation: 'submission' | 'reconciliation',
  outcome: InvitationDeliverySubmissionResult | InvitationDeliveryReconciliationResult,
) => void;

export async function runInvitationDeliveryWorker(
  db: Kysely<PlatformDatabase>,
  sealer: Pick<InvitationDeliverySealer, 'open'>,
  gateway: InvitationDeliveryWorkerGateway,
  signal: AbortSignal,
  observe?: InvitationDeliveryWorkerObserver,
): Promise<void> {
  function operationSignal(deadline: AbortSignal) {
    const combined = AbortSignal.any([signal, deadline]);
    combined.throwIfAborted();
    return combined;
  }

  const submit: InvitationDeliverySubmissionAdapter = request =>
    gateway.submit({ ...request, signal: operationSignal(request.signal) });
  const lookup: InvitationDeliveryReconciliationLookup = request =>
    gateway.lookup({ ...request, signal: operationSignal(request.signal) });

  let cursor: string | undefined;
  let nextReconciliationAt = 0;
  while (!signal.aborted) {
    const submission = await processNextInvitationDelivery(db, sealer, submit);
    if (submission !== 'idle') observe?.('submission', submission);
    if (submission === 'preparation_failed') throw new Error('Invitation preparation failed.');

    if (!signal.aborted && performance.now() >= nextReconciliationAt) {
      nextReconciliationAt = performance.now() + reconciliationIntervalMs;
      const [candidate] = await listInvitationDeliveryReconciliationCandidates(db, cursor, 1);
      cursor = candidate?.invitationId;
      if (candidate && !signal.aborted) {
        const result = await reconcileInvitationDeliverySubmission(db, candidate, lookup);
        observe?.('reconciliation', result);
      }
    }

    if (signal.aborted) break;
    try {
      await setTimeout(loopDelayMs, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
}
