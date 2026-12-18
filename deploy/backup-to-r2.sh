#!/usr/bin/env bash
# ============================================================================
# EDGE LICENSE CENTER — Verified Dual-SQLite WAL Backup + Off-Site Cloudflare R2 Sync
# Covers BOTH Express DB (SQLITE_DB_PATH) and Bot Operational DB (BOT_OPERATIONAL_DB_PATH).
# Never hardcode credentials here. Configure R2 credentials via host env / rclone.
# Verifies SHA-256 checksums and SQLite PRAGMA integrity_check BEFORE any R2 upload.
# ============================================================================
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/edge-license-center}"
BACKUP_DIR="${SQLITE_BACKUP_DIR:-/var/lib/edge-license-center/backups}"
BOT_BACKUP_DIR="${BOT_OPERATIONAL_BACKUP_DIR:-${BACKUP_DIR%/}/bot-operational}"
R2_REMOTE="${R2_REMOTE:-}" # Example: r2:edge-license-backups/staging
DEPLOY_SCOPE="${EDGE_DEPLOY_ENV:-${ENVIRONMENT:-}}"

if [[ -n "${R2_REMOTE}" && "${DEPLOY_SCOPE,,}" == "staging" ]]; then
  if printf '%s' "${R2_REMOTE}" | grep -qiE '(^|[/:])(prod|production)([/]|$)'; then
    echo "[EDGE Backup] ERROR: Refusing Staging backup upload to a Production R2_REMOTE prefix." >&2
    exit 1
  fi
fi

if [[ -n "${SQLITE_DB_PATH:-}" && -n "${BOT_OPERATIONAL_DB_PATH:-}" ]]; then
  node --input-type=module -e '
    import path from "path";
    const a = process.env.SQLITE_DB_PATH || "";
    const b = process.env.BOT_OPERATIONAL_DB_PATH || "";
    if (a !== ":memory:" && b !== ":memory:" && path.resolve(a) === path.resolve(b)) {
      console.error("[EDGE Backup] ERROR: SQLITE_DB_PATH and BOT_OPERATIONAL_DB_PATH must be distinct.");
      process.exit(1);
    }
  '
fi

verify_snapshot_file() {
  local snapshot_file="$1"
  local dir="$2"
  local label="$3"

  if [[ -z "${snapshot_file}" || ! -f "${snapshot_file}" ]]; then
    echo "[EDGE Backup] ERROR: No ${label} backup snapshot found in ${dir}." >&2
    exit 1
  fi

  local checksum_file="${snapshot_file}.sha256"
  if [[ ! -f "${checksum_file}" ]]; then
    echo "[EDGE Backup] ERROR: Missing SHA-256 manifest (${checksum_file}). Aborting upload." >&2
    exit 1
  fi

  echo "[EDGE Backup] Verifying ${label} SHA-256 manifest before off-site transfer..."
  (
    cd "${dir}"
    sha256sum -c "$(basename "${checksum_file}")"
  )

  echo "[EDGE Backup] Verifying ${label} SQLite PRAGMA integrity_check on latest snapshot..."
  node --input-type=module -e '
    import Database from "better-sqlite3";
    const db = new Database(process.argv[1], { readonly: true });
    try {
      const row = db.prepare("PRAGMA integrity_check").get();
      if (!row || row.integrity_check !== "ok") {
        console.error("INTEGRITY_CHECK_FAILED:", row);
        process.exit(1);
      }
    } finally {
      db.close();
    }
  ' "${snapshot_file}"
}

cd "${APP_DIR}"
echo "[EDGE Backup] Running verified SQLite online WAL backup..."
npm run db:backup

LATEST_EXPRESS_BACKUP="$(ls -1t "${BACKUP_DIR}"/edge_backup_*.sqlite 2>/dev/null | head -n 1 || true)"
verify_snapshot_file "${LATEST_EXPRESS_BACKUP}" "${BACKUP_DIR}" "Express"
EXPRESS_CHECKSUM_FILE="${LATEST_EXPRESS_BACKUP}.sha256"

BOT_BACKUP_ACTIVE=0
LATEST_BOT_BACKUP=""
BOT_CHECKSUM_FILE=""
if [[ -n "${BOT_OPERATIONAL_DB_PATH:-}" || "${REQUIRE_BOT_OPERATIONAL_BACKUP:-false}" == "true" || "${DEPLOY_SCOPE,,}" == "staging" || ( "${SQLITE_DB_PATH:-./data/edge_license_center.sqlite}" == ./data/* && -f "./data/edge_bot_operational.sqlite" ) ]]; then
  BOT_BACKUP_ACTIVE=1
  LATEST_BOT_BACKUP="$(ls -1t "${BOT_BACKUP_DIR}"/edge_bot_operational_*.sqlite 2>/dev/null | head -n 1 || true)"
  verify_snapshot_file "${LATEST_BOT_BACKUP}" "${BOT_BACKUP_DIR}" "Bot Operational"
  BOT_CHECKSUM_FILE="${LATEST_BOT_BACKUP}.sha256"
fi

if [[ -n "${R2_REMOTE}" ]]; then
  if ! command -v rclone >/dev/null 2>&1; then
    echo "[EDGE Backup] ERROR: rclone is not installed on host." >&2
    exit 1
  fi
  REMOTE_BASE="${R2_REMOTE%/}"
  EXPRESS_NAME="$(basename "${LATEST_EXPRESS_BACKUP}")"
  EXPRESS_CHECKSUM_NAME="$(basename "${EXPRESS_CHECKSUM_FILE}")"
  echo "[EDGE Backup] Uploading ONLY verified Express snapshot (${EXPRESS_NAME}) and SHA-256 manifest to R2..."
  rclone copyto "${LATEST_EXPRESS_BACKUP}" "${REMOTE_BASE}/${EXPRESS_NAME}" --stats-one-line=false --log-level ERROR
  rclone copyto "${EXPRESS_CHECKSUM_FILE}" "${REMOTE_BASE}/${EXPRESS_CHECKSUM_NAME}" --stats-one-line=false --log-level ERROR

  if [[ "${BOT_BACKUP_ACTIVE}" -eq 1 ]]; then
    BOT_NAME="$(basename "${LATEST_BOT_BACKUP}")"
    BOT_CHECKSUM_NAME="$(basename "${BOT_CHECKSUM_FILE}")"
    echo "[EDGE Backup] Uploading ONLY verified Bot Operational snapshot (${BOT_NAME}) and SHA-256 manifest to R2..."
    rclone copyto "${LATEST_BOT_BACKUP}" "${REMOTE_BASE}/bot-operational/${BOT_NAME}" --stats-one-line=false --log-level ERROR
    rclone copyto "${BOT_CHECKSUM_FILE}" "${REMOTE_BASE}/bot-operational/${BOT_CHECKSUM_NAME}" --stats-one-line=false --log-level ERROR
  fi

  echo "[EDGE Backup] Off-site Cloudflare R2 verified upload complete."
else
  echo "[EDGE Backup] R2_REMOTE not set — local verified backup only."
fi
