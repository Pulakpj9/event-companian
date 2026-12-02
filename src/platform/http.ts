import { registerProviderInbox } from '../modules/commerce/provider-inbox/routes.js';
import type { ProviderInboxRoutes } from '../modules/commerce/provider-inbox/routes.js';
import { registerDiscoveryRoutes } from '../modules/discovery/routes.js';
import type { DiscoveryRoutes } from '../modules/discovery/routes.js';
import { registerEventRoutes } from '../modules/events/routes.js';
import type { EventRoutes } from '../modules/events/routes.js';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import Fastify from 'fastify';
import { Type } from 'typebox';
import { registerIdentityRoutes } from '../modules/identity/routes.js';
import type { IdentityRoutes } from '../modules/identity/routes.js';
import type { createApiMetrics } from './metrics.js';
import { registerProjectProgress } from './project-progress.js';

const status = <T extends string>(value: T, description: string) =>
  ({ ...Type.Object({ status: Type.Literal(value) }), description });

export async function createApp(checkDatabase: () => Promise<void>, logger = false, identity?: IdentityRoutes, metrics?: ReturnType<typeof createApiMetrics>, providerInbox?: ProviderInboxRoutes, discovery?: DiscoveryRoutes, events?: EventRoutes, { docsEnabled = false } = {}) {
  const app = Fastify({ logger }).withTypeProvider<TypeBoxTypeProvider>();
  if (metrics) app.addHook('onResponse', async (request, reply) => {
    metrics.observe(request.routeOptions.url, request.method, reply.statusCode, reply.elapsedTime);
  });
  await app.register(swagger, {
    openapi: { info: { title: 'Companion Backend', version: '0.1.0' }, components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } } },
  });

  if (docsEnabled) {
    await app.register(swaggerUi, {
      routePrefix: '/docs',
      staticCSP: true,
      uiConfig: { validatorUrl: null, persistAuthorization: false },
    });
    await app.register(registerProjectProgress, {});
  }

  app.get('/health/live', {
    schema: {
      description: 'Liveness probe. Reports that the process is serving requests; it does not check dependencies.',
      response: { 200: status('ok', 'The API process is alive.') },
    },
  }, async () => ({ status: 'ok' as const }));

  app.get('/health/ready', {
    schema: {
      description: 'Readiness probe. Runs bounded SELECT ... LIMIT 0 checks against PostgreSQL for the baseline platform relations and every relation required by the enabled API modules, including migration-added columns. It does not contact the identity provider or payment provider and performs no writes, so it cannot detect IdP reachability, permission problems beyond query planning, or schema drift outside the probed columns.',
      response: {
        200: status('ready', 'All required PostgreSQL relations and columns exist and are selectable.'),
        503: status('unavailable', 'A required PostgreSQL relation or column is missing or the database is unreachable. The body carries no internal detail.'),
      },
    },
  }, async (request, reply) => {
    try {
      await checkDatabase();
      return reply.code(200).send({ status: 'ready' });
    } catch (error) {
      request.log.warn({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'PostgreSQL readiness check failed');
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  if (identity) await app.register(registerIdentityRoutes, identity);
  if (providerInbox) await app.register(registerProviderInbox, providerInbox);
  if (discovery) await app.register(registerDiscoveryRoutes, discovery);
  if (events) await app.register(registerEventRoutes, events);
  return app;
}
