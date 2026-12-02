import { acknowledgePrivacyRequest, listPendingPrivacyRequests } from './modules/identity/privacy-review.js';
import { readDatabaseConfig } from './platform/config.js';
import { createDatabase } from './platform/database.js';

async function main() {
  const [action, id, ...extra] = process.argv.slice(2);
  const list = action === 'list' && id === undefined;
  const acknowledge = action === 'acknowledge' && id !== undefined
    && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) && extra.length === 0;
  if (!list && !acknowledge) {
    console.error('Use privacy:review list or privacy:review acknowledge <request-uuid>.');
    process.exitCode = 1;
    return;
  }
  const { DATABASE_URL, DB_POOL_SIZE } = readDatabaseConfig(process.env);
  const db = createDatabase(DATABASE_URL, DB_POOL_SIZE);
  try {
    if (list) {
      console.log(JSON.stringify({ items: await listPendingPrivacyRequests(db) }));
    } else {
      const status = await acknowledgePrivacyRequest(db, id!);
      console.log(JSON.stringify({ status }));
      if (status === 'cancelled' || status === 'not_found') process.exitCode = 1;
    }
  } finally {
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  console.error(code === '42501' ? 'Privacy review permission denied.' : 'Privacy review failed. Check database settings and migrations.');
  process.exitCode = 1;
});
