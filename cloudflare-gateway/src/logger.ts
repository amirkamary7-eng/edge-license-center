import type { GatewayErrorCode, SafeLogEntry } from './types';

/**
 * Emits structured JSON logs containing ONLY non-sensitive operational metadata.
 * Strictly omits:
 * - Authorization headers, signatures, device public keys, tokens, secrets
 * - Raw request/response bodies and query strings
 * - Client PII or raw IP addresses
 */
export function emitSafeLog(
  params: {
    nowMs: number;
    requestId: string;
    method: string;
    path: string;
    status: number;
    durationMs: number;
    errorCode?: GatewayErrorCode;
    cfRay?: string | null;
  },
  sink?: (entry: SafeLogEntry) => void
): SafeLogEntry {
  const level: SafeLogEntry['level'] =
    params.status >= 500 ? 'error' : params.status >= 400 ? 'warn' : 'info';

  const entry: SafeLogEntry = {
    timestamp: new Date(params.nowMs).toISOString(),
    level,
    requestId: params.requestId,
    method: params.method.toUpperCase(),
    // Log pathname only; never log query strings that could carry sensitive parameters.
    path: params.path.split('?')[0] ?? '/',
    status: params.status,
    durationMs: Math.max(0, Math.round(params.durationMs)),
    ...(params.errorCode ? { errorCode: params.errorCode } : {}),
    ...(params.cfRay ? { cfRay: params.cfRay.slice(0, 64) } : {}),
  };

  if (sink) {
    sink(entry);
  } else {
    console.log(JSON.stringify(entry));
  }
  return entry;
}
