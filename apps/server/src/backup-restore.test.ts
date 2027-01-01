import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

describe('Docker Backup and Restore Automation (closes #193, #81)', () => {
  let tempDir: string;
  let backupDir: string;
  let gitDataDir: string;
  const projectRoot = join(__dirname, '../../..');
  const backupScript = join(projectRoot, 'docker/backup.sh');
  const restoreScript = join(projectRoot, 'docker/restore.sh');

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'didadi-backup-test-'));
    backupDir = join(tempDir, 'backups');
    gitDataDir = join(tempDir, 'git_data');
    await mkdir(backupDir, { recursive: true });
    await mkdir(gitDataDir, { recursive: true });

    // Populate sample git directory with a test file
    await writeFile(join(gitDataDir, 'HEAD'), 'ref: refs/heads/main\n');
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('generates a valid backup bundle with manifest and checksums', async () => {
    const { stdout } = await execFileAsync(backupScript, [], {
      env: {
        ...process.env,
        DATABASE_URL: '',
        BACKUP_DB: 'false',
        RESTORE_DB: 'false',
        BACKUP_DIR: backupDir,
        DIDADI_DATA_DIR: gitDataDir,
        POSTGRES_USER: 'testuser',
        POSTGRES_DB: 'testdb',
      },
    });

    expect(stdout).toContain('[Didadi Backup] Success!');
    expect(stdout).toContain('Archive:');

    // Extract archive path from output
    const match = /Archive:\s+(.*\.tar\.gz)/.exec(stdout);
    expect(match).not.toBeNull();
    const archivePath = match![1]!;

    // Verify companion .sha256 file
    const shaContent = await readFile(`${archivePath}.sha256`, 'utf8');
    expect(shaContent).toMatch(/^[0-9a-f]{64}\s+/);

    // Verify extraction and manifest
    const unpackDir = join(tempDir, 'unpack');
    await mkdir(unpackDir, { recursive: true });
    await execFileAsync('tar', ['-xzf', archivePath, '-C', unpackDir]);

    const manifestRaw = await readFile(join(unpackDir, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestRaw);

    expect(manifest.schemaVersion).toBe('1.0');
    expect(manifest.product).toBe('didadi');
    expect(manifest.components.database.file).toBe('postgres-dump.sql.gz');
    expect(manifest.components.database.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.components.git.file).toBe('git-data.tar.gz');
    expect(manifest.components.git.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('restores successfully from a valid backup archive', async () => {
    // 1. Create a backup
    const { stdout } = await execFileAsync(backupScript, [], {
      env: {
        ...process.env,
        DATABASE_URL: '',
        BACKUP_DB: 'false',
        RESTORE_DB: 'false',
        BACKUP_DIR: backupDir,
        DIDADI_DATA_DIR: gitDataDir,
      },
    });

    const match = /Archive:\s+(.*\.tar\.gz)/.exec(stdout);
    const archivePath = match![1]!;

    // 2. Restore into target git data dir
    const restoreTargetDir = join(tempDir, 'restored_git');
    await mkdir(restoreTargetDir, { recursive: true });

    const restoreRes = await execFileAsync(restoreScript, [archivePath], {
      env: {
        ...process.env,
        DATABASE_URL: '',
        BACKUP_DB: 'false',
        RESTORE_DB: 'false',
        DIDADI_DATA_DIR: restoreTargetDir,
      },
    });

    expect(restoreRes.stdout).toContain('Checksums verified successfully');
    expect(restoreRes.stdout).toContain('Restore completed successfully!');

    // Verify restored file
    const headContent = await readFile(join(restoreTargetDir, 'HEAD'), 'utf8');
    expect(headContent).toBe('ref: refs/heads/main\n');
  });

  it('aborts restore and detects checksum mismatch when archive is tampered', async () => {
    // 1. Create a valid backup
    const { stdout } = await execFileAsync(backupScript, [], {
      env: {
        ...process.env,
        DATABASE_URL: '',
        BACKUP_DB: 'false',
        RESTORE_DB: 'false',
        BACKUP_DIR: backupDir,
        DIDADI_DATA_DIR: gitDataDir,
      },
    });

    const match = /Archive:\s+(.*\.tar\.gz)/.exec(stdout);
    const archivePath = match![1]!;

    // 2. Tamper with one of the components
    const unpackDir = join(tempDir, 'tamper');
    await mkdir(unpackDir, { recursive: true });
    await execFileAsync('tar', ['-xzf', archivePath, '-C', unpackDir]);

    // Overwrite postgres-dump.sql.gz with corrupted data
    await writeFile(join(unpackDir, 'postgres-dump.sql.gz'), 'corrupted data byte');

    // Re-pack tampered archive
    const tamperedPath = join(tempDir, 'tampered-backup.tar.gz');
    await execFileAsync('tar', ['-czf', tamperedPath, '-C', unpackDir, '.']);

    // 3. Attempt restore - must fail with exit code 3
    let errorCaught: { code?: number; stderr?: string } | null = null;
    try {
      await execFileAsync(restoreScript, [tamperedPath], {
        env: {
          ...process.env,
          DATABASE_URL: '',
          BACKUP_DB: 'false',
          RESTORE_DB: 'false',
          DIDADI_DATA_DIR: gitDataDir,
        },
      });
    } catch (err) {
      errorCaught = err as { code?: number; stderr?: string };
    }

    expect(errorCaught).not.toBeNull();
    expect(errorCaught?.code).toBe(3);
    expect(errorCaught?.stderr).toContain('Database checksum mismatch');
  });
});
