/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.2
 * Probe Suite Runtime Guards, Action Allowlist, Canonical JSON & Safe Telemetry Helpers
 *
 * Enforces:
 * - Strict synthetic `runId` validation (`/^stg_[a-z0-9_-]{4,48}$/`).
 * - Explicit allowed-action validation before any database access (zero silent mutating defaults).
 * - Comprehensive secret redaction (Bearer, Telegram bot tokens, tgcloud CLI tokens, GitHub tokens, PEM blocks).
 * - Chunked Base64URL encoding and deterministic canonical JSON serialization (sorted keys).
 */

export const STAGING_SUITE_VERSION = '1.8.5.1.23.2-local-corrected-v2';
const SAFE_RUN_ID_PATTERN = /^stg_[a-z0-9_-]{4,48}$/;

export function assertSyntheticRunId(rawRunId) {
  if (typeof rawRunId !== 'string' || !SAFE_RUN_ID_PATTERN.test(rawRunId)) {
    throw new Error(
      'STAGING_GUARD_REJECTED: runId must match /^stg_[a-z0-9_-]{4,48}$/ (synthetic IDs only).'
    );
  }
  return rawRunId;
}

export function assertAllowedAction(rawAction, allowedActions) {
  if (typeof rawAction !== 'string' || !rawAction.trim()) {
    throw new Error(
      `STAGING_GUARD_REJECTED: explicit action is required. Allowed: [${Array.from(allowedActions).join(', ')}]`
    );
  }
  const action = rawAction.trim();
  if (!allowedActions.has(action)) {
    throw new Error(
      `STAGING_GUARD_REJECTED: unsupported action "${action.slice(0, 64)}". Allowed: [${Array.from(allowedActions).join(', ')}]`
    );
  }
  return action;
}

export function nowClock() {
  const ms = Date.now();
  const sec = Math.floor(ms / 1000);
  return {
    ms,
    sec,
    iso: new Date(ms).toISOString(),
  };
}

export function serializeSafeError(err) {
  if (!err) {
    return { name: 'UnknownError', code: null, message: 'Unknown error' };
  }
  const rawMessage = err instanceof Error ? err.message : String(err);
  const sanitized = rawMessage
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PEM_KEY]')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PEM_HEADER]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b\d{8,12}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_TG_BOT_TOKEN]')
    .replace(/\bapp\d+:[A-Za-z0-9._-]{8,}\b/gi, '[REDACTED_TGCLOUD_TOKEN]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]+\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/\btgc_[A-Za-z0-9_-]+\b/g, '[REDACTED_TGCLOUD_TOKEN]')
    .slice(0, 500);

  return {
    name: err instanceof Error ? err.name : 'Error',
    code: typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : null,
    message: sanitized,
  };
}

export function isSqliteUniqueConstraintError(err, expectedIdentifier = '') {
  if (!err) return false;
  const code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : '';
  const msg = err instanceof Error ? err.message : String(err);
  const isUnique =
    /SQLITE_CONSTRAINT_UNIQUE/i.test(code) ||
    /SQLITE_CONSTRAINT_PRIMARYKEY/i.test(code) ||
    /UNIQUE constraint failed/i.test(msg);
  if (!isUnique) return false;
  if (!expectedIdentifier) return true;
  return msg.includes(expectedIdentifier) || /UNIQUE constraint failed/i.test(msg);
}

export function canonicalJsonStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const pairs = [];
  for (const key of keys) {
    const val = value[key];
    if (val === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${canonicalJsonStringify(val)}`);
  }
  return `{${pairs.join(',')}}`;
}

export function bytesToBase64Url(bytes) {
  const CHUNK_SIZE = 8192;
  const parts = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(str) {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return bytesToHex(new Uint8Array(digest));
}
