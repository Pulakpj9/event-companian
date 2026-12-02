import { describe, expect, it, vi } from 'vitest';
import { parseInvitationCleanupMaxBatches, runInvitationCleanupBatches } from '../../src/modules/identity/invitation-cleanup.js';

describe('invitation cleanup options', () => {
  it('defaults to one batch', () => {
    expect(parseInvitationCleanupMaxBatches([])).toBe(1);
  });

  it.each([1, 2, 9, 10])('accepts a batch cap of %i', max => {
    expect(parseInvitationCleanupMaxBatches([`--max-batches=${max}`])).toBe(max);
  });

  it.each([
    ['--max-batches=0'],
    ['--max-batches=11'],
    ['--max-batches=01'],
    ['--max-batches=1.0'],
    ['--max-batches=1\n'],
    ['--max-batches=-1'],
    ['--max-batches='],
    ['--max-batches'],
    ['--max-batches= 3'],
    ['--other=3'],
    ['--max-batches=2', 'extra'],
  ].map(args => ({ args })))('rejects $args', ({ args }) => {
    expect(() => parseInvitationCleanupMaxBatches(args)).toThrow('--max-batches=N');
  });
});

describe('invitation cleanup batches', () => {
  it('stops at the cap and sums deletion counts', async () => {
    const runBatch = vi.fn<() => Promise<number>>().mockResolvedValue(100);
    await expect(runInvitationCleanupBatches(10, runBatch)).resolves.toBe(1_000);
    expect(runBatch).toHaveBeenCalledTimes(10);
  });

  it('stops after the first zero count', async () => {
    const runBatch = vi.fn<() => Promise<number>>().mockResolvedValueOnce(5).mockResolvedValueOnce(0);
    await expect(runInvitationCleanupBatches(10, runBatch)).resolves.toBe(5);
    expect(runBatch).toHaveBeenCalledTimes(2);
  });

  it('stops and propagates a batch error', async () => {
    const error = new Error('cleanup statement failed');
    const runBatch = vi.fn<() => Promise<number>>().mockResolvedValueOnce(7).mockRejectedValueOnce(error);
    await expect(runInvitationCleanupBatches(10, runBatch)).rejects.toBe(error);
    expect(runBatch).toHaveBeenCalledTimes(2);
  });
});
