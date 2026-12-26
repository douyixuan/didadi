import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface MigrateOptions {
  connectionString?: string;
  client?: pg.Client | pg.Pool;
  migrationsFolder?: string;
}

/**
 * Runs Drizzle SQL migrations against a target PostgreSQL database.
 * Supports programmatic execution on server startup or standalone CLI execution.
 */
export async function runMigrations(options: MigrateOptions = {}): Promise<void> {
  const migrationsFolder =
    options.migrationsFolder ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../drizzle');

  const connectionString = options.connectionString ?? process.env.DATABASE_URL;

  if (options.client) {
    const db = drizzle(options.client);
    await migrate(db, { migrationsFolder });
    return;
  }

  if (!connectionString) {
    throw new Error('DATABASE_URL is not set and no client was provided for database migrations');
  }

  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const db = drizzle(client);
    await migrate(db, { migrationsFolder });
  } finally {
    await client.end();
  }
}

// CLI entry point
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL environment variable is required to run migrations');
    process.exit(1);
  }
  runMigrations({ connectionString: url })
    .then(() => {
      console.log('✓ Database migrations applied successfully');
      process.exit(0);
    })
    .catch((err) => {
      console.error('Failed to run database migrations:', err);
      process.exit(1);
    });
}
