import {
  cleanupExpiredInvitationDeliveries, parseInvitationCleanupMaxBatches, runInvitationCleanupBatches,
} from './modules/identity/invitation-cleanup.js';
import { readDatabaseConfig } from './platform/config.js';
import { createDatabase } from './platform/database.js';

async function main() {
  let maxBatches: number;
  try {
    maxBatches = parseInvitationCleanupMaxBatches(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Invalid invitations:cleanup arguments.');
    process.exitCode = 1;
    return;
  }
  const { DATABASE_URL, DB_POOL_SIZE } = readDatabaseConfig(process.env);
  const db = createDatabase(DATABASE_URL, DB_POOL_SIZE);
  try {
    const deleted = await runInvitationCleanupBatches(maxBatches, () => cleanupExpiredInvitationDeliveries(db));
    console.log(JSON.stringify({ deleted }));
  } finally {
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  console.error(code === '42501' ? 'Invitation cleanup permission denied.' : 'Invitation cleanup failed. Check database settings and migrations.');
  process.exitCode = 1;
});
