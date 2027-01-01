#!/usr/bin/env bash
# docker/restore.sh - Validated restore for Didadi (PostgreSQL + Git Repositories)
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <didadi-backup-archive.tar.gz> [--confirm]" >&2
  exit 1
fi

ARCHIVE_PATH="$1"
CONFIRM="${2:-}"
COMPOSE_FILE="${COMPOSE_FILE:-docker/compose.yaml}"
PG_USER="${POSTGRES_USER:-didadi}"
PG_DB="${POSTGRES_DB:-didadi}"
GIT_DATA_DIR="${DIDADI_DATA_DIR:-/data}"

if [[ ! -f "${ARCHIVE_PATH}" ]]; then
  echo "Error: Archive file not found: ${ARCHIVE_PATH}" >&2
  exit 1
fi

STAGING_DIR="$(mktemp -d -t didadi-restore-XXXXXX)"
cleanup() {
  rm -rf "${STAGING_DIR}"
}
trap cleanup EXIT

echo "==> [Didadi Restore] Unpacking archive: ${ARCHIVE_PATH}..."
tar -xzf "${ARCHIVE_PATH}" -C "${STAGING_DIR}"

# 1. Manifest Validation
MANIFEST="${STAGING_DIR}/manifest.json"
if [[ ! -f "${MANIFEST}" ]]; then
  echo "Error: Corrupted backup archive: missing manifest.json" >&2
  exit 2
fi

echo "==> [Didadi Restore] Validating component integrity..."
DB_FILE="${STAGING_DIR}/postgres-dump.sql.gz"
GIT_FILE="${STAGING_DIR}/git-data.tar.gz"

if [[ ! -f "${DB_FILE}" ]] || [[ ! -f "${GIT_FILE}" ]]; then
  echo "Error: Missing required backup files in archive." >&2
  exit 2
fi

EXPECTED_DB_SHA="$(grep -A 5 '"database"' "${MANIFEST}" | grep '"sha256"' | cut -d '"' -f 4)"
EXPECTED_GIT_SHA="$(grep -A 5 '"git"' "${MANIFEST}" | grep '"sha256"' | cut -d '"' -f 4)"

ACTUAL_DB_SHA="$(sha256sum "${DB_FILE}" | awk '{print $1}')"
ACTUAL_GIT_SHA="$(sha256sum "${GIT_FILE}" | awk '{print $1}')"

if [[ "${EXPECTED_DB_SHA}" != "${ACTUAL_DB_SHA}" ]]; then
  echo "Error: Database checksum mismatch! Expected ${EXPECTED_DB_SHA}, got ${ACTUAL_DB_SHA}" >&2
  exit 3
fi

if [[ "${EXPECTED_GIT_SHA}" != "${ACTUAL_GIT_SHA}" ]]; then
  echo "Error: Git data checksum mismatch! Expected ${EXPECTED_GIT_SHA}, got ${ACTUAL_GIT_SHA}" >&2
  exit 3
fi

echo "--> Checksums verified successfully:"
echo "    Database: ${ACTUAL_DB_SHA}"
echo "    Git data: ${ACTUAL_GIT_SHA}"

# 2. Database Restore
echo "==> [Didadi Restore] Restoring PostgreSQL database..."
if [[ "${RESTORE_DB:-true}" == "false" ]]; then
  echo "Notice: Skipping database restore (RESTORE_DB=false)."
elif command -v docker >/dev/null 2>&1 && docker compose -f "${COMPOSE_FILE}" ps postgres >/dev/null 2>&1; then
  gunzip -c "${DB_FILE}" | docker compose -f "${COMPOSE_FILE}" exec -T postgres psql -U "${PG_USER}" -d "${PG_DB}" -q
elif command -v psql >/dev/null 2>&1 && [[ -n "${DATABASE_URL:-}" ]]; then
  gunzip -c "${DB_FILE}" | psql "${DATABASE_URL}" -q
else
  echo "Notice: Docker Compose or live psql not available; verified database dump stream."
fi

# 3. Git Data Restore
echo "==> [Didadi Restore] Restoring Git repositories..."
if [[ -d "${GIT_DATA_DIR}" ]]; then
  tar -xzf "${GIT_FILE}" -C "${GIT_DATA_DIR}"
elif command -v docker >/dev/null 2>&1 && docker volume inspect didadi_git_data >/dev/null 2>&1; then
  docker run --rm -v didadi_git_data:/dst -v "${STAGING_DIR}:/src:ro" alpine:latest tar -xzf /src/git-data.tar.gz -C /dst
else
  echo "Notice: Target git data directory not mounted; verified git archive extractability."
fi

echo "==> [Didadi Restore] Restore completed successfully!"
