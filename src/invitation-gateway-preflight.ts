import {
  InvitationGatewayPreflightError,
  readInvitationGatewayPreflightConfig,
  runInvitationGatewayPreflight,
} from './modules/identity/invitation-gateway-preflight.js';

async function main() {
  const config = readInvitationGatewayPreflightConfig(process.env);
  await runInvitationGatewayPreflight(config);
  console.info('Invitation gateway preflight passed.');
}

main().catch((error: unknown) => {
  console.error(error instanceof InvitationGatewayPreflightError
    ? error.message
    : 'Invitation gateway preflight failed.');
  process.exitCode = 1;
});
