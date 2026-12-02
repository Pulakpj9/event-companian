import { expect, it, vi } from 'vitest';
import { fetchPreflightJson } from '../../src/platform/preflight-json.js';

const endpoint = new URL('https://preflight.example.test/metadata');
const unavailable = 'Preflight endpoint did not return a usable JSON response.';

it('requests JSON with redirects disabled and a request deadline', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ valid: true }));
  await expect(fetchPreflightJson(endpoint, request)).resolves.toEqual({ valid: true });
  expect(request).toHaveBeenCalledExactlyOnceWith(endpoint, {
    redirect: 'error',
    signal: expect.any(AbortSignal),
    headers: { accept: 'application/json' },
  });
});

it('rejects oversized streamed bodies and cancels the download', async () => {
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(1024 * 1024));
      controller.enqueue(new Uint8Array(1));
    },
    cancel,
  }));
  await expect(fetchPreflightJson(endpoint, async () => response)).rejects.toThrow(unavailable);
  expect(cancel).toHaveBeenCalledOnce();
});

it('returns a fixed error for HTTP, decoding, and transport failures', async () => {
  for (const response of [new Response('provider details', { status: 503 }), new Response('provider details')]) {
    await expect(fetchPreflightJson(endpoint, async () => response)).rejects.toThrow(unavailable);
  }
  await expect(fetchPreflightJson(endpoint, async () => {
    throw new Error('provider details');
  })).rejects.toThrow(unavailable);
});
