import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/platform/http.js';

it('serves both health probes and documents their response schemas', async () => {
  const check = vi.fn(async () => {});
  const app = await createApp(check);
  try {
    const live = await app.inject('/health/live');
    expect(live.statusCode).toBe(200);
    expect(live.json()).toEqual({ status: 'ok' });
    expect(check).not.toHaveBeenCalled();
    const ready = await app.inject('/health/ready');
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toEqual({ status: 'ready' });
    expect((await app.inject('/docs/')).statusCode).toBe(404);
    expect((await app.inject('/docs/json')).statusCode).toBe(404);
    expect((await app.inject('/project-progress')).statusCode).toBe(404);
    expect((await app.inject('/api/v1/project-progress')).statusCode).toBe(404);
    const spec = app.swagger();
    expect(spec.paths).toMatchObject({
      '/health/live': { get: {
        description: expect.stringContaining('Liveness probe'),
        responses: { 200: { description: expect.any(String) } },
      } },
      '/health/ready': { get: {
        description: expect.stringContaining('Readiness probe'),
        responses: {
          200: { description: expect.stringContaining('PostgreSQL') },
          503: { description: expect.stringContaining('missing') },
        },
      } },
    });
  } finally {
    await app.close();
  }
});

it('returns a generic unavailable response without exposing database details', async () => {
  const app = await createApp(async () => { throw new Error('internal database detail'); });
  try {
    const ready = await app.inject('/health/ready');
    expect(ready.statusCode).toBe(503);
    expect(ready.json()).toEqual({ status: 'unavailable' });
  } finally {
    await app.close();
  }
});
