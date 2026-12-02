import { readInvitationDeliveryQueueStatus } from './modules/identity/invitation-queue-status.js';
import { readDatabaseConfig } from './platform/config.js';
import { createDatabase } from './platform/database.js';

async function main() {
  if (process.argv.slice(2).length > 0) {
    console.error('invitations:status takes no arguments.');
    process.exitCode = 1;
    return;
  }
  const { DATABASE_URL, DB_POOL_SIZE } = readDatabaseConfig(process.env);
  const db = createDatabase(DATABASE_URL, DB_POOL_SIZE);
  try {
    console.log(JSON.stringify(await readInvitationDeliveryQueueStatus(db)));
  } finally {
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  console.error(code === '42501' ? 'Invitation queue status permission denied.' : 'Invitation queue status failed. Check database settings and migrations.');
  process.exitCode = 1;
});
