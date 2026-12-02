import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/platform/http.js';
import type { DiscoveryRoutes } from '../../src/modules/discovery/routes.js';

it('returns public search fields and rejects blank or unsupported filters', async () => {
  const id = '248dcb44-4906-44e0-ae52-fe887685197b';
  const search = vi.fn<DiscoveryRoutes['search']>(async () => [
    { id, kind: 'event', title: 'Public event', summary: null, privateNotes: 'excluded' },
  ]);
  const app = await createApp(async () => {}, false, undefined, undefined, undefined, { search });
  try {
    expect((await app.inject('/api/v1/search?q=%20')).statusCode).toBe(400);
    expect((await app.inject('/api/v1/search?q=event&kind=private')).statusCode).toBe(400);
    expect((await app.inject('/api/v1/search?q=' + 'a'.repeat(121))).statusCode).toBe(400);
    const response = await app.inject('/api/v1/search?q=event&kind=event');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ items: [{ id, kind: 'event', title: 'Public event', summary: null }] });
    expect(search).toHaveBeenCalledExactlyOnceWith('event', 'event');
  } finally { await app.close(); }
});

it('returns a generic dependency error when search is unavailable', async () => {
  const app = await createApp(async () => {}, false, undefined, undefined, undefined, {
    async search() { throw new Error('database details'); },
  });
  try {
    const response = await app.inject('/api/v1/search?q=event');
    expect(response.statusCode).toBe(503);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ message: 'Search unavailable.' });
  } finally { await app.close(); }
});

it('emits message-only validation errors with no-store caching', async () => {
  const app = await createApp(async () => {}, false, undefined, undefined, undefined, {
    search: vi.fn(async () => []),
  });
  try {
    const badRequest = await app.inject('/api/v1/search?q=%20');
    expect(badRequest.statusCode).toBe(400);
    expect(Object.keys(badRequest.json())).toEqual(['message']);
    expect(badRequest.headers['cache-control']).toBe('no-store');

    const missingQuery = await app.inject('/api/v1/search');
    expect(missingQuery.statusCode).toBe(400);
    expect(Object.keys(missingQuery.json())).toEqual(['message']);
  } finally { await app.close(); }
});

it('documents the public search contract in the generated OpenAPI document', async () => {
  const app = await createApp(async () => {}, false, undefined, undefined, undefined, {
    search: vi.fn(async () => []),
  }, undefined, { docsEnabled: true });
  try {
    const openapi = await app.inject('/docs/json');
    expect(openapi.statusCode).toBe(200);
    const operation = openapi.json().paths['/api/v1/search'].get;
    expect(operation).toBeDefined();
    expect(operation.description).toContain('No bearer authentication');
    expect(operation.security).toBeUndefined();
    expect(operation.requestBody).toBeUndefined();

    const parameters = Object.fromEntries(operation.parameters.map((p: { name: string }) => [p.name, p]));
    expect(parameters.q.required).toBe(true);
    expect(parameters.q.schema).toMatchObject({ type: 'string', minLength: 1, maxLength: 120 });
    expect(parameters.q.schema.pattern).toBeTruthy();
    expect(JSON.stringify(parameters.q)).toContain('non-whitespace');
    expect(parameters.kind.required).toBe(false);
    expect(parameters.kind.schema.enum).toEqual(['event', 'listing']);

    expect(Object.keys(operation.responses)).toEqual(expect.arrayContaining(['200', '400', '503']));
    for (const code of ['200', '400', '503']) {
      const response = operation.responses[code];
      expect(response.description).not.toBe('Default Response');
      expect(response.headers['Cache-Control'].schema.type).toBe('string');
      expect(response.headers['Cache-Control'].description).toContain('no-store');
    }

    const ok = operation.responses['200'];
    const item = ok.content['application/json'].schema.properties.items;
    expect(item.maxItems).toBe(25);
    expect(item.items.required).toEqual(expect.arrayContaining(['id', 'kind', 'title', 'summary']));
    expect(item.items.properties.summary.nullable).toBe(true);
    expect(item.items.properties.id.format).toBe('uuid');
    expect(Object.keys(item.items.properties)).toEqual(['id', 'kind', 'title', 'summary']);

    for (const code of ['400', '503']) {
      const schema = operation.responses[code].content['application/json'].schema;
      expect(Object.keys(schema.properties)).toEqual(['message']);
      expect(schema.required).toEqual(['message']);
    }
    expect(operation.responses['400'].description).toContain('q');
    expect(operation.responses['503'].description).toContain('unavailable');
  } finally { await app.close(); }
});
