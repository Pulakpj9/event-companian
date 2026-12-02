import { IdentityMfaSmokeError, readIdentityMfaSmokeConfig, runIdentityMfaSmoke } from './modules/identity/mfa-smoke.js';

async function main() {
  const config = readIdentityMfaSmokeConfig(process.env);
  await runIdentityMfaSmoke(config);
  console.info('Identity MFA smoke check passed.');
}

main().catch((error: unknown) => {
  console.error(error instanceof IdentityMfaSmokeError ? error.message : 'Identity MFA smoke check failed.');
  process.exitCode = 1;
});
