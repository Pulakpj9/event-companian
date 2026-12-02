import { readDatabaseConfig, readMetricsPort } from './platform/config.js';
import { createDatabase } from './platform/database.js';
import { serveMetrics } from './platform/metrics-server.js';
import {
  createInvitationDeliverySealer,
  readInvitationDeliveryKey,
} from './modules/identity/invitation-delivery.js';
import { runInvitationDeliveryWorker } from './modules/identity/invitation-delivery-worker.js';
import {
  createInvitationGateway,
  readInvitationGatewayConfig,
} from './modules/identity/invitation-delivery-gateway.js';
import { createInvitationDeliveryMetrics } from './modules/identity/invitation-delivery-metrics.js';

async function main() {
  const { DATABASE_URL, DB_POOL_SIZE } = readDatabaseConfig(process.env);
  const metricsPort = readMetricsPort(process.env.INVITATION_WORKER_METRICS_PORT, 'INVITATION_WORKER_METRICS_PORT');
  const metrics = metricsPort ? createInvitationDeliveryMetrics() : undefined;
  const gateway = createInvitationGateway(readInvitationGatewayConfig(process.env));
  const key = readInvitationDeliveryKey(process.env);
  if (key === undefined) {
    throw new Error('Set INVITATION_DELIVERY_ENCRYPTION_KEY to a canonical base64-encoded 32-byte key.');
  }
  const sealer = createInvitationDeliverySealer(key);
  const db = createDatabase(DATABASE_URL, DB_POOL_SIZE);
  let closeMetrics: (() => Promise<void>) | undefined;
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());

  try {
    await db.selectFrom('organisation_invitation_deliveries')
      .select('submission_token')
      .limit(0)
      .execute();
    if (metrics && metricsPort) closeMetrics = (await serveMetrics(metrics.registry, metricsPort)).close;
    console.info('Invitation delivery worker started.');
    await runInvitationDeliveryWorker(db, sealer, gateway, stop.signal, (operation, outcome) => {
      console.info('Invitation delivery work.', operation, outcome);
      metrics?.observe(operation, outcome);
    });
  } finally {
    try { await closeMetrics?.(); } finally { await db.destroy(); }
  }
}

main().catch(() => {
  console.error('Invitation delivery worker failed. Check worker configuration, gateway settings and migrations.');
  process.exitCode = 1;
});
