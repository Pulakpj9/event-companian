import { once } from 'node:events';
import { createServer } from 'node:net';
import { expect, it, vi } from 'vitest';

it.each(['API_METRICS_PORT', 'PORT'] as const)('reports an occupied %s and exits with an error', async setting => {
  const occupied = createServer().listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  const address = occupied.address();
  const exitCode = process.exitCode;
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener.');
    vi.stubEnv('HOST', '127.0.0.1');
    vi.stubEnv('PORT', String(address.port));
    vi.stubEnv('API_DOCS_ENABLED', 'false');
    vi.stubEnv('API_METRICS_PORT', setting === 'API_METRICS_PORT' ? String(address.port) : undefined);
    vi.stubEnv('DATABASE_URL', 'postgresql://localhost/unused');
    vi.stubEnv('DB_POOL_SIZE', '1');
    for (const key of [
      'AUTH_ISSUER', 'AUTH_JWKS_URL', 'AUTH_AUDIENCE', 'AUTH_B2C_CLIENT_IDS', 'AUTH_B2B_CLIENT_IDS',
      'AUTH_PRIVILEGED_ACR', 'INVITATION_DELIVERY_ENCRYPTION_KEY', 'RAZORPAY_WEBHOOK_ACCOUNT_ID',
      'RAZORPAY_WEBHOOK_SECRET', 'RAZORPAY_WEBHOOK_PREVIOUS_SECRET',
    ]) vi.stubEnv(key, undefined);

    vi.resetModules();
    await import('../../src/api.js');
    await vi.waitFor(() => expect(stderr).toHaveBeenCalled(), { timeout: 5_000 });
    expect(stderr).toHaveBeenCalledWith('API startup failed.',
      `(EADDRINUSE) ${setting}=${address.port} is already in use. Stop the process using it or choose a free port.`);
    expect(process.exitCode).toBe(1);
  } finally {
    process.exitCode = exitCode;
    stderr.mockRestore();
    vi.unstubAllEnvs();
    await new Promise<void>((resolve, reject) => occupied.close(error => error ? reject(error) : resolve()));
  }
}, 30_000);
