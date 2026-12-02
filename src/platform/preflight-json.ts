const maxResponseBytes = 1024 * 1024;

export class PreflightResponseError extends Error {
  constructor() {
    super('Preflight endpoint did not return a usable JSON response.');
  }
}

export async function fetchPreflightJson(url: URL, request: typeof fetch = fetch): Promise<unknown> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await request(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
      headers: { accept: 'application/json' },
    });
    reader = response.body?.getReader();
    if (!response.ok || !reader) throw new Error('Expected a JSON response.');

    const chunks: Uint8Array[] = [];
    let receivedBytes = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      receivedBytes += chunk.value.length;
      if (receivedBytes > maxResponseBytes) throw new Error('Response exceeds the size limit.');
      chunks.push(chunk.value);
    }

    const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, receivedBytes));
    return JSON.parse(body) as unknown;
  } catch {
    throw new PreflightResponseError();
  } finally {
    if (reader) {
      // Close unread responses without replacing the preflight result with a cancellation error.
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}
