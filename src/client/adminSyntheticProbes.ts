/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Owner-Only Synthetic Cloud Probes Mini App Client (`src/client/adminSyntheticProbes.ts`)
 * Phase 1.8.5.1.23.5
 *
 * Security & Telemetry Invariants:
 * - Uses ONLY `Telegram.WebApp.Serverless.call('adminSyntheticProbes', ...)` (never assumes live
 *   availability without independent verification).
 * - Never persists or logs challenge tokens in storage, URLs, or console output.
 * - Implements Design Correction D (5-Layer Concurrency Telemetry) for P2 (10-way CAS) and
 *   P6E (20-way contention):
 *     1. Captures client-side `clientDispatchedAtMs`, `clientCompletedAtMs`, `rpcErrorType`.
 *     2. Reads backend `startedAtMs`, `finishedAtMs`, `dbExecMs`, `isolateInstanceId`, `outcome`.
 *     3. Computes `maxConcurrentInFlight` strictly from backend `[startedAtMs, finishedAtMs]` intervals.
 *     4. Explicitly distinguishes client-side RPC throttling (`rpcThrottledCount`) from
 *        SQLite lock contention (`sqliteBusyCount`).
 */

import type { TelegramServerlessCallError } from './api';

export const ADMIN_SYNTHETIC_PROBES_ENDPOINT = 'adminSyntheticProbes' as const;

export type ProbeId = 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'BACKUP';
export type ProbeCleanupTarget = ProbeId | 'ALL';

export interface ProbeStatusResponse {
  ok: true;
  action: 'status';
  suiteVersion: string;
  syntheticSchemaVersion: string;
  syntheticTableCount: number;
  syntheticTables: string[];
  isolateInstanceId: string;
  cronScheduleActiveInConfig: boolean;
  sdkCompatibility?: Record<string, unknown>;
  runId: string | null;
  totalSyntheticRows: number;
  tableCounts: Record<string, number>;
  checkedAt: string;
}

export interface IssueSingleChallengeResponse {
  ok: true;
  action: 'issueChallenge';
  runId: string;
  probe: ProbeCleanupTarget;
  targetAction: string;
  targetProbeAction: string;
  challenge: string;
  ttlSeconds: number;
  expiresAt: string;
}

export interface IssueBatchChallengeResponse {
  ok: true;
  action: 'issueBatchChallenge';
  runId: string;
  probe: ProbeId;
  targetAction: 'runConcurrentStep';
  targetProbeAction: string;
  challenge: string;
  maxUses: number;
  ttlSeconds: number;
  expiresAt: string;
}

export interface ConcurrentWorkerObservation {
  workerSlot: number;
  clientDispatchedAtMs: number;
  clientCompletedAtMs: number;
  clientRoundTripMs: number;
  rpcSucceeded: boolean;
  rpcErrorType: string | null;
  rpcThrottled: boolean;
  startedAtMs: number | null;
  finishedAtMs: number | null;
  monotonicStartMs: number | null;
  monotonicEndMs: number | null;
  clockSource: string | null;
  dbExecMs: number | null;
  backendDurationMs: number | null;
  isolateInstanceId: string | null;
  outcome: string;
  sqliteBusy: boolean;
}

export interface BackendConcurrencyAnalysis {
  maxConcurrentInFlight: number;
  strictOverlapPairCount: number;
  zeroDurationIntervalCount: number;
  positiveDurationIntervalCount: number;
  validIntervalCount: number;
  clockDomain: 'backend_monotonic_single_isolate' | 'backend_wall_clock' | 'none';
  clockDomainsSeparated: true;
  provenConcurrent: boolean;
}

export interface FiveLayerConcurrencySummary {
  probe: 'P2' | 'P6';
  probeAction: string;
  runId: string;
  totalWorkers: number;
  rpcSucceededCount: number;
  rpcFailedCount: number;
  rpcThrottledCount: number;
  sqliteBusyCount: number;
  casWonCount: number;
  casLostCount: number;
  missingSeedRowCount: number;
  corruptReturnCount: number;
  okOutcomeCount: number;
  otherErrorCount: number;
  maxConcurrentInFlight: number;
  strictOverlapPairCount: number;
  zeroDurationIntervalCount: number;
  positiveDurationIntervalCount: number;
  clockDomain: 'backend_monotonic_single_isolate' | 'backend_wall_clock' | 'none';
  clockDomainsSeparated: true;
  provenConcurrent: boolean;
  distinctIsolateCount: number;
  distinctIsolateIds: string[];
  dbExecMsP50: number | null;
  dbExecMsP95: number | null;
  dbExecMsMax: number | null;
  clientRttMsP50: number | null;
  clientRttMsP95: number | null;
  clientRttMsMax: number | null;
  observations: ConcurrentWorkerObservation[];
}

export class AdminSyntheticProbesError extends Error {
  public readonly code: string;
  public readonly errorType: string;
  public readonly rpcThrottled: boolean;

  constructor(
    message: string,
    opts: { code: string; errorType?: string; rpcThrottled?: boolean }
  ) {
    super(message);
    this.name = 'AdminSyntheticProbesError';
    this.code = opts.code;
    this.errorType = opts.errorType ?? 'CLIENT_ERROR';
    this.rpcThrottled = Boolean(opts.rpcThrottled);
  }
}

export function isSyntheticProbesBridgeAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.Telegram?.WebApp?.Serverless?.call === 'function'
  );
}

function classifyRpcThrottle(errorType: string, message: string): boolean {
  return /429|TOO_MANY_REQUESTS|RATE_LIMIT|THROTTL|FLOOD_WAIT|QUEUE_FULL|TIMEOUT|NETWORK/i.test(
    `${errorType} ${message}`
  );
}

const CLIENT_SENSITIVE_KEY_PATTERN =
  /(?:challenge|secret|token|private|password|initdata|authorization|aeskey|pkcs8)/i;

const BENIGN_SHA256_DIGEST_KEYS: ReadonlySet<string> = new Set([
  'snapshotSha256',
  'manifestSha256',
  'manifestDigest',
]);

const EXACT_SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;

const CLIENT_SENSITIVE_PATTERNS: ReadonlyArray<RegExp> = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /-----END [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\b[0-9a-f]{64}\b/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\b\d{8,12}:[A-Za-z0-9_-]{20,}\b/,
  /\bapp\d+:[A-Za-z0-9._-]{8,}\b/i,
  /\btgc_[A-Za-z0-9_-]+\b/i,
  /\b(?:tgcloud_|gh[pousr]_|github_pat_|sk-[A-Za-z0-9_-]{12,})/i,
  /(?:^|[?&;\s])(?:initData|hash)=[A-Za-z0-9%._-]{16,}/i,
];

function redactNonHex64SensitiveText(raw: string, jsonStringSafe = false): string {
  const pemBlockPattern = jsonStringSafe
    ? /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[^"\\]|\\.)*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi
    : /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi;

  return raw
    .replace(pemBlockPattern, '[REDACTED_PEM_KEY]')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/gi, '[REDACTED_PEM_HEADER]')
    .replace(/-----END [A-Z0-9 ]*PRIVATE KEY-----/gi, '[REDACTED_PEM_FOOTER]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\b\d{8,12}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_TG_BOT_TOKEN]')
    .replace(/\bapp\d+:[A-Za-z0-9._-]{8,}\b/gi, '[REDACTED_TGCLOUD_TOKEN]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]+\b/gi, '[REDACTED_GH_TOKEN]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]+\b/gi, '[REDACTED_GH_TOKEN]')
    .replace(/\btgc_[A-Za-z0-9_-]+\b/gi, '[REDACTED_TGCLOUD_TOKEN]')
    .replace(/\btgcloud_[A-Za-z0-9_-]+\b/gi, '[REDACTED_TGCLOUD_TOKEN]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/gi, '[REDACTED_API_KEY]')
    .replace(/(^|[?&;\s])(initData|hash)=[A-Za-z0-9%._-]{16,}/gi, '$1$2=[REDACTED]');
}

/**
 * Redacts all sensitive secret/token/PEM/challenge/initData patterns inline within a string.
 */
export function redactClientSensitiveText(raw: string): string {
  return redactNonHex64SensitiveText(raw, false).replace(/\b[0-9a-f]{64}\b/gi, '[REDACTED_HEX64]');
}

/**
 * Sanitizes any error text before rendering in the Admin UI so private keys,
 * 64-hex challenge tokens/digests, Bearer/bot/CLI/tgc/app tokens, or signed initData
 * can never leak to the DOM.
 */
export function sanitizeClientErrorText(
  raw: unknown,
  fallback = 'Synthetic probe request failed.'
): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const text = raw.replace(/[\r\n\t]+/g, ' ').trim();
  if (CLIENT_SENSITIVE_PATTERNS.some((re) => re.test(text))) {
    return fallback;
  }
  return text.slice(0, 240);
}

/**
 * Recursively sanitizes probe response objects before rendering in the UI `<pre>` viewer.
 * Redacts sensitive field names (evaluated on original keys before key sanitization),
 * sanitizes object keys themselves so PEM/secret markers cannot survive into JSON keys,
 * and redacts any embedded secret/token/PEM/hex64/initData values while preserving exact
 * 64-hex benign backup integrity digests (`snapshotSha256`, `manifestSha256`, `manifestDigest`).
 */
export function sanitizeClientOutputForDisplay(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return redactClientSensitiveText(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeClientOutputForDisplay(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      const isSensitiveKey = CLIENT_SENSITIVE_KEY_PATTERN.test(key);
      const isBenignDigestKey = BENIGN_SHA256_DIGEST_KEYS.has(key);
      const safeKey = isBenignDigestKey ? key : redactClientSensitiveText(key);
      if (isSensitiveKey) {
        out[safeKey] = '[REDACTED]';
      } else if (
        isBenignDigestKey &&
        typeof val === 'string' &&
        EXACT_SHA256_HEX_PATTERN.test(val.trim())
      ) {
        out[safeKey] = val.trim();
      } else if (out[safeKey] !== '[REDACTED]') {
        out[safeKey] = sanitizeClientOutputForDisplay(val, depth + 1);
      }
    }
    return out;
  }
  return redactClientSensitiveText(String(value));
}

function redactSerializedProbeJson(serializedJson: string): string {
  // Defense-in-depth second pass over JSON output without placeholder substitution:
  // 1. Apply all non-hex64 secret redactions with JSON-string-safe PEM matching so no
  //    regex can ever consume across serialized JSON string quotes or structural braces.
  // 2. In a single alternation pass, preserve ONLY exact allowlisted benign SHA-256 digest
  //    key-value pairs while redacting every other 64-hex sequence anywhere in the JSON string.
  //    Because no synthetic placeholder tokens are injected, user-controlled literals such as
  //    "__BENIGN_SHA256_PLACEHOLDER_0__" can never collide or corrupt serialized JSON.
  const withoutSecrets = redactNonHex64SensitiveText(serializedJson, true);
  return withoutSecrets.replace(
    /"(snapshotSha256|manifestSha256|manifestDigest)": "([0-9a-f]{64})"|\b[0-9a-f]{64}\b/gi,
    (_match, fieldName?: string, digestHex?: string) => {
      if (fieldName && digestHex) {
        if (BENIGN_SHA256_DIGEST_KEYS.has(fieldName)) {
          return `"${fieldName}": "${digestHex}"`;
        }
        return `"${fieldName}": "[REDACTED_HEX64]"`;
      }
      return '[REDACTED_HEX64]';
    }
  );
}

export function formatSanitizedProbeOutput(value: unknown): string {
  try {
    const sanitized = sanitizeClientOutputForDisplay(value);
    const serialized = JSON.stringify(sanitized, null, 2);
    if (typeof serialized !== 'string') {
      return '{"error":"Unable to serialize sanitized probe output"}';
    }
    const redacted = redactSerializedProbeJson(serialized);
    // Fail-closed JSON validity invariant: never emit malformed JSON
    JSON.parse(redacted);
    return redacted;
  } catch {
    return '{"error":"Unable to serialize sanitized probe output"}';
  }
}

function sampleClientMonotonicMs(): number | null {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    const v = performance.now();
    return Number.isFinite(v) ? v : null;
  }
  return null;
}

export type ServerlessCaller = <T>(
  endpoint: string,
  payload: Record<string, unknown>
) => Promise<T>;

export function defaultServerlessCall<T>(
  endpoint: string,
  payload: Record<string, unknown>
): Promise<T> {
  if (!isSyntheticProbesBridgeAvailable()) {
    return Promise.reject(
      new AdminSyntheticProbesError(
        'Telegram.WebApp.Serverless bridge is not present in this browser session.',
        { code: 'SERVERLESS_BRIDGE_UNAVAILABLE', errorType: 'BRIDGE_MISSING', rpcThrottled: false }
      )
    );
  }

  return new Promise<T>((resolve, reject) => {
    try {
      window.Telegram!.WebApp!.Serverless!.call(
        endpoint,
        payload,
        (err: TelegramServerlessCallError | null, result?: unknown) => {
          if (err) {
            const params =
              err.parameters && typeof err.parameters === 'object' ? err.parameters : {};
            const code =
              typeof params.code === 'string'
                ? params.code
                : typeof err.type === 'string'
                  ? err.type
                  : 'SERVERLESS_CALL_FAILED';
            const errorType = typeof err.type === 'string' ? err.type : code;
            const msg = sanitizeClientErrorText(
              params.message ?? err.message,
              'Synthetic probe request failed.'
            );
            reject(
              new AdminSyntheticProbesError(msg, {
                code,
                errorType,
                rpcThrottled: classifyRpcThrottle(errorType, msg),
              })
            );
            return;
          }
          resolve(result as T);
        }
      );
    } catch (caught) {
      const msg = sanitizeClientErrorText(
        caught instanceof Error ? caught.message : String(caught),
        'Unexpected bridge exception.'
      );
      reject(
        new AdminSyntheticProbesError(msg, {
          code: 'SERVERLESS_BRIDGE_EXCEPTION',
          errorType: 'BRIDGE_EXCEPTION',
          rpcThrottled: classifyRpcThrottle('BRIDGE_EXCEPTION', msg),
        })
      );
    }
  });
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/**
 * Strict half-open `[start, end)` concurrency interval analyzer.
 * - Keeps monotonic and wall-clock domains strictly separated (monotonic domain is used ONLY when
 *   all valid samples come from the same isolate and `performance.now`).
 * - Orders end events (`-1`) BEFORE start events (`+1`) at equal timestamps so sequential
 *   back-to-back calls `[10, 15)` and `[15, 20)` never misreport concurrency.
 * - Explicitly detects zero-duration intervals (`end <= start`) and never counts them as overlap.
 */
export function analyzeBackendConcurrencyIntervals(
  observations: ReadonlyArray<{
    startedAtMs: number | null;
    finishedAtMs: number | null;
    monotonicStartMs?: number | null;
    monotonicEndMs?: number | null;
    clockSource?: string | null;
    isolateInstanceId?: string | null;
  }>
): BackendConcurrencyAnalysis {
  const withWall = observations.filter(
    (o) =>
      typeof o.startedAtMs === 'number' &&
      typeof o.finishedAtMs === 'number' &&
      Number.isFinite(o.startedAtMs) &&
      Number.isFinite(o.finishedAtMs)
  );
  if (withWall.length === 0) {
    return {
      maxConcurrentInFlight: 0,
      strictOverlapPairCount: 0,
      zeroDurationIntervalCount: 0,
      positiveDurationIntervalCount: 0,
      validIntervalCount: 0,
      clockDomain: 'none',
      clockDomainsSeparated: true,
      provenConcurrent: false,
    };
  }

  const isolateSet = new Set(
    withWall
      .map((o) => (typeof o.isolateInstanceId === 'string' ? o.isolateInstanceId : ''))
      .filter(Boolean)
  );
  const allMonotonicSameIsolate =
    isolateSet.size === 1 &&
    withWall.every(
      (o) =>
        o.clockSource === 'performance.now' &&
        typeof o.monotonicStartMs === 'number' &&
        typeof o.monotonicEndMs === 'number' &&
        Number.isFinite(o.monotonicStartMs) &&
        Number.isFinite(o.monotonicEndMs)
    );

  const clockDomain: BackendConcurrencyAnalysis['clockDomain'] = allMonotonicSameIsolate
    ? 'backend_monotonic_single_isolate'
    : 'backend_wall_clock';

  const positiveIntervals: Array<{ start: number; end: number }> = [];
  let zeroDurationIntervalCount = 0;

  for (const obs of withWall) {
    const start = allMonotonicSameIsolate
      ? (obs.monotonicStartMs as number)
      : (obs.startedAtMs as number);
    const end = allMonotonicSameIsolate
      ? (obs.monotonicEndMs as number)
      : (obs.finishedAtMs as number);
    if (end <= start) {
      zeroDurationIntervalCount += 1;
      continue;
    }
    positiveIntervals.push({ start, end });
  }

  let strictOverlapPairCount = 0;
  for (let i = 0; i < positiveIntervals.length; i += 1) {
    for (let j = i + 1; j < positiveIntervals.length; j += 1) {
      if (
        positiveIntervals[i].start < positiveIntervals[j].end &&
        positiveIntervals[j].start < positiveIntervals[i].end
      ) {
        strictOverlapPairCount += 1;
      }
    }
  }

  const events: Array<{ ts: number; delta: number }> = [];
  for (const iv of positiveIntervals) {
    events.push({ ts: iv.start, delta: 1 });
    events.push({ ts: iv.end, delta: -1 });
  }
  // CRITICAL: end (-1) BEFORE start (+1) at identical timestamps
  events.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.delta - b.delta));

  let cur = 0;
  let maxConcurrent = positiveIntervals.length > 0 ? 0 : withWall.length > 0 ? 1 : 0;
  for (const ev of events) {
    cur += ev.delta;
    if (cur > maxConcurrent) maxConcurrent = cur;
  }

  return {
    maxConcurrentInFlight: maxConcurrent,
    strictOverlapPairCount,
    zeroDurationIntervalCount,
    positiveDurationIntervalCount: positiveIntervals.length,
    validIntervalCount: withWall.length,
    clockDomain,
    clockDomainsSeparated: true,
    provenConcurrent: maxConcurrent >= 2 && strictOverlapPairCount > 0,
  };
}

/**
 * Computes maximum simultaneous in-flight backend requests using strict half-open `[start, end)`
 * overlap rules (never inflating serial or zero-duration calls to `>= 2`).
 */
export function computeBackendMaxConcurrentInFlight(
  observations: ReadonlyArray<{
    startedAtMs: number | null;
    finishedAtMs: number | null;
    monotonicStartMs?: number | null;
    monotonicEndMs?: number | null;
    clockSource?: string | null;
    isolateInstanceId?: string | null;
  }>
): number {
  return analyzeBackendConcurrencyIntervals(observations).maxConcurrentInFlight;
}

export function aggregateFiveLayerConcurrency(
  probe: 'P2' | 'P6',
  probeAction: string,
  runId: string,
  observations: ConcurrentWorkerObservation[]
): FiveLayerConcurrencySummary {
  const isolates = new Set<string>();
  const dbExecValues: number[] = [];
  const clientRttValues: number[] = [];

  let rpcSucceededCount = 0;
  let rpcFailedCount = 0;
  let rpcThrottledCount = 0;
  let sqliteBusyCount = 0;
  let casWonCount = 0;
  let casLostCount = 0;
  let missingSeedRowCount = 0;
  let corruptReturnCount = 0;
  let okOutcomeCount = 0;
  let otherErrorCount = 0;

  for (const obs of observations) {
    clientRttValues.push(obs.clientRoundTripMs);
    if (obs.rpcSucceeded) {
      rpcSucceededCount += 1;
    } else {
      rpcFailedCount += 1;
    }
    if (obs.rpcThrottled) {
      rpcThrottledCount += 1;
    }
    if (obs.sqliteBusy || obs.outcome === 'SQLITE_BUSY') {
      sqliteBusyCount += 1;
    }
    if (obs.isolateInstanceId) {
      isolates.add(obs.isolateInstanceId);
    }
    if (typeof obs.dbExecMs === 'number' && Number.isFinite(obs.dbExecMs)) {
      dbExecValues.push(obs.dbExecMs);
    }

    switch (obs.outcome) {
      case 'CAS_WON':
        casWonCount += 1;
        break;
      case 'CAS_LOST':
        casLostCount += 1;
        break;
      case 'MISSING_SEED_ROW':
        missingSeedRowCount += 1;
        break;
      case 'CAS_CORRUPT_RETURN':
        corruptReturnCount += 1;
        break;
      case 'OK':
        okOutcomeCount += 1;
        break;
      case 'SQLITE_BUSY':
      case 'RPC_THROTTLED':
        break;
      default:
        otherErrorCount += 1;
        break;
    }
  }

  const concurrencyAnalysis = analyzeBackendConcurrencyIntervals(observations);

  return {
    probe,
    probeAction,
    runId,
    totalWorkers: observations.length,
    rpcSucceededCount,
    rpcFailedCount,
    rpcThrottledCount,
    sqliteBusyCount,
    casWonCount,
    casLostCount,
    missingSeedRowCount,
    corruptReturnCount,
    okOutcomeCount,
    otherErrorCount,
    maxConcurrentInFlight: concurrencyAnalysis.maxConcurrentInFlight,
    strictOverlapPairCount: concurrencyAnalysis.strictOverlapPairCount,
    zeroDurationIntervalCount: concurrencyAnalysis.zeroDurationIntervalCount,
    positiveDurationIntervalCount: concurrencyAnalysis.positiveDurationIntervalCount,
    clockDomain: concurrencyAnalysis.clockDomain,
    clockDomainsSeparated: concurrencyAnalysis.clockDomainsSeparated,
    provenConcurrent: concurrencyAnalysis.provenConcurrent,
    distinctIsolateCount: isolates.size,
    distinctIsolateIds: Array.from(isolates),
    dbExecMsP50: percentile(dbExecValues, 50),
    dbExecMsP95: percentile(dbExecValues, 95),
    dbExecMsMax: dbExecValues.length ? Math.max(...dbExecValues) : null,
    clientRttMsP50: percentile(clientRttValues, 50),
    clientRttMsP95: percentile(clientRttValues, 95),
    clientRttMsMax: clientRttValues.length ? Math.max(...clientRttValues) : null,
    observations,
  };
}

export function createAdminSyntheticProbesClient(caller: ServerlessCaller = defaultServerlessCall) {
  const call = <T>(payload: Record<string, unknown>) =>
    caller<T>(ADMIN_SYNTHETIC_PROBES_ENDPOINT, payload);

  async function status(runId?: string): Promise<ProbeStatusResponse> {
    return call<ProbeStatusResponse>(runId ? { action: 'status', runId } : { action: 'status' });
  }

  async function readRun(runId: string): Promise<Record<string, unknown>> {
    return call<Record<string, unknown>>({ action: 'readRun', runId });
  }

  async function verify(
    runId: string,
    probe: ProbeId,
    probeAction: string,
    params?: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    return call<Record<string, unknown>>({
      action: 'verify',
      runId,
      probe,
      probeAction,
      ...(params ? { params } : {}),
    });
  }

  async function issueChallenge(
    runId: string,
    probe: ProbeCleanupTarget,
    targetAction: string,
    targetProbeAction?: string
  ): Promise<IssueSingleChallengeResponse> {
    return call<IssueSingleChallengeResponse>({
      action: 'issueChallenge',
      runId,
      probe,
      targetAction,
      ...(targetProbeAction ? { targetProbeAction } : {}),
    });
  }

  async function issueBatchChallenge(
    runId: string,
    probe: ProbeId,
    targetProbeAction: string,
    maxUses: number
  ): Promise<IssueBatchChallengeResponse> {
    return call<IssueBatchChallengeResponse>({
      action: 'issueBatchChallenge',
      runId,
      probe,
      targetAction: 'runConcurrentStep',
      targetProbeAction,
      maxUses,
    });
  }

  async function runSingleMutating<T = Record<string, unknown>>(opts: {
    runId: string;
    probe: ProbeCleanupTarget;
    action:
      | 'seed'
      | 'runStep'
      | 'backup_seed'
      | 'export_step'
      | 'verify_archive'
      | 'restore_step'
      | 'verify_integrity'
      | 'cleanup';
    probeAction?: string;
    params?: Record<string, unknown>;
  }): Promise<T> {
    const targetProbeAction =
      opts.action === 'runStep' || opts.action === 'seed' ? opts.probeAction : opts.action;
    const ch = await issueChallenge(opts.runId, opts.probe, opts.action, targetProbeAction);
    const payload: Record<string, unknown> = {
      action: opts.action,
      runId: opts.runId,
      probe: opts.probe,
      challenge: ch.challenge,
    };
    if (opts.probeAction && (opts.action === 'seed' || opts.action === 'runStep')) {
      payload.probeAction = opts.probeAction;
    }
    if (opts.params && opts.action !== 'cleanup') {
      payload.params = opts.params;
    }
    return call<T>(payload);
  }

  async function runConcurrentBatch(opts: {
    runId: string;
    probe: 'P2' | 'P6';
    probeAction: 'attempt' | 'p6e_write' | 'p6e_hot_update';
    workerCount: number;
  }): Promise<FiveLayerConcurrencySummary> {
    const clampedWorkers = Math.max(1, Math.min(20, Math.floor(opts.workerCount)));
    const batch = await issueBatchChallenge(
      opts.runId,
      opts.probe,
      opts.probeAction,
      clampedWorkers
    );

    const observations = await Promise.all(
      Array.from({ length: clampedWorkers }, async (_, workerSlot) => {
        const clientDispatchedAtMs = Date.now();
        const clientMonoStart = sampleClientMonotonicMs();
        try {
          const response = await call<{
            isolateInstanceId?: string;
            result?: {
              startedAtMs?: number;
              finishedAtMs?: number;
              monotonicStartMs?: number;
              monotonicEndMs?: number;
              clockSource?: string;
              dbExecMs?: number;
              durationMs?: number;
              isolateInstanceId?: string;
              outcome?: string;
              sqliteBusy?: boolean;
            };
          }>({
            action: 'runConcurrentStep',
            runId: opts.runId,
            probe: opts.probe,
            probeAction: opts.probeAction,
            challenge: batch.challenge,
            workerSlot,
            workerId: `${opts.probe.toLowerCase()}_w${workerSlot}`,
          });
          const clientMonoEnd = sampleClientMonotonicMs();
          const clientCompletedAtMs = Date.now();
          const clientRoundTripMs =
            clientMonoStart !== null && clientMonoEnd !== null
              ? Math.max(0, Math.round((clientMonoEnd - clientMonoStart) * 1000) / 1000)
              : Math.max(0, clientCompletedAtMs - clientDispatchedAtMs);
          const res = response?.result ?? {};
          const outcome = typeof res.outcome === 'string' ? res.outcome : 'UNKNOWN';
          return {
            workerSlot,
            clientDispatchedAtMs,
            clientCompletedAtMs,
            clientRoundTripMs,
            rpcSucceeded: true,
            rpcErrorType: null,
            rpcThrottled: false,
            startedAtMs: typeof res.startedAtMs === 'number' ? res.startedAtMs : null,
            finishedAtMs: typeof res.finishedAtMs === 'number' ? res.finishedAtMs : null,
            monotonicStartMs:
              typeof res.monotonicStartMs === 'number' ? res.monotonicStartMs : null,
            monotonicEndMs: typeof res.monotonicEndMs === 'number' ? res.monotonicEndMs : null,
            clockSource: typeof res.clockSource === 'string' ? res.clockSource : null,
            dbExecMs: typeof res.dbExecMs === 'number' ? res.dbExecMs : null,
            backendDurationMs: typeof res.durationMs === 'number' ? res.durationMs : null,
            isolateInstanceId:
              typeof res.isolateInstanceId === 'string'
                ? res.isolateInstanceId
                : typeof response?.isolateInstanceId === 'string'
                  ? response.isolateInstanceId
                  : null,
            outcome,
            sqliteBusy: Boolean(res.sqliteBusy) || outcome === 'SQLITE_BUSY',
          } satisfies ConcurrentWorkerObservation;
        } catch (err) {
          const clientMonoEnd = sampleClientMonotonicMs();
          const clientCompletedAtMs = Date.now();
          const clientRoundTripMs =
            clientMonoStart !== null && clientMonoEnd !== null
              ? Math.max(0, Math.round((clientMonoEnd - clientMonoStart) * 1000) / 1000)
              : Math.max(0, clientCompletedAtMs - clientDispatchedAtMs);
          const rpcErrorType =
            err instanceof AdminSyntheticProbesError ? err.errorType : 'RPC_ERROR';
          const rpcThrottled =
            err instanceof AdminSyntheticProbesError
              ? err.rpcThrottled
              : classifyRpcThrottle(rpcErrorType, String(err));
          return {
            workerSlot,
            clientDispatchedAtMs,
            clientCompletedAtMs,
            clientRoundTripMs,
            rpcSucceeded: false,
            rpcErrorType,
            rpcThrottled,
            startedAtMs: null,
            finishedAtMs: null,
            monotonicStartMs: null,
            monotonicEndMs: null,
            clockSource: null,
            dbExecMs: null,
            backendDurationMs: null,
            isolateInstanceId: null,
            outcome: rpcThrottled ? 'RPC_THROTTLED' : 'RPC_ERROR',
            sqliteBusy: false,
          } satisfies ConcurrentWorkerObservation;
        }
      })
    );

    return aggregateFiveLayerConcurrency(opts.probe, opts.probeAction, opts.runId, observations);
  }

  return {
    status,
    readRun,
    verify,
    issueChallenge,
    issueBatchChallenge,
    runSingleMutating,
    runConcurrentBatch,
  };
}

export const adminSyntheticProbesClient = createAdminSyntheticProbesClient();
