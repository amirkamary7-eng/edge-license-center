#!/usr/bin/env node
/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.2
 * Fail-Closed Probe Orchestration & Target-Verification Harness (`run-staging-probes.mjs`)
 *
 * OWNER ARCHITECTURE DECISION:
 *   - Operates within the existing main repository & main application architecture.
 *   - Does NOT require a separate staging Telegram bot or separate `tgcloud` app ID.
 *   - All test data is strictly isolated inside synthetic `stg_*` tables scoped by `runId`.
 *
 * PLATFORM LIMITATION (DOCUMENTED — NO INVENTED CLI OR RPC):
 *   - Official `@tgcloud/cli` provides `init`, `login`, `push`, `migrate`, `run`, `status`.
 *   - There is NO documented CLI command (e.g. `tgcloud tasks run` does NOT exist) and NO
 *     public HTTP endpoint to directly invoke `tgcloud/tasks/*` remotely.
 *   - `npx tgcloud run` is a development runner and is forbidden for cloud capability proofs.
 *   - Therefore, REMOTE EXECUTION REMAINS HARD-DISABLED (`REMOTE_EXECUTION_DISABLED`).
 *   - Local synthetic orchestration runs via Vitest (`vitest.config.ts`) against local SQLite.
 *
 * FUTURE REMOTE TARGET VERIFICATION:
 *   - Exports `parseTgcloudStatusAppId(stdout)` and `verifyAuthenticatedCliTarget(...)` so any
 *     future documented invocation path verifies the ACTUAL authenticated app ID reported by
 *     `npx tgcloud status` (non-secret output) against `TGCLOUD_EXPECTED_APP_ID`, failing closed
 *     if identity cannot be proven. Environment variables alone are NEVER accepted as proof.
 */

import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const ALLOWED_PROBES = new Set(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'BACKUP']);

export const PROBE_TASK_MAP = Object.freeze({
  P1: 'probeP1Transactions',
  P2: 'probeP2CasConcurrency',
  P3: 'probeP3PartialUnique',
  P4: 'probeP4UpsertReturning',
  P5: 'probeP5FencingPolicies',
  P6: 'probeP6RuntimeCryptoCron',
  BACKUP: 'probeBackupExportDesign',
});

export function buildOrchestrationPlan(probe, runId, isCleanup = false) {
  if (isCleanup) {
    return Object.entries(PROBE_TASK_MAP).map(([probeKey, task]) => ({
      probe: probeKey,
      task,
      mode: 'sequential',
      payload: { runId, action: 'cleanup' },
    }));
  }

  switch (probe) {
    case 'P1':
      return [
        { probe: 'P1', task: 'probeP1Transactions', mode: 'sequential', payload: { runId, action: 'run' } },
        { probe: 'P1', task: 'probeP1Transactions', mode: 'separate_invocation', payload: { runId, action: 'verify_persistence' } },
      ];
    case 'P2':
      return [
        { probe: 'P2', task: 'probeP2CasConcurrency', mode: 'sequential', payload: { runId, action: 'seed' } },
        { probe: 'P2', task: 'probeP2CasConcurrency', mode: 'sequential', payload: { runId, action: 'negative_checks' } },
        { probe: 'P2', task: 'probeP2CasConcurrency', mode: 'concurrent_x10', payload: { runId, action: 'attempt' } },
        { probe: 'P2', task: 'probeP2CasConcurrency', mode: 'sequential', payload: { runId, action: 'verify' } },
      ];
    case 'P3':
      return [
        { probe: 'P3', task: 'probeP3PartialUnique', mode: 'sequential', payload: { runId, action: 'run' } },
        { probe: 'P3', task: 'probeP3PartialUnique', mode: 'post_migration', payload: { runId, action: 'verify_index' } },
      ];
    case 'P4':
      return [
        { probe: 'P4', task: 'probeP4UpsertReturning', mode: 'sequential', payload: { runId, action: 'run' } },
        { probe: 'P4', task: 'probeP4UpsertReturning', mode: 'concurrent_x10', payload: { runId, action: 'nonce_claim' } },
        { probe: 'P4', task: 'probeP4UpsertReturning', mode: 'concurrent_x10', payload: { runId, action: 'lease_claim' } },
      ];
    case 'P5':
      return [
        { probe: 'P5', task: 'probeP5FencingPolicies', mode: 'sequential', payload: { runId, action: 'run' } },
        { probe: 'P5', task: 'probeP5FencingPolicies', mode: 'sequential', payload: { runId, action: 'race_seed' } },
        { probe: 'P5', task: 'probeP5FencingPolicies', mode: 'concurrent_race', payload: { runId, actions: ['race_admin_lock', 'race_renewal'] } },
      ];
    case 'P6':
      return [
        { probe: 'P6', task: 'probeP6RuntimeCryptoCron', mode: 'sequential', payload: { runId, action: 'p6b' } },
        { probe: 'P6', task: 'probeP6RuntimeCryptoCron', mode: 'sequential', payload: { runId, action: 'p6c' } },
        { probe: 'P6', task: 'probeP6RuntimeCryptoCron', mode: 'sequential', payload: { runId, action: 'p6e_seed' } },
        { probe: 'P6', task: 'probeP6RuntimeCryptoCron', mode: 'concurrent_x20', payload: { runId, action: 'p6e_hot_update' } },
        { probe: 'P6', task: 'probeP6RuntimeCryptoCron', mode: 'sequential', payload: { runId, action: 'p6f_ceilings' } },
      ];
    case 'BACKUP':
      return [
        { probe: 'BACKUP', task: 'probeBackupExportDesign', mode: 'sequential', payload: { runId, action: 'unknown_table_check' } },
        { probe: 'BACKUP', task: 'probeBackupExportDesign', mode: 'sequential', payload: { runId, action: 'roundtrip' } },
        { probe: 'BACKUP', task: 'probeBackupExportDesign', mode: 'sequential', payload: { runId, action: 'key_rotation_test' } },
        { probe: 'BACKUP', task: 'probeBackupExportDesign', mode: 'sequential', payload: { runId, action: 'resumable_test' } },
        { probe: 'BACKUP', task: 'probeBackupExportDesign', mode: 'sequential', payload: { runId, action: 'tamper_tests' } },
      ];
    default:
      return [];
  }
}

/**
 * Extracts non-secret authenticated app identifier (`app<digits>`) from `npx tgcloud status` output.
 * Returns null if no unambiguous app identifier is present (fail-closed).
 */
export function parseTgcloudStatusAppId(statusStdout) {
  if (typeof statusStdout !== 'string' || !statusStdout.trim()) {
    return null;
  }
  const matches = statusStdout.match(/\bapp\d{4,20}\b/gi);
  if (!matches || matches.length === 0) {
    return null;
  }
  const uniqueNormalized = Array.from(new Set(matches.map((m) => m.toLowerCase())));
  if (uniqueNormalized.length !== 1) {
    return null; // Ambiguous output -> fail closed
  }
  return uniqueNormalized[0];
}

/**
 * Verifies active authenticated CLI target app ID against expected app ID using a documented,
 * non-secret status reader (`statusReader()`). Never trusts environment variables alone.
 */
export function verifyAuthenticatedCliTarget({ expectedAppId, statusReader }) {
  const normalizedExpected = typeof expectedAppId === 'string' ? expectedAppId.trim().toLowerCase() : '';
  if (!/^app\d{4,20}$/.test(normalizedExpected)) {
    return {
      ok: false,
      code: 'EXPECTED_APP_ID_INVALID',
      message: 'TGCLOUD_EXPECTED_APP_ID must match /^app\\d{4,20}$/.',
    };
  }
  if (typeof statusReader !== 'function') {
    return {
      ok: false,
      code: 'STATUS_READER_MISSING',
      message: 'Documented CLI status verification reader is required.',
    };
  }
  const statusResult = statusReader();
  if (!statusResult || statusResult.status !== 0) {
    return {
      ok: false,
      code: 'CLI_STATUS_UNAVAILABLE',
      message: 'Unable to verify authenticated target via `tgcloud status`; failing closed.',
    };
  }
  const actualAppId = parseTgcloudStatusAppId(statusResult.stdout);
  if (!actualAppId) {
    return {
      ok: false,
      code: 'CLI_TARGET_UNVERIFIABLE',
      message: 'Could not unambiguously parse authenticated app ID from `tgcloud status`; failing closed.',
    };
  }
  if (actualAppId !== normalizedExpected) {
    return {
      ok: false,
      code: 'CLI_TARGET_MISMATCH',
      message: `Authenticated CLI target (${actualAppId}) does not match expected target (${normalizedExpected}).`,
    };
  }
  return { ok: true, actualAppId };
}

export function parseArgs(argv) {
  const args = { probe: null, runId: null, cleanup: false, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--probe' && argv[i + 1]) {
      args.probe = argv[i + 1].toUpperCase();
      i += 1;
    } else if (token === '--run-id' && argv[i + 1]) {
      args.runId = argv[i + 1];
      i += 1;
    } else if (token === '--cleanup') {
      args.cleanup = true;
    } else if (token === '--dry-run') {
      args.dryRun = true;
    }
  }
  return args;
}

export function evaluateGate(args, env = process.env) {
  if (args.probe === 'P7') {
    return {
      allowed: false,
      code: 'P7_FORBIDDEN',
      message: 'Probe P7 requires separate explicit owner authorization and is excluded from this harness.',
    };
  }

  if (!args.cleanup && (!args.probe || !ALLOWED_PROBES.has(args.probe))) {
    return {
      allowed: false,
      code: 'INVALID_TARGET',
      message: 'Specify exactly one probe (--probe P1|P2|P3|P4|P5|P6|BACKUP) or --cleanup.',
    };
  }

  const runId = args.runId || `stg_${Date.now().toString(36)}`;
  if (!/^stg_[a-z0-9_-]{4,48}$/.test(runId)) {
    return {
      allowed: false,
      code: 'INVALID_RUN_ID',
      message: 'runId must match /^stg_[a-z0-9_-]{4,48}$/.',
    };
  }

  if (args.dryRun) {
    return { allowed: true, mode: 'dry-run', runId };
  }

  if (env.EDGE_PROBE_REMOTE_AUTHORIZED !== 'true') {
    return {
      allowed: false,
      code: 'OWNER_AUTH_MISSING',
      message: 'Remote execution is blocked: explicit owner authorization is required.',
    };
  }

  if (env.EDGE_CREDENTIAL_ROTATION_CONFIRMED !== 'true') {
    return {
      allowed: false,
      code: 'ROTATION_UNCONFIRMED',
      message: 'Remote execution is blocked until credential rotation is confirmed.',
    };
  }

  // Hard platform limitation gate: official @tgcloud/cli has NO documented task-invocation CLI
  // command and NO public HTTP endpoint for `tgcloud/tasks/*`. Never invent a CLI/RPC path.
  return {
    allowed: false,
    code: 'REMOTE_EXECUTION_DISABLED_NO_SUPPORTED_TASK_CLI',
    message:
      'Remote execution is intentionally disabled: official `@tgcloud/cli` provides no documented command to invoke `tgcloud/tasks/*` remotely (and `tgcloud run` is a forbidden dev runner). Use local Vitest orchestration for synthetic validation.',
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const decision = evaluateGate(args, process.env);

  if (!decision.allowed) {
    process.stderr.write(`[PROBE_GATE_BLOCKED:${decision.code}] ${decision.message}\n`);
    process.exit(2);
  }

  const plan = buildOrchestrationPlan(args.probe, decision.runId, args.cleanup);
  process.stdout.write(
    JSON.stringify(
      {
        ok: true,
        mode: 'dry-run',
        probe: args.cleanup ? 'CLEANUP' : args.probe,
        runId: decision.runId,
        remoteExecutionEnabled: false,
        executedRemoteCalls: 0,
        steps: plan,
      },
      null,
      2
    ) + '\n'
  );
}

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectExecution) {
  main();
}
