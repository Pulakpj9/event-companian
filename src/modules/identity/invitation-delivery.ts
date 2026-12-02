import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = IV_BYTES + TAG_BYTES;

export interface InvitationDeliverySealer {
  seal(invitationId: string, token: string): Buffer;
  open(invitationId: string, sealed: Buffer): string;
}

export function readInvitationDeliveryKey(env: NodeJS.ProcessEnv): Buffer | undefined {
  const value = env.INVITATION_DELIVERY_ENCRYPTION_KEY;
  if (value === undefined) return undefined;
  const key = Buffer.from(value, 'base64');
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value) || key.length !== KEY_BYTES || key.toString('base64') !== value) {
    throw new Error('Set INVITATION_DELIVERY_ENCRYPTION_KEY to a canonical base64-encoded 32-byte key.');
  }
  return key;
}

export function createInvitationDeliverySealer(key: Buffer): InvitationDeliverySealer {
  if (key.length !== KEY_BYTES) {
    throw new Error('Invitation delivery encryption requires a 32-byte key.');
  }
  const secret = Buffer.from(key);
  const aad = (invitationId: string) => Buffer.from(invitationId, 'utf8');
  return {
    seal(invitationId, token) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', secret, iv);
      cipher.setAAD(aad(invitationId));
      const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    },
    open(invitationId, sealed) {
      if (sealed.length <= HEADER_BYTES) throw new Error('Sealed invitation delivery is malformed.');
      const decipher = createDecipheriv('aes-256-gcm', secret, sealed.subarray(0, IV_BYTES));
      decipher.setAAD(aad(invitationId));
      decipher.setAuthTag(sealed.subarray(IV_BYTES, HEADER_BYTES));
      return Buffer.concat([decipher.update(sealed.subarray(HEADER_BYTES)), decipher.final()]).toString('utf8');
    },
  };
}
