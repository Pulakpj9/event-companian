import type { EventRoutes } from './modules/events/routes.js';
import { createEventsService } from './modules/events/service.js';
import { createRequestActor } from './modules/identity/routes.js';
import { searchPublicDocuments } from './modules/discovery/public-search.js';
import { readRazorpayInboxConfig } from './modules/commerce/provider-inbox/razorpay.js';
import { acceptPaymentObservation } from './modules/commerce/provider-inbox/store.js';
import { createApiMetrics, registerPoolMetrics } from './platform/metrics.js';
import { serveMetrics } from './platform/metrics-server.js';
import { readApiConfig, readDatabaseConfig, readMetricsPort } from './platform/config.js';
import { createDatabase } from './platform/database.js';
import { createApp } from './platform/http.js';
import { createReadinessCheck } from './platform/readiness.js';
import { createIdentityService } from './modules/identity/service.js';
import { createInvitationDeliverySealer, readInvitationDeliveryKey } from './modules/identity/invitation-delivery.js';
import { createTokenVerifier, readIdentityConfig } from './modules/identity/tokens.js';

class ApiPortInUseError extends Error {
  constructor(setting: 'PORT' | 'API_METRICS_PORT', port: number) {
    super(`(EADDRINUSE) ${setting}=${port} is already in use. Stop the process using it or choose a free port.`);
  }
}

async function listenOnConfiguredPort<T>(setting: 'PORT' | 'API_METRICS_PORT', port: number, listen: () => Promise<T>): Promise<T> {
  try {
    return await listen();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') {
      throw new ApiPortInUseError(setting, port);
    }
    throw error;
  }
}

async function main() {
  const { host, port, docsEnabled } = readApiConfig(process.env);
  const { DATABASE_URL, DB_POOL_SIZE } = readDatabaseConfig(process.env);
  const razorpay = readRazorpayInboxConfig(process.env);
  const auth = readIdentityConfig(process.env);
  const deliveryKey = readInvitationDeliveryKey(process.env);
  if (deliveryKey && !auth) {
    throw new Error('INVITATION_DELIVERY_ENCRYPTION_KEY requires the Identity configuration.');
  }
  const invitationDelivery = deliveryKey ? createInvitationDeliverySealer(deliveryKey) : undefined;
  const metricsPort = readMetricsPort(process.env.API_METRICS_PORT, 'API_METRICS_PORT');
  const metrics = metricsPort ? createApiMetrics() : undefined;
  const db = createDatabase(DATABASE_URL, DB_POOL_SIZE, metrics && (readPool => registerPoolMetrics(metrics.registry, readPool)));
  let closeMetrics: (() => Promise<void>) | undefined;

  try {
    const identity = auth && { service: createIdentityService(db, invitationDelivery), verifyToken: createTokenVerifier(auth), b2b: auth.b2b, acrValues: auth.privilegedAcr };
    const actor = identity && createRequestActor(identity);
    const events: EventRoutes | undefined = identity && actor && {
      service: createEventsService(db, identity.service),
      businessActor: (request, reply) => actor(request, reply, true),
      acrValues: identity.acrValues,
    };
    const app = await createApp(createReadinessCheck(db, {
      identity: Boolean(identity),
      events: Boolean(events),
      providerInbox: Boolean(razorpay),
    }), true, identity, metrics, razorpay && { config: razorpay, accept: event => acceptPaymentObservation(db, event) }, {
      search: (query, kind) => searchPublicDocuments(db, query, kind),
    }, events, { docsEnabled });
    const stop = () => {
      void app.close().catch(() => {
        console.error('API shutdown failed.');
        process.exitCode = 1;
      });
    };
    app.addHook('onClose', async () => {
      try { await closeMetrics?.(); } finally { await db.destroy(); }
    });
    if (metrics && metricsPort) {
      const listener = await listenOnConfiguredPort('API_METRICS_PORT', metricsPort, () => serveMetrics(metrics.registry, metricsPort));
      closeMetrics = listener.close;
    }
    await listenOnConfiguredPort('PORT', port, () => app.listen({ host, port }));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    try { await closeMetrics?.(); } finally { await db.destroy(); }
    throw error;
  }
}

main().catch((error: unknown) => {
  const detail = error instanceof ApiPortInUseError ? error.message : error instanceof Error ? error.name : 'Unknown';
  console.error('API startup failed.', detail);
  process.exitCode = 1;
});
