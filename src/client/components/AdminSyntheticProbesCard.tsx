import { useCallback, useState } from 'react';
import {
  adminSyntheticProbesClient,
  formatSanitizedProbeOutput,
  isSyntheticProbesBridgeAvailable,
  sanitizeClientErrorText,
  sanitizeClientOutputForDisplay,
  type FiveLayerConcurrencySummary,
  type ProbeStatusResponse,
} from '../adminSyntheticProbes';
import type { Locale } from '../i18n';

interface AdminSyntheticProbesCardProps {
  locale: Locale;
  initialError?: string | null;
  initialOutput?: Record<string, unknown> | null;
}

function createSyntheticRunId(): string {
  const ts = Date.now().toString(36).slice(-6);
  const rand = Math.random().toString(36).slice(2, 6);
  return `stg_ui_${ts}_${rand}`;
}

export function AdminSyntheticProbesCard({
  locale,
  initialError = null,
  initialOutput = null,
}: AdminSyntheticProbesCardProps) {
  const isFa = locale === 'fa';
  const bridgeAvailable = isSyntheticProbesBridgeAvailable();

  const [runId, setRunId] = useState<string>(() => createSyntheticRunId());
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusData, setStatusData] = useState<ProbeStatusResponse | null>(null);
  const [lastOutput, setLastOutput] = useState<Record<string, unknown> | null>(() =>
    initialOutput
      ? (sanitizeClientOutputForDisplay(initialOutput) as Record<string, unknown>)
      : null
  );
  const [concurrencySummary, setConcurrencySummary] =
    useState<FiveLayerConcurrencySummary | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(() =>
    initialError ? sanitizeClientErrorText(initialError, 'Synthetic probe call failed.') : null
  );

  const runGuarded = useCallback(
    async (label: string, fn: () => Promise<Record<string, unknown>>) => {
      setBusyAction(label);
      setErrorMsg(null);
      try {
        const res = await fn();
        setLastOutput(sanitizeClientOutputForDisplay(res) as Record<string, unknown>);
      } catch (err) {
        setErrorMsg(
          sanitizeClientErrorText(
            err instanceof Error ? err.message : String(err),
            'Synthetic probe call failed.'
          )
        );
      } finally {
        setBusyAction(null);
      }
    },
    []
  );

  const handleStatus = () =>
    runGuarded('status', async () => {
      const res = await adminSyntheticProbesClient.status(runId);
      setStatusData(res);
      return res as unknown as Record<string, unknown>;
    });

  const handleReadRun = () =>
    runGuarded('readRun', () => adminSyntheticProbesClient.readRun(runId));

  const handleRunP1 = () =>
    runGuarded('P1', () =>
      adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'P1',
        action: 'runStep',
        probeAction: 'run',
      })
    );

  const handleRunP2Concurrent = () =>
    runGuarded('P2 (10-way)', async () => {
      await adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'P2',
        action: 'seed',
        probeAction: 'seed',
      });
      const summary = await adminSyntheticProbesClient.runConcurrentBatch({
        runId,
        probe: 'P2',
        probeAction: 'attempt',
        workerCount: 10,
      });
      setConcurrencySummary(summary);
      const verified = await adminSyntheticProbesClient.verify(runId, 'P2', 'verify');
      return { summary, verified };
    });

  const handleRunP3 = () =>
    runGuarded('P3', () =>
      adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'P3',
        action: 'runStep',
        probeAction: 'run',
      })
    );

  const handleRunP4 = () =>
    runGuarded('P4', () =>
      adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'P4',
        action: 'runStep',
        probeAction: 'run',
      })
    );

  const handleRunP5 = () =>
    runGuarded('P5', () =>
      adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'P5',
        action: 'runStep',
        probeAction: 'run',
      })
    );

  const handleRunP6BCrypto = () =>
    runGuarded('P6B RSA-2048', () =>
      adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'P6',
        action: 'runStep',
        probeAction: 'p6b_rsa2048',
      })
    );

  const handleRunP6CCrypto = () =>
    runGuarded('P6C Ed25519', () =>
      adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'P6',
        action: 'runStep',
        probeAction: 'p6c_ed25519',
      })
    );

  const handleRunP6FCeilings = () =>
    runGuarded('P6F Ceilings', () =>
      adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'P6',
        action: 'runStep',
        probeAction: 'p6f_ceilings',
      })
    );

  const handleRunP6EConcurrent = () =>
    runGuarded('P6E (20-way)', async () => {
      await adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'P6',
        action: 'seed',
        probeAction: 'p6e_seed_hot',
      });
      const summary = await adminSyntheticProbesClient.runConcurrentBatch({
        runId,
        probe: 'P6',
        probeAction: 'p6e_hot_update',
        workerCount: 20,
      });
      setConcurrencySummary(summary);
      const verified = await adminSyntheticProbesClient.verify(runId, 'P6', 'p6e_verify', {
        expectedHotCount: summary.okOutcomeCount,
      });
      return { summary, verified };
    });

  const handleRunBackupRoundTrip = () =>
    runGuarded('BACKUP', async () => {
      const seeded = await adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'BACKUP',
        action: 'backup_seed',
      });
      let exported: Record<string, unknown> = {};
      for (let i = 0; i < 12; i += 1) {
        exported = await adminSyntheticProbesClient.runSingleMutating({
          runId,
          probe: 'BACKUP',
          action: 'export_step',
          params: { maxChunksPerStep: 3 },
        });
        if ((exported.result as { done?: boolean } | undefined)?.done) break;
      }
      const verifiedArchive = await adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'BACKUP',
        action: 'verify_archive',
      });
      let restored: Record<string, unknown> = {};
      for (let i = 0; i < 12; i += 1) {
        restored = await adminSyntheticProbesClient.runSingleMutating({
          runId,
          probe: 'BACKUP',
          action: 'restore_step',
          params: { maxChunksPerStep: 3 },
        });
        if ((restored.result as { done?: boolean } | undefined)?.done) break;
      }
      const verifiedIntegrity = await adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'BACKUP',
        action: 'verify_integrity',
      });
      return { seeded, exported, verifiedArchive, restored, verifiedIntegrity };
    });

  const handleRunBackupNegativeChecks = () =>
    runGuarded('Backup Negative', async () => {
      const tamper = await adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'BACKUP',
        action: 'runStep',
        probeAction: 'tamper_tests',
      });
      const keyRotation = await adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'BACKUP',
        action: 'runStep',
        probeAction: 'key_rotation_test',
      });
      const unknownTable = await adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'BACKUP',
        action: 'runStep',
        probeAction: 'unknown_table_check',
      });
      return { tamper, keyRotation, unknownTable };
    });

  const handleCleanup = () =>
    runGuarded('cleanup', async () => {
      const res = await adminSyntheticProbesClient.runSingleMutating({
        runId,
        probe: 'ALL',
        action: 'cleanup',
      });
      setConcurrencySummary(null);
      const refreshed = await adminSyntheticProbesClient.status(runId);
      setStatusData(refreshed);
      return { cleanup: res, status: refreshed };
    });

  const disabled = !bridgeAvailable || busyAction !== null;

  return (
    <section
      className="bg-[#0E1525] border border-[#1F2C47] rounded-xl p-6 space-y-4"
      dir={isFa ? 'rtl' : 'ltr'}
      data-testid="admin-synthetic-probes-card"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#F3F4F6]">
            {isFa
              ? 'پروب‌های مصنوعی سرورلس (فقط مالک)'
              : 'Synthetic Serverless Capability Probes (Owner-Only)'}
          </h2>
          <p className="text-xs text-[#9CA3AF] mt-1">
            {isFa
              ? 'اجرای کنترل‌شده روی جداول مصنوعی stg_* بدون هیچ دسترسی به داده‌های تجاری تولید. وضعیت پل Serverless باید به صورت مستقل در محیط تلگرام بررسی شود.'
              : 'Controlled synthetic execution against isolated stg_* tables only (zero access to commercial/production tables). Live Telegram Serverless bridge availability must be independently verified.'}
          </p>
        </div>
        <span
          className={`text-[11px] font-mono px-2.5 py-1 rounded border ${
            bridgeAvailable
              ? 'bg-[#0C2622] border-[#115E59] text-[#2DD4BF]'
              : 'bg-[#2A1F0B] border-[#92400E] text-[#FCD34D]'
          }`}
          dir="ltr"
        >
          {bridgeAvailable ? 'Serverless Bridge Detected' : 'Serverless Bridge Unavailable'}
        </span>
      </div>

      {/* Synthetic Run ID Controls */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end" dir="ltr">
        <div className="flex-1 space-y-1">
          <label className="text-xs text-[#9CA3AF]" htmlFor="syntheticRunId">
            Synthetic Run ID (`stg_*`)
          </label>
          <input
            id="syntheticRunId"
            type="text"
            value={runId}
            onChange={(e) => setRunId(e.target.value.trim())}
            className="w-full px-3 py-2 rounded-lg bg-[#07090F] border border-[#1F2C47] text-xs font-mono text-[#F3F4F6]"
          />
        </div>
        <button
          type="button"
          onClick={() => setRunId(createSyntheticRunId())}
          disabled={busyAction !== null}
          className="px-3 py-2 rounded-lg bg-[#162038] hover:bg-[#1E2C4D] border border-[#2B3B5E] text-xs text-[#E5E7EB] disabled:opacity-50"
        >
          New Run ID
        </button>
        <button
          type="button"
          onClick={handleStatus}
          disabled={disabled}
          className="px-3 py-2 rounded-lg bg-[#162038] hover:bg-[#1E2C4D] border border-[#2B3B5E] text-xs text-[#2DD4BF] disabled:opacity-50"
        >
          {busyAction === 'status' ? 'Checking...' : 'Read Status'}
        </button>
        <button
          type="button"
          onClick={handleReadRun}
          disabled={disabled}
          className="px-3 py-2 rounded-lg bg-[#162038] hover:bg-[#1E2C4D] border border-[#2B3B5E] text-xs text-[#93C5FD] disabled:opacity-50"
        >
          {busyAction === 'readRun' ? 'Reading...' : 'Read Run'}
        </button>
      </div>

      {/* Safe Synthetic Probe Step Buttons */}
      <div className="flex flex-wrap gap-2" dir="ltr">
        {[
          { label: 'P1 Tx', action: handleRunP1, key: 'P1' },
          { label: 'P2 10-Way CAS', action: handleRunP2Concurrent, key: 'P2 (10-way)' },
          { label: 'P3 Partial Index', action: handleRunP3, key: 'P3' },
          { label: 'P4 Nonce/Lease', action: handleRunP4, key: 'P4' },
          { label: 'P5 Policies (17)', action: handleRunP5, key: 'P5' },
          { label: 'P6B RSA-2048', action: handleRunP6BCrypto, key: 'P6B RSA-2048' },
          { label: 'P6C Ed25519', action: handleRunP6CCrypto, key: 'P6C Ed25519' },
          { label: 'P6F Ceilings', action: handleRunP6FCeilings, key: 'P6F Ceilings' },
          { label: 'P6E 20-Way Contention', action: handleRunP6EConcurrent, key: 'P6E (20-way)' },
          { label: 'Backup Round-Trip', action: handleRunBackupRoundTrip, key: 'BACKUP' },
          {
            label: 'Backup Negative Checks',
            action: handleRunBackupNegativeChecks,
            key: 'Backup Negative',
          },
        ].map((btn) => (
          <button
            key={btn.key}
            type="button"
            onClick={btn.action}
            disabled={disabled}
            className="px-3 py-1.5 rounded-lg bg-[#111B30] hover:bg-[#192846] border border-[#243659] text-xs font-mono text-[#E5E7EB] disabled:opacity-50"
          >
            {busyAction === btn.key ? `Running ${btn.key}...` : btn.label}
          </button>
        ))}
        <button
          type="button"
          onClick={handleCleanup}
          disabled={disabled}
          className="px-3 py-1.5 rounded-lg bg-[#2A1215] hover:bg-[#3B191E] border border-[#7F1D1D] text-xs font-mono text-[#FCA5A5] disabled:opacity-50"
        >
          {busyAction === 'cleanup' ? 'Cleaning...' : 'Cleanup Synthetic Run'}
        </button>
      </div>

      {/* Explicit P6A security block status & internal-only documentation */}
      <div
        className="p-2.5 rounded-lg bg-[#2A1215]/70 border border-[#7F1D1D] text-[11px] font-mono text-[#FCA5A5]"
        dir="ltr"
        data-testid="p6a-disabled-security-notice"
      >
        P6A (p6a_polygon_rpc): DISABLED_SECURITY_BLOCK · P6A_OUTBOUND_FETCH_DISABLED — outbound
        network execution is disabled because sdk/fetch follows redirects automatically without a
        documented pre-request redirect-prevention control.
      </div>
      <p className="text-[11px] text-[#6B7280] leading-relaxed" dir="ltr">
        Internal-only actions intentionally excluded from one-click UI buttons: outbound RPC egress
        (p6a_polygon_rpc — hard-disabled), cron/async-task arming (p6d_*; schedules remain disabled
        in tgcloud.jsonc), and low-level P4/P5 race primitives. Synthetic backup keys use
        SYNTHETIC_ONLY_NOT_FOR_COMMERCIAL_BACKUP same-KV storage and are never used for commercial
        backups.
      </p>

      {errorMsg && (
        <div
          className="p-3 rounded-lg bg-[#2A1215] border border-[#7F1D1D] text-xs text-[#FCA5A5] font-mono"
          dir="ltr"
          role="alert"
        >
          {errorMsg}
        </div>
      )}

      {statusData && (
        <div
          className="p-3 rounded-lg bg-[#07090F] border border-[#1F2C47] text-xs font-mono text-[#D1D5DB] space-y-1"
          dir="ltr"
        >
          <div>
            Schema: <span className="text-[#2DD4BF]">{statusData.syntheticSchemaVersion}</span> ·
            Tables: {statusData.syntheticTableCount} · Rows ({statusData.runId ?? 'all'}):{' '}
            {statusData.totalSyntheticRows} · Cron Active:{' '}
            {String(statusData.cronScheduleActiveInConfig)}
          </div>
        </div>
      )}

      {concurrencySummary && (
        <div
          className="p-3 rounded-lg bg-[#07090F] border border-[#1F2C47] text-xs font-mono text-[#D1D5DB] space-y-1"
          dir="ltr"
        >
          <div className="text-[#D4AF37] font-semibold">
            5-Layer Concurrency Telemetry ({concurrencySummary.probe} /{' '}
            {concurrencySummary.probeAction})
          </div>
          <div>
            Backend Max In-Flight: {concurrencySummary.maxConcurrentInFlight} · Strict Overlaps:{' '}
            {concurrencySummary.strictOverlapPairCount} · Zero-ms Intervals:{' '}
            {concurrencySummary.zeroDurationIntervalCount} · Proven Concurrent:{' '}
            {String(concurrencySummary.provenConcurrent)}
          </div>
          <div>
            Clock Domain: {concurrencySummary.clockDomain} · Isolates:{' '}
            {concurrencySummary.distinctIsolateCount} · RPC Throttled:{' '}
            {concurrencySummary.rpcThrottledCount} · SQLITE_BUSY:{' '}
            {concurrencySummary.sqliteBusyCount}
          </div>
          <div>
            CAS Won: {concurrencySummary.casWonCount} · CAS Lost: {concurrencySummary.casLostCount}{' '}
            · OK: {concurrencySummary.okOutcomeCount} · dbExecMs p50/p95/max:{' '}
            {concurrencySummary.dbExecMsP50 ?? '-'} / {concurrencySummary.dbExecMsP95 ?? '-'} /{' '}
            {concurrencySummary.dbExecMsMax ?? '-'}
          </div>
        </div>
      )}

      {lastOutput && (
        <pre
          className="p-3 rounded-lg bg-[#07090F] border border-[#1F2C47] text-[11px] font-mono text-[#9CA3AF] overflow-x-auto max-h-64"
          dir="ltr"
          data-testid="synthetic-probes-last-output"
        >
          {formatSanitizedProbeOutput(lastOutput)}
        </pre>
      )}
    </section>
  );
}
