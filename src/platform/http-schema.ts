import { Type } from 'typebox';
import type { TSchema } from 'typebox';

export const messageError = Type.Object({ message: Type.String() }, { additionalProperties: false });
export const mfaChallengeError = Type.Object({
  code: Type.Literal('MFA_REQUIRED'), message: Type.String(),
}, { additionalProperties: false });
export const unauthorizedError = Type.Union([messageError, mfaChallengeError]);
export const emptyBody = Type.Null();

const challenge = (description: string) => ({
  'WWW-Authenticate': { type: 'string', description },
});

const bearerOnly = challenge('Bearer challenge for a missing or invalid access token.');
const bearerWithMfa = challenge(
  'Bearer challenge: "Bearer" for a missing or invalid access token, or ' +
  '"Bearer error=\\"insufficient_user_authentication\\"[, acr_values=\\"<acr>\\"]" when the token lacks the required MFA assurance; ' +
  'the acr_values hint appears only when the issuer MFA assurance value is configured.');

export function withBearerChallenge(schema: TSchema, mfaAssurance = false) {
  return { ...schema, headers: mfaAssurance ? bearerWithMfa : bearerOnly };
}
