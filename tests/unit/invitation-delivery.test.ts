import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  createInvitationDeliverySealer,
  readInvitationDeliveryKey,
} from '../../src/modules/identity/invitation-delivery.js';

const KEY_BYTES = 32;
const TAG_OFFSET = 12;
const key = Buffer.alloc(KEY_BYTES, 0xff);
const invitationId = randomUUID();
const token = 'a'.repeat(43);

describe('invitation delivery key configuration', () => {
  it('returns undefined when unset and accepts a canonical base64 32-byte key', () => {
    expect(readInvitationDeliveryKey({})).toBeUndefined();
    const canonical = key.toString('base64');
    expect(readInvitationDeliveryKey({ INVITATION_DELIVERY_ENCRYPTION_KEY: canonical })).toEqual(key);
  });

  it.each([
    '',
    'not-base64!!!',
    key.toString('base64url'),
    key.subarray(0, 31).toString('base64'),
    Buffer.alloc(33).toString('base64'),
    key.toString('base64').replace(/=+$/, ''),
    '  ' + key.toString('base64'),
  ])('rejects malformed key %j', (value) => {
    expect(() => readInvitationDeliveryKey({ INVITATION_DELIVERY_ENCRYPTION_KEY: value }))
      .toThrow('INVITATION_DELIVERY_ENCRYPTION_KEY');
  });
});

describe('invitation delivery sealing', () => {
  it('round-trips a token bound to its invitation id', () => {
    const sealer = createInvitationDeliverySealer(key);
    const sealed = sealer.seal(invitationId, token);
    expect(sealed.includes(Buffer.from(token, 'utf8'))).toBe(false);
    expect(sealer.open(invitationId, sealed)).toBe(token);
    expect(sealer.seal(invitationId, token)).not.toEqual(sealed);
  });

  it('rejects opening under a different invitation id, key, or tampered material', () => {
    const sealer = createInvitationDeliverySealer(key);
    const sealed = sealer.seal(invitationId, token);
    expect(() => sealer.open(randomUUID(), sealed)).toThrow();
    expect(() => createInvitationDeliverySealer(Buffer.alloc(KEY_BYTES, 8)).open(invitationId, sealed)).toThrow();

    const flippedCiphertext = Buffer.from(sealed);
    const last = flippedCiphertext.length - 1;
    flippedCiphertext[last] = flippedCiphertext[last]! ^ 1;
    expect(() => sealer.open(invitationId, flippedCiphertext)).toThrow();
    const flippedTag = Buffer.from(sealed);
    flippedTag[TAG_OFFSET] = flippedTag[TAG_OFFSET]! ^ 1;
    expect(() => sealer.open(invitationId, flippedTag)).toThrow();
    expect(() => sealer.open(invitationId, sealed.subarray(0, 20))).toThrow('malformed');
  });

  it('rejects keys that are not 32 bytes', () => {
    expect(() => createInvitationDeliverySealer(Buffer.alloc(16))).toThrow('32-byte');
    expect(() => createInvitationDeliverySealer(Buffer.alloc(33))).toThrow('32-byte');
  });
});
