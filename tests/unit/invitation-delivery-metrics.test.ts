import { createConnection } from 'node:net';
import { expect, it } from 'vitest';
import { createInvitationDeliveryMetrics } from '../../src/modules/identity/invitation-delivery-metrics.js';
import { serveMetrics } from '../../src/platform/metrics-server.js';

it('exports exactly the seven seeded outcome series over loopback and ignores invalid pairs', async () => {
  const metrics = createInvitationDeliveryMetrics();
  const listener = await serveMetrics(metrics.registry, 0);
  const { observe } = metrics;
  const scrape = async () => {
    const response = await fetch('http://127.0.0.1:' + listener.port + '/metrics', { signal: AbortSignal.timeout(2_000) });
    expect(response.status).toBe(200);
    return (await response.text()).split('\n').filter(line => line.startsWith('companion_invitation_delivery_outcomes_total{'));
  };
  try {
    const seeded = await scrape();
    expect(seeded).toHaveLength(7);
    expect(seeded.every(line => line.endsWith('} 0'))).toBe(true);

    observe('submission', 'confirmed');
    observe('submission', 'confirmed');
    observe('submission', 'stale');
    observe('submission', 'preparation_failed');
    observe('submission', 'uncertain');
    observe('reconciliation', 'confirmed');
    observe('reconciliation', 'stale');
    observe('reconciliation', 'uncertain');
    observe('submission', 'idle');
    observe('reconciliation', 'preparation_failed');

    const series = await scrape();
    expect(series).toHaveLength(7);
    expect(series).toContain('companion_invitation_delivery_outcomes_total{operation="submission",outcome="confirmed"} 2');
    for (const outcome of ['stale', 'preparation_failed', 'uncertain']) {
      expect(series).toContain(`companion_invitation_delivery_outcomes_total{operation="submission",outcome="${outcome}"} 1`);
    }
    for (const outcome of ['confirmed', 'stale', 'uncertain']) {
      expect(series).toContain(`companion_invitation_delivery_outcomes_total{operation="reconciliation",outcome="${outcome}"} 1`);
    }
  } finally { await listener.close(); }
  await expect(new Promise<void>((resolve, reject) => {
    const socket = createConnection({ port: listener.port, host: '127.0.0.1' });
    socket.once('error', reject);
    socket.once('connect', () => { socket.destroy(); resolve(); });
  })).rejects.toMatchObject({ code: 'ECONNREFUSED' });
});
