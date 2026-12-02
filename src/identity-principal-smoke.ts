import {
  IdentityPrincipalSmokeError,
  readIdentityPrincipalSmokeConfig,
  runIdentityPrincipalSmoke,
} from './modules/identity/principal-smoke.js';

async function main() {
  const config = readIdentityPrincipalSmokeConfig(process.env);
  await runIdentityPrincipalSmoke(config);
  console.info('Identity principal smoke check passed.');
}

main().catch((error: unknown) => {
  console.error(error instanceof IdentityPrincipalSmokeError
    ? error.message
    : 'Identity principal smoke check failed.');
  process.exitCode = 1;
});
