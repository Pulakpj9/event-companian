import { IdentityProviderPreflightError, runIdentityProviderPreflight } from './modules/identity/provider-preflight.js';
import { readIdentityConfig } from './modules/identity/tokens.js';
import { PreflightResponseError } from './platform/preflight-json.js';

function readPreflightConfig() {
  const invalidConfig = new IdentityProviderPreflightError('Identity provider preflight requires all six valid AUTH settings.');
  let config;
  try {
    config = readIdentityConfig(process.env);
  } catch {
    throw invalidConfig;
  }
  if (!config) throw invalidConfig;
  return config;
}

async function main() {
  const config = readPreflightConfig();
  const verificationKeyCount = await runIdentityProviderPreflight(config);
  console.log(verificationKeyCount);
}

main().catch((error: unknown) => {
  const expected = error instanceof IdentityProviderPreflightError || error instanceof PreflightResponseError;
  console.error(expected ? error.message : 'Identity provider preflight failed.');
  process.exitCode = 1;
});
