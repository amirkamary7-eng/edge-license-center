-- ============================================================================
-- Migration 005: Approved Destination Wallet Key & Universal One-Device Policy
-- Phase BOT 1.4.B — AUTHORIZED OPTION 1 (FORWARD-ONLY, NO TRIGGER REWRITE)
-- ============================================================================
-- Governance Guarantees:
--   1. Migrations 001 through 004 are COMPLETELY UNTOUCHED.
--   2. Immutable protection triggers from Migration 003
--      (`trg_system_settings_prevent_immutable_update` and
--       `trg_system_settings_prevent_immutable_delete`)
--      are NOT dropped, NOT disabled, and NOT recreated.
--   3. Historical row `system_settings.payment_destination_wallet`
--      (`0xf5fdefb5b02be3b7e16df37859dca111526bcc05`) is left untouched as an
--      immutable historical audit record.
--   4. Authoritative approved wallet is introduced under a NEW immutable key:
--      `approved_payment_destination_wallet`
--      = `0xae723f7ef891c540fa21a3a2e297f9ac38a9b587`.
--   5. Universal `max_devices = 1` is enforced for ALL plans (`EDGE_1M`,
--      `EDGE_3M`, `EDGE_6M`, `EDGE_12M`), licenses (`max_devices = 1`),
--      and devices (1 active per license).
--
-- NOTICE: Created for review only in Phase BOT 1.4.B. DO NOT AUTO-EXECUTE.
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ----------------------------------------------------------------------------
-- 1. Fail-Closed Precondition & Conflict Checks (no writes occur on conflict)
-- ----------------------------------------------------------------------------
DROP TABLE IF EXISTS temp._mig005_preconditions;
CREATE TEMP TABLE _mig005_preconditions (
  check_name TEXT PRIMARY KEY,
  is_valid INTEGER NOT NULL CHECK (is_valid = 1)
);

-- 1a. Existing approved_payment_destination_wallet (if any) must match owner-approved wallet
INSERT INTO temp._mig005_preconditions (check_name, is_valid)
SELECT
  'approved_wallet_no_conflict',
  CASE
    WHEN EXISTS (
      SELECT 1
      FROM system_settings
      WHERE key = 'approved_payment_destination_wallet'
        AND LOWER(value) != '0xae723f7ef891c540fa21a3a2e297f9ac38a9b587'
    )
    THEN 0
    ELSE 1
  END;

-- 1c. No license may already hold more than one active bound device
INSERT INTO temp._mig005_preconditions (check_name, is_valid)
SELECT
  'single_active_device_per_license',
  CASE
    WHEN EXISTS (
      SELECT 1
      FROM devices
      WHERE status = 'active'
      GROUP BY license_id
      HAVING COUNT(*) > 1
    )
    THEN 0
    ELSE 1
  END;

-- 1d. Fail-closed if any historical signed license already has max_devices != 1
--     (avoids silently diverging DB state from signed RSA payload_json)
INSERT INTO temp._mig005_preconditions (check_name, is_valid)
SELECT
  'no_legacy_multi_device_licenses',
  CASE
    WHEN EXISTS (
      SELECT 1
      FROM licenses
      WHERE max_devices != 1
    )
    THEN 0
    ELSE 1
  END;

-- ----------------------------------------------------------------------------
-- 2. Register New Immutable Approved Destination Wallet Key (Option 1)
--    Leaves historical `payment_destination_wallet` completely untouched.
-- ----------------------------------------------------------------------------
INSERT OR IGNORE INTO system_settings (
  key,
  value,
  description,
  is_immutable,
  updated_by,
  updated_at
) VALUES (
  'approved_payment_destination_wallet',
  '0xae723f7ef891c540fa21a3a2e297f9ac38a9b587',
  'Owner-approved authoritative Polygon PoS Native USDC receiving wallet (Option 1 forward-only; supersedes legacy payment_destination_wallet for new orders without modifying historical record)',
  1,
  'migration_005',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
);

-- ----------------------------------------------------------------------------
-- 3. Align All Subscription Plans to Universal One-Device Policy
-- ----------------------------------------------------------------------------
UPDATE plans
SET
  max_devices = 1,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE max_devices != 1;

-- Re-verify post-update plan alignment before installing guards
INSERT INTO temp._mig005_preconditions (check_name, is_valid)
SELECT
  'all_plans_max_devices_one',
  CASE
    WHEN EXISTS (
      SELECT 1
      FROM plans
      WHERE max_devices != 1
    )
    THEN 0
    ELSE 1
  END;

DROP TABLE temp._mig005_preconditions;

-- ----------------------------------------------------------------------------
-- 4. Partial Unique Index Enforcing Single Active Device Per License
-- ----------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_one_active_per_license
  ON devices(license_id)
  WHERE status = 'active';

-- ----------------------------------------------------------------------------
-- 5. Additive Defensive Triggers (003 immutable triggers remain untouched)
-- ----------------------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS trg_plans_enforce_one_device_insert
BEFORE INSERT ON plans
WHEN NEW.max_devices != 1
BEGIN
  SELECT RAISE(ABORT, 'ONE_DEVICE_POLICY_VIOLATION');
END;

CREATE TRIGGER IF NOT EXISTS trg_plans_enforce_one_device_update
BEFORE UPDATE OF max_devices ON plans
WHEN NEW.max_devices != 1
BEGIN
  SELECT RAISE(ABORT, 'ONE_DEVICE_POLICY_VIOLATION');
END;

CREATE TRIGGER IF NOT EXISTS trg_licenses_enforce_one_device_insert
BEFORE INSERT ON licenses
WHEN NEW.max_devices != 1
BEGIN
  SELECT RAISE(ABORT, 'ONE_DEVICE_POLICY_VIOLATION');
END;

CREATE TRIGGER IF NOT EXISTS trg_licenses_enforce_one_device_update
BEFORE UPDATE OF max_devices ON licenses
WHEN NEW.max_devices != 1
BEGIN
  SELECT RAISE(ABORT, 'ONE_DEVICE_POLICY_VIOLATION');
END;

CREATE TRIGGER IF NOT EXISTS trg_devices_enforce_single_active_insert
BEFORE INSERT ON devices
WHEN NEW.status = 'active'
  AND EXISTS (
    SELECT 1
    FROM devices
    WHERE license_id = NEW.license_id
      AND status = 'active'
  )
BEGIN
  SELECT RAISE(ABORT, 'DEVICE_LIMIT_EXCEEDED');
END;

CREATE TRIGGER IF NOT EXISTS trg_devices_enforce_single_active_update
BEFORE UPDATE OF license_id, status ON devices
WHEN NEW.status = 'active'
  AND EXISTS (
    SELECT 1
    FROM devices
    WHERE license_id = NEW.license_id
      AND status = 'active'
      AND id != NEW.id
  )
BEGIN
  SELECT RAISE(ABORT, 'DEVICE_LIMIT_EXCEEDED');
END;

-- ----------------------------------------------------------------------------
-- 6. Idempotent Audit Log Entry
-- ----------------------------------------------------------------------------
INSERT INTO audit_logs (
  actor_type,
  actor_id,
  action,
  entity_type,
  entity_id,
  severity,
  metadata_json
)
SELECT
  'system',
  'migration_005',
  'MIGRATION_005_APPLIED',
  'system_setting',
  'approved_payment_destination_wallet',
  'critical',
  '{"option":"OPTION_1_NEW_IMMUTABLE_KEY","approvedWallet":"0xae723f7ef891c540fa21a3a2e297f9ac38a9b587","legacyKeyUntouched":"payment_destination_wallet","triggers003Untouched":true,"universalMaxDevices":1}'
WHERE NOT EXISTS (
  SELECT 1
  FROM audit_logs
  WHERE actor_id = 'migration_005'
    AND action = 'MIGRATION_005_APPLIED'
);
