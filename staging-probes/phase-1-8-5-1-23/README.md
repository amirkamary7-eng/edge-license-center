# Phase 1.8.5.1.23.2 — Corrected Local Probe Suite (Main-Application Compatible)

> **EXECUTION MODE:** LOCAL SYNTHETIC VALIDATION ONLY — **REMOTE EXECUTION & DEPLOYMENT DISABLED**
> **OWNER ARCHITECTURE DECISION:** Operates within the existing main repository and main EDGE LICENSE CENTER application architecture. No separate staging Telegram bot or separate `tgcloud` application is required. All test records are strictly isolated inside synthetic `stg_*` tables scoped by `runId` matching `/^stg_[a-z0-9_-]{4,48}$/`.

---

## 1. Documented vs. Unsupported Remote Invocation Methods (`@tgcloud/cli`)

Official Telegram Serverless (`core.telegram.org/bots/serverless`) exposes **only** these invocation surfaces:

| Mechanism | Supported by Telegram Serverless? | Usable for Automated Remote Probe Runner? |
|---|---|---|
| `tgcloud/endpoints/*` (`Telegram.WebApp.Serverless.call`) | **YES** (Mini App only, requires Telegram-signed `initData`) | Not callable directly from a standalone CLI script without a Mini App session. |
| `tgcloud/handlers/*` (Telegram Bot webhook updates) | **YES** (Bot updates only) | Not callable without sending live Telegram bot updates; Bot V2 migration is out of scope. |
| `tgcloud/tasks/*` (`tasks.enqueue` / `schedules`) | **YES** (internal background execution only) | **No documented CLI command or public HTTP endpoint** exists to trigger a task externally (`tgcloud tasks run` does NOT exist). |
| `npx tgcloud run` | **YES** (local/dev runner) | **FORBIDDEN** by Phase 1.8.5.1.23 Rule 6 for cloud capability proofs. |
| `npx tgcloud status` | **YES** (non-secret CLI target/sync status) | Used by `verifyAuthenticatedCliTarget()` to prove the active authenticated `app<id>` (never trusting env vars alone). |

Because no documented direct CLI/HTTP task invocation mechanism exists, `scripts/run-staging-probes.mjs` keeps remote execution **hard-disabled** (`REMOTE_EXECUTION_DISABLED_NO_SUPPORTED_TASK_CLI`) and never fabricates an undocumented CLI or HTTP RPC.

---

## 2. Configuration & Temporary Cron Lifecycle (Disabled by Default)

- Root `tgcloud.jsonc` is **completely untouched**.
- `tgcloud.staging.jsonc` is a non-deployed reference file with `"schedules": {}` (all schedules disabled during P1–P5 and P6A–C/E/F).
- **P6D Temporary Cron Protocol (Documentation Only — NOT Deployed):**
  1. Never activate `probeP6CronTick` automatically.
  2. Only under separate explicit owner authorization for P6D, temporarily set `"schedules": { "probeP6CronTick": "* * * * *" }` and set `kv` key `stg:p6d:active_run_id` to the authorized synthetic `runId`.
  3. `probeP6CronTick.js` fails closed (zero DB writes) whenever `stg:p6d:active_run_id` is absent or invalid, and sweeps ONLY `stg_p6_outbox` rows matching that synthetic `runId`.
  4. Immediately after the bounded P6D observation window, delete `stg:p6d:active_run_id`, run `cleanup` for that `runId` (which clears `stg_p6_cron_runs` + `stg_p6_outbox` for that `runId` only), and revert `"schedules": {}`.

---

## 3. Probe Suite Summary & Local Validation Commands

| Probe | Module | Key Validations |
|---|---|---|
| **P1** | `tgcloud/tasks/probeP1Transactions.js` | Explicit `action` allowlist, idempotent pre-run cleanup, `BEGIN IMMEDIATE` + `ROLLBACK`, mid-tx UNIQUE constraint rollback, `COMMIT`, `db.transaction` API invocation, cross-invocation `verify_persistence`. |
| **P2** | `tgcloud/tasks/probeP2CasConcurrency.js` | `seed`, `negative_checks` (wrong owner/version/status), 10-way concurrent `attempt` with missing-seed vs CAS-loss distinction & overlap timestamps, `verify` winner identity & `version === 2`. |
| **P3** | `tgcloud/tasks/probeP3PartialUnique.js` | `sqlite_master` partial `WHERE status = 'active'` verification, genuine SQLite UNIQUE error matching, historical statuses, `UPDATE`-to-active collision, expiry + reactivation, post-migration `verify_index`. |
| **P4** | `tgcloud/tasks/probeP4UpsertReturning.js` | Concurrent nonce race, concurrent lease race, live takeover blocked, expired takeover, `'released'` takeover, negative & positive `UPDATE ... RETURNING` and `DELETE ... RETURNING`. |
| **P5** | `tgcloud/tasks/probeP5FencingPolicies.js` | U2/B2 ban/unban, all 6 entity lock/reserved-mutation combinations, expired lock & committed/aborted mutation allow, positive `SQL-6-APPLIED-RESTRICTED`, stale owner & expired lease rejection, B2 suspended vs pre-ban expired, E1 delayed + active upgrade, E2 collision, SOA causality, concurrent races. |
| **P6** | `tgcloud/tasks/probeP6RuntimeCryptoCron.js` + `probeP6CronTick.js` | Documented `sdk/fetch`, explicit HTTPS Polygon read-only RPC (`eth_chainId`, `eth_blockNumber`, `eth_getTransactionReceipt`), RSA-2048 PKCS#8 `importKey` + negative verify, Ed25519 + negative verify, `tasks.enqueue`, missed-minute cron gap detection, 20-way hot-row `UPDATE` contention, bounded P6F ceiling timings. |
| **BACKUP** | `tgcloud/tasks/probeBackupExportDesign.js` | **Conceptual local prototype (NOT live tested):** `sqlite_master` unknown-table fail-closed check, PK cursor pagination, persistent versioned `bek_kid` keyring rotation, AES-256-GCM AAD + canonical Ed25519 manifest, exact chunk count, tamper/omission rejection, resumable checkpoints, safe pre-wipe verification, `sqlite_sequence` reconciliation, full integrity checks. |
| **P7** | *(Excluded)* | Hard-blocked (`P7_FORBIDDEN`); requires separate explicit owner authorization. |

### Local Zero-Network Verification Commands

```bash
# 1. Dry-run orchestration plan (0 remote calls)
node staging-probes/phase-1-8-5-1-23/scripts/run-staging-probes.mjs --probe P2 --dry-run

# 2. Run full local synthetic SQLite test suite (Vitest)
npx vitest run --config staging-probes/phase-1-8-5-1-23/vitest.config.ts
```
