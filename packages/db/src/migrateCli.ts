import 'dotenv/config';
import { Pool } from 'pg';
import { loadServerConfig, logger } from '@dispatch/platform';
import { runAdvisoryLockedMigrations } from './migrator.js';

async function main(): Promise<void> {
  const config = loadServerConfig();
  if (!config.databaseUrl) {
    logger.error('db_migrate_missing_database_url');
    process.exit(1);
  }
  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });
  try {
    await runAdvisoryLockedMigrations(pool);
  } finally {
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  logger.error('db_migrate_failed', { error: err });
  process.exit(1);
});
