import { readFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/platform/http.js';
import type { DiscoveryRoutes } from '../../src/modules/discovery/routes.js';
import type { EventRoutes } from '../../src/modules/events/routes.js';
import type { IdentityRoutes } from '../../src/modules/identity/routes.js';
import type { ProviderInboxRoutes } from '../../src/modules/commerce/provider-inbox/routes.js';
import { readRazorpayInboxConfig } from '../../src/modules/commerce/provider-inbox/razorpay.js';

const trackerSource = new URL('../../docs/project-progress/tracker.json', import.meta.url);

// Registration only stores these collaborators; handlers are never invoked by the
// documentation checks, so deliberately failing stubs make accidental traffic loud.
const identity: IdentityRoutes = {
  service: {} as IdentityRoutes['service'],
  verifyToken: async () => { throw new Error('Identity verification is not exercised by this test.'); },
  b2b: new Set(['b2b-client']),
};
const events: EventRoutes = {
  service: {} as EventRoutes['service'],
  businessActor: async () => { throw new Error('Event authorization is not exercised by this test.'); },
};
const discovery: DiscoveryRoutes = {
  search: async () => { throw new Error('Public search is not exercised by this test.'); },
};
const providerInbox: ProviderInboxRoutes = {
  config: readRazorpayInboxConfig({
    RAZORPAY_WEBHOOK_ACCOUNT_ID: 'acc_contractfixture',
    RAZORPAY_WEBHOOK_SECRET: 'contract-fixture-secret',
  })!,
  accept: async () => { throw new Error('Webhook intake is not exercised by this test.'); },
};

it('serves Swagger UI and documents only the configured modules, dashboard and tracker', async () => {
  const checkDatabase = vi.fn(async () => {});
  const app = await createApp(checkDatabase, false, identity, undefined, providerInbox, discovery, events, { docsEnabled: true });
  try {
    const ui = await app.inject('/docs/');
    expect(ui.statusCode).toBe(200);
    expect(ui.headers['content-type']).toContain('text/html');
    expect(ui.headers['content-security-policy']).toContain("default-src 'self'");
    expect(ui.body).toContain('swagger-initializer.js');
    const asset = await app.inject('/docs/static/swagger-ui-bundle.js');
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toContain('javascript');

    const openapi = await app.inject('/docs/json');
    expect(openapi.statusCode).toBe(200);
    expect(openapi.headers['content-type']).toContain('application/json');
    expect(openapi.json()).toMatchObject({
      openapi: expect.stringMatching(/^3\./),
      info: { title: 'Companion Backend' },
    });
    const paths = openapi.json().paths;
    expect(paths).not.toHaveProperty('/docs/json');

    // Representative routes from every module enabled for this deployment.
    expect(paths['/health/live']).toHaveProperty('get');
    expect(paths['/api/v1/me']).toHaveProperty('get');
    expect(paths['/api/v1/events/{id}']).toHaveProperty('get');
    expect(paths['/api/v1/search']).toHaveProperty('get');
    expect(paths['/api/v1/payment-webhooks/razorpay']).toHaveProperty('post');

    // The dashboard and tracker are registered together with API documentation.
    expect(paths).toMatchObject({
      '/project-progress': { get: { responses: {
        200: { content: { 'text/html': { schema: { type: 'string' } } } },
        503: { content: { 'application/json': { schema: expect.anything() } } },
      } } },
      '/api/v1/project-progress': { get: { responses: {
        200: { content: { 'application/json': { schema: { properties: { phases: expect.anything(), tasks: expect.anything() } } } } },
        503: { content: { 'application/json': { schema: expect.anything() } } },
      } } },
    });

    const dashboard = await app.inject('/project-progress');
    expect(dashboard.statusCode).toBe(200);
    expect(dashboard.headers['content-type']).toContain('text/html');
    const nonce = /script-src 'nonce-([^']+)'/.exec(String(dashboard.headers['content-security-policy']))?.[1];
    expect(nonce).toBeTruthy();
    expect(dashboard.body).toContain('<script nonce="' + nonce + '">');
    expect(dashboard.body).toContain('Progress by phase');

    const tracker = await app.inject('/api/v1/project-progress');
    expect(tracker.statusCode).toBe(200);
    expect(tracker.headers['cache-control']).toBe('no-store');

    // Compare against the checked-in tracker dynamically instead of pinning IDs or counts.
    const source: { tasks: { status: string }[] } = JSON.parse(await readFile(trackerSource, 'utf8'));
    expect(tracker.json()).toEqual(source);

    const usedStatuses = [...new Set(source.tasks.map(task => task.status))];
    expect(usedStatuses.length).toBeGreaterThan(0);
    const statusSchema = paths['/api/v1/project-progress'].get
      .responses['200'].content['application/json'].schema.properties.tasks.items.properties.status;
    expect(statusSchema).toMatchObject({
      type: 'string',
      enum: ['completed', 'in_progress', 'pending'],
      description: expect.stringContaining('A local check can be completed while its staging rollout is still open.'),
    });
    expect(statusSchema.enum).toEqual(expect.arrayContaining(usedStatuses));
    const summary = paths['/api/v1/project-progress'].get
      .responses['200'].content['application/json'].schema.properties.tasks.items.properties.summary;
    expect(summary.description).toContain('remaining prerequisite');
    expect(checkDatabase).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

it('omits disabled optional module routes from the generated document', async () => {
  const app = await createApp(async () => {}, false, undefined, undefined, undefined, undefined, undefined, { docsEnabled: true });
  try {
    const openapi = await app.inject('/docs/json');
    expect(openapi.statusCode).toBe(200);
    const paths = openapi.json().paths;
    for (const path of ['/api/v1/me', '/api/v1/events/{id}', '/api/v1/search', '/api/v1/payment-webhooks/razorpay']) {
      expect(paths, path).not.toHaveProperty(path);
    }
    expect(paths['/health/live']).toHaveProperty('get');
    expect(paths['/project-progress']).toHaveProperty('get');
    expect(paths['/api/v1/project-progress']).toHaveProperty('get');
  } finally {
    await app.close();
  }
});

it('keeps API documentation, the dashboard and the tracker feed off unless enabled', async () => {
  const app = await createApp(async () => {}, false, identity, undefined, providerInbox, discovery, events);
  try {
    expect((await app.inject('/docs/')).statusCode).toBe(404);
    expect((await app.inject('/docs/json')).statusCode).toBe(404);
    expect((await app.inject('/project-progress')).statusCode).toBe(404);
    expect((await app.inject('/api/v1/project-progress')).statusCode).toBe(404);
    expect((await app.inject('/health/live')).statusCode).toBe(200);
  } finally {
    await app.close();
  }
});
