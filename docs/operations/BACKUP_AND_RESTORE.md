# Didadi Self-Hosted Backup, Upgrade & Disaster Recovery

This operational runbook details the backup, restore, and upgrade procedures for self-hosted Didadi v1 deployments.

---

## 1. Persistent Architecture

Didadi separates state into two complementary, durable layers:

| Layer | Technology | Data Stored | Docker Volume / Path |
| :--- | :--- | :--- | :--- |
| **Relational Metadata** | PostgreSQL 16 | Users, Sessions, Workspaces, Rooms, Messages, Threads, Document Comments, Grants, Tasks, Audit Events, Webhook Subscriptions | `postgres_data` (`/var/lib/postgresql/data`) |
| **Document Storage** | Bare Git Engine | Markdown documents, immutable commit revisions, blob snapshots, author signatures, branch history | `didadi_git_data` (`/data`) |

> [!IMPORTANT]
> To guarantee atomic recovery, backups must capture **both** the PostgreSQL database and the bare Git repository trees under a unified timestamp and verified checksum manifest.

---

## 2. Backup Procedure

Didadi provides a one-command automated backup script: [`docker/backup.sh`](file:///home/antigravity/douyixuan/didadi/docker/backup.sh).

### Manual Execution

```bash
# Run backup with default settings (saves to ./backups)
./docker/backup.sh

# Or specify a custom destination directory:
BACKUP_DIR=/mnt/secure-backups ./docker/backup.sh
```

### What `docker/backup.sh` Performs

1. **PostgreSQL Dump**: Connects to the running `postgres` service and streams a clean, gzipped database dump (`postgres-dump.sql.gz`).
2. **Git Volume Snapshot**: Archives all bare Git workspace repositories in `/data` into `git-data.tar.gz`.
3. **Checksum Verification**: Generates SHA-256 digests for each component.
4. **Manifest Creation**: Writes `manifest.json` containing schema versions, component metadata, and cryptographic hashes.
5. **Unified Archive Bundle**: Bundles all artifacts into `didadi-backup-YYYYMMDD_HHMMSSZ.tar.gz` and writes a companion `.sha256` verification file.

### Scheduled Backups via Cron

To schedule daily backups at 02:00 UTC:

```crontab
0 2 * * * cd /opt/didadi && BACKUP_DIR=/var/backups/didadi ./docker/backup.sh >> /var/log/didadi-backup.log 2>&1
```

---

## 3. Restore & Disaster Recovery Procedure

To restore a Didadi instance from a verified backup bundle, use [`docker/restore.sh`](file:///home/antigravity/douyixuan/didadi/docker/restore.sh).

### Restore Execution

```bash
# Execute restore with the target backup bundle
./docker/restore.sh ./backups/didadi-backup-20270101_120000Z.tar.gz
```

### Safety & Integrity Checks

- **Pre-flight Integrity**: Validates the archive structure and verifies the SHA-256 hash of `postgres-dump.sql.gz` and `git-data.tar.gz` against `manifest.json`.
- **Abort on Tampering**: If any checksum does not match, the restore aborts immediately before modifying the live database or disk storage.
- **Atomic Database Replay**: Loads the clean PostgreSQL dump with transaction-safe drop/create directives.
- **Git Repository Expansion**: Extracts the bare Git trees into the designated data directory.

---

## 4. Zero-Data-Loss Upgrade Runbook

Follow these steps when upgrading a self-hosted Didadi instance to a new release:

1. **Create Pre-Upgrade Backup**:
   ```bash
   ./docker/backup.sh
   ```
2. **Pull Latest Source & Images**:
   ```bash
   git pull origin main
   docker compose -f docker/compose.yaml build
   ```
3. **Apply Database Migrations & Restart**:
   ```bash
   docker compose -f docker/compose.yaml up -d
   ```
   *Note: Server startup automatically executes pending Drizzle SQL migrations (`apps/server/src/db/migrate.ts`) against the PostgreSQL instance before accepting incoming HTTP/WebSocket traffic.*
4. **Verify Health**:
   ```bash
   docker compose -f docker/compose.yaml logs --tail 50 didadi
   curl -f http://127.0.0.1:4000/api/v1/health || echo "Check failed"
   ```
5. **Rollback (if needed)**:
   If the new version fails verification:
   ```bash
   git checkout <previous-tag>
   docker compose -f docker/compose.yaml down
   ./docker/restore.sh <pre-upgrade-backup.tar.gz>
   docker compose -f docker/compose.yaml up -d
   ```
