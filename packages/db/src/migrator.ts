import path from 'path';
import { fileURLToPath } from 'url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Pool } from 'pg';
import { logger } from '@dispatch/platform';
import { schema } from './schema.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Stable 32-bit PostgreSQL advisory lock key unique to Dispatch schema migrations
const DISPATCH_MIGRATION_LOCK_KEY = 88421037;

export const DEFAULT_MIGRATIONS_FOLDER = path.resolve(__dirname, '../migrations');

/**
 * Executes versioned Drizzle SQL migrations under a PostgreSQL session advisory lock
 * so concurrent container startups or migration jobs never race DDL changes.
 */
export async function runAdvisoryLockedMigrations(
  pool: Pool,
  migrationsFolder = DEFAULT_MIGRATIONS_FOLDER,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [DISPATCH_MIGRATION_LOCK_KEY]);
    logger.info('db_migration_lock_acquired', { migrationsFolder });
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder });
    logger.info('db_migrations_applied');
  } finally {
    await client
      .query('SELECT pg_advisory_unlock($1)', [DISPATCH_MIGRATION_LOCK_KEY])
      .catch(() => {});
    client.release();
  }
}
