import metricsClient from '@prometheus-io/client';
import type { InvitationDeliveryWorkerObserver } from './invitation-delivery-worker.js';

const { Registry, Counter } = metricsClient;

// The observer signature admits 'idle' and every submission/reconciliation
// result, but only these pairs are real outcomes. Anything else is dropped so
// no unexpected series can be exported.
const operationOutcomes = {
  submission: ['confirmed', 'stale', 'preparation_failed', 'uncertain'],
  reconciliation: ['confirmed', 'stale', 'uncertain'],
} as const;

export function createInvitationDeliveryMetrics() {
  const registry = new Registry();
  const outcomes = new Counter({
    name: 'companion_invitation_delivery_outcomes_total',
    help: 'Observed invitation delivery worker outcomes in this process.',
    labelNames: ['operation', 'outcome'],
    registers: [registry],
  });
  const validPairs = new Set<string>();
  for (const [operation, list] of Object.entries(operationOutcomes)) {
    for (const outcome of list) {
      validPairs.add(operation + ':' + outcome);
      outcomes.inc({ operation, outcome }, 0);
    }
  }
  const observe: InvitationDeliveryWorkerObserver = (operation, outcome) => {
    if (validPairs.has(operation + ':' + outcome)) outcomes.inc({ operation, outcome });
  };
  return { registry, observe };
}
