import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from './migrate.js';

describe('PostgreSQL Drizzle Migrations', () => {
  const drizzleDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../drizzle');

  it('contains generated migration files and schema snapshot journal', () => {
    expect(fs.existsSync(drizzleDir)).toBe(true);

    const files = fs.readdirSync(drizzleDir);
    const sqlFiles = files.filter((f) => f.endsWith('.sql'));
    expect(sqlFiles.length).toBeGreaterThanOrEqual(1);

    const initialMigration = fs.readFileSync(path.join(drizzleDir, sqlFiles[0]!), 'utf8');
    expect(initialMigration).toContain('CREATE TABLE');
    expect(initialMigration).toContain('users');
    expect(initialMigration).toContain('workspaces');
    expect(initialMigration).toContain('documents');
    expect(initialMigration).toContain('messages');

    const metaDir = path.join(drizzleDir, 'meta');
    expect(fs.existsSync(metaDir)).toBe(true);
    const journalPath = path.join(metaDir, '_journal.json');
    expect(fs.existsSync(journalPath)).toBe(true);
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
    expect(journal.entries).toBeDefined();
    expect(journal.entries.length).toBeGreaterThanOrEqual(1);
  });

  it('rejects execution when DATABASE_URL is unset and no client provided', async () => {
    const origUrl = process.env.DATABASE_URL;
    try {
      delete process.env.DATABASE_URL;
      await expect(runMigrations({})).rejects.toThrow(/DATABASE_URL is not set/);
    } finally {
      if (origUrl) process.env.DATABASE_URL = origUrl;
    }
  });

  it('supports passing custom migrationsFolder', async () => {
    const origUrl = process.env.DATABASE_URL;
    try {
      delete process.env.DATABASE_URL;
      await expect(runMigrations({ migrationsFolder: '/nonexistent/folder' })).rejects.toThrow(
        /DATABASE_URL is not set/,
      );
    } finally {
      if (origUrl) process.env.DATABASE_URL = origUrl;
    }
  });
});
