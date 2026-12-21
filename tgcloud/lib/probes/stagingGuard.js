/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.7
 * Synthetic Probe Runtime Guards, Isolation Validators & 5-Layer Telemetry Helpers
 * (`tgcloud/lib/probes/stagingGuard.js`)
 *
 * Security & Isolation Invariants:
 * - Strict synthetic `runId` allowlist: `/^stg_[a-z0-9_-]{4,48}$/`.
 * - Strict synthetic table prefix (`stg_*`) and KV key prefix (`stg:*`) allowlists.
 * - Explicit production table and KV key blocklists (fail-closed).
 * - Hardened SSRF URL validator (IPv4 private/reserved, 127.0.0.0/8, IPv4-mapped IPv6,
 *   IPv6 ULA/link-local/multicast, embedded credentials, non-HTTPS, local/internal domains,
 *   and explicit DNS-rebinding note for V8 isolate `sdk/fetch`).
 * - Comprehensive secret/token/PEM redaction in sanitized errors.
 * - Strict `isSqliteUniqueConstraintError(err, expectedIdentifier)` enforcement.
 * - Clock-domain-separated timing (`Date.now()` wall clock vs `performance.now()` monotonic)
 *   and strict half-open interval concurrency analysis that NEVER reports serial or
 *   zero-duration equal-ms execution as concurrent.
 */

export const PROBE_SUITE_VERSION = '1.8.5.1.24.4-p6a-disabled-hardened-v4';

/**
 * Explicit local-verification SDK compatibility manifest.
 * Audited offline against official `@tgcloud/cli@0.3.0` (`src/templates/docs/tgcloud-sdk.md`).
 * `@tgcloud/cli` is NOT installed in the project repository. Documentation evidence is NEVER
 * promoted to live cloud-runtime proof; `cloudExecutionEnabled` remains strictly `false`.
 */
export const SDK_COMPATIBILITY_MANIFEST = Object.freeze({
  cloudExecutionEnabled: false,
  localTgcloudCliInstalled: false,
  officialReferencePackage: '@tgcloud/cli@0.3.0',
  cloudRuntimeVerified: false,
  p6aOutboundFetchEnabled: false,
  p6aStatus: 'DISABLED_SECURITY_BLOCK',
  classificationSemantics: Object.freeze({
    DOCUMENTED_OFFICIAL:
      'Documented in official @tgcloud/cli@0.3.0 SDK docs; NOT yet verified in live cloud runtime.',
    UNVERIFIED_CLOUD:
      'Undocumented in @tgcloud/cli@0.3.0 and/or requires live cloud-runtime verification.',
    NOT_SUPPORTED: 'Confirmed unsupported in official @tgcloud/cli@0.3.0 SDK docs.',
  }),
  surfaces: Object.freeze({
    // Officially documented in @tgcloud/cli@0.3.0 (still requires live cloud verification)
    'sdk:db.select/insert/delete+onConflictDoNothing+returning': 'DOCUMENTED_OFFICIAL',
    'sdk:kv.get/kv.set': 'DOCUMENTED_OFFICIAL',
    'sdk:kv.get({consistent:true})': 'DOCUMENTED_OFFICIAL',
    'sdk:kv.delete': 'DOCUMENTED_OFFICIAL',
    'sdk:EndpointError': 'DOCUMENTED_OFFICIAL',
    'sdk:ctx.initData': 'DOCUMENTED_OFFICIAL',
    'sdk/db:db.all/db.run(sql`...`)': 'DOCUMENTED_OFFICIAL',
    'sdk/db:db.all_column_name_row_objects': 'DOCUMENTED_OFFICIAL',
    'sdk/db:sql.raw': 'DOCUMENTED_OFFICIAL',
    'sdk/db:db.update().returning()': 'DOCUMENTED_OFFICIAL',
    'sdk/db:db.insert().values([...])_batch': 'DOCUMENTED_OFFICIAL',
    'sdk/db:asc/desc+orderBy': 'DOCUMENTED_OFFICIAL',
    'sdk/tasks:tasks.enqueue': 'DOCUMENTED_OFFICIAL',
    'sdk/tasks:handler(input,ctx)': 'DOCUMENTED_OFFICIAL',
    'sdk/fetch:fetch': 'DOCUMENTED_OFFICIAL',
    'sdk/fetch:response.url': 'DOCUMENTED_OFFICIAL',

    // Confirmed unsupported in @tgcloud/cli@0.3.0
    'sdk:kv.del': 'NOT_SUPPORTED',
    'sdk/db:references/foreignKey': 'NOT_SUPPORTED',
    'runtime:setTimeout/setInterval': 'NOT_SUPPORTED',

    // Unverified cloud-runtime / undocumented surfaces
    'sdk/db:db.execute': 'UNVERIFIED_CLOUD',
    'sdk/db:db.transaction': 'UNVERIFIED_CLOUD',
    'sdk/db:raw_BEGIN_IMMEDIATE_COMMIT_ROLLBACK': 'UNVERIFIED_CLOUD',
    'sdk/db:uniqueIndex().where(sql`...`)_column_interpolation': 'UNVERIFIED_CLOUD',
    'sdk/db:PRAGMA_quick_check_integrity_check': 'UNVERIFIED_CLOUD',
    'sdk/db:sqlite_master': 'UNVERIFIED_CLOUD',
    'sdk/db:sqlite_sequence_update': 'UNVERIFIED_CLOUD',
    'tgcloud/schema.js:non_table_exports': 'UNVERIFIED_CLOUD',
    'sdk/fetch:redirect_option': 'UNVERIFIED_CLOUD',
    'sdk/fetch:response.redirected': 'UNVERIFIED_CLOUD',
    'webcrypto:RSASSA-PKCS1-v1_5_RSA2048': 'UNVERIFIED_CLOUD',
    'webcrypto:Ed25519_keygen_pkcs8_spki': 'UNVERIFIED_CLOUD',
    'webcrypto:AES-256-GCM': 'UNVERIFIED_CLOUD',
    'webcrypto:SHA-256_and_getRandomValues': 'UNVERIFIED_CLOUD',
    'runtime:performance.now': 'UNVERIFIED_CLOUD',
    'client:Telegram.WebApp.Serverless.call_concurrency': 'UNVERIFIED_CLOUD',
  }),
});

const SAFE_RUN_ID_PATTERN = /^stg_[a-z0-9_-]{4,48}$/;
const SAFE_SYNTHETIC_TABLE_PATTERN = /^stg_[a-z0-9_]{2,60}$/;
const SAFE_SYNTHETIC_KV_KEY_PATTERN = /^stg:[a-z0-9:._-]{2,120}$/;

export const FORBIDDEN_PRODUCTION_TABLES = Object.freeze(
  new Set([
    'users',
    'devices',
    'trial_activations',
    'request_nonces',
    'audit_logs',
    'orders',
    'payments',
    'subscriptions',
    'licenses',
    'license_history',
    'commercial_idempotency',
    'subscription_order_applications',
    'entity_fences',
    'refunds',
    'admins',
    'plans',
    'system_settings',
    'support_tickets',
    'notifications',
  ])
);

export const FORBIDDEN_PRODUCTION_KV_PREFIXES = Object.freeze(['secrets:', 'config:']);

function createIsolateInstanceId() {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(4);
      globalThis.crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fallback below
  }
  return Math.random().toString(16).slice(2, 10).padEnd(8, '0');
}

/**
 * Ephemeral in-memory identifier unique to this V8 isolate / worker thread load (non-secret).
 */
export const ISOLATE_INSTANCE_ID = createIsolateInstanceId();

export function assertSyntheticRunId(rawRunId) {
  if (typeof rawRunId !== 'string' || !SAFE_RUN_ID_PATTERN.test(rawRunId)) {
    throw new Error(
      'STAGING_GUARD_REJECTED: runId must match /^stg_[a-z0-9_-]{4,48}$/ (synthetic IDs only).'
    );
  }
  return rawRunId;
}

export function assertSyntheticTableName(tableName) {
  if (
    typeof tableName !== 'string' ||
    !SAFE_SYNTHETIC_TABLE_PATTERN.test(tableName) ||
    FORBIDDEN_PRODUCTION_TABLES.has(tableName)
  ) {
    throw new Error('STAGING_GUARD_REJECTED: table name is not an authorized synthetic stg_* table.');
  }
  return tableName;
}

export function assertSyntheticKvKey(kvKey) {
  if (
    typeof kvKey !== 'string' ||
    !SAFE_SYNTHETIC_KV_KEY_PATTERN.test(kvKey) ||
    FORBIDDEN_PRODUCTION_KV_PREFIXES.some((prefix) => kvKey.startsWith(prefix))
  ) {
    throw new Error('STAGING_GUARD_REJECTED: KV key must use synthetic stg:* prefix only.');
  }
  return kvKey;
}

/**
 * Deletes a synthetic KV key (`stg:*` only) using `kv.delete` (documented Telegram Serverless API).
 * Fails closed if the KV key is non-synthetic or if `kv.delete` is unavailable.
 */
export async function deleteSyntheticKvKey(kvClient, rawKey) {
  const key = assertSyntheticKvKey(rawKey);
  if (!kvClient || typeof kvClient.delete !== 'function') {
    throw new Error('KV_DELETE_UNAVAILABLE: kv.delete(key) is not exposed by this KV runtime.');
  }
  return kvClient.delete(key);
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
      `STAGING_GUARD_REJECTED: unsupported action "${action.slice(0, 64)}".`
    );
  }
  return action;
}

function parseIpv4Octets(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const octets = m.slice(1).map((n) => Number(n));
  if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    return null;
  }
  return octets;
}

function isBlockedIpv4Octets(octets) {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 ("this network")
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT RFC 6598)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function expandIpv6ToWords(rawIpv6) {
  let addr = rawIpv6.toLowerCase();
  if (addr.includes('%')) {
    return null; // Reject zone IDs
  }
  // Handle embedded IPv4 suffix (e.g. ::ffff:127.0.0.1)
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const octets = parseIpv4Octets(addr.slice(lastColon + 1));
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;

  const fullParts = [...left, ...Array(missing).fill('0'), ...right];
  if (fullParts.length !== 8) return null;
  const words = [];
  for (const part of fullParts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    words.push(Number.parseInt(part, 16));
  }
  return words;
}

function isBlockedIpv6Literal(bracketedOrRawHost) {
  const unwrapped = bracketedOrRawHost.startsWith('[') && bracketedOrRawHost.endsWith(']')
    ? bracketedOrRawHost.slice(1, -1)
    : bracketedOrRawHost;
  const words = expandIpv6ToWords(unwrapped);
  if (!words) {
    // Malformed or zone-ID IPv6 -> fail closed
    return true;
  }
  const allZero = words.every((w) => w === 0);
  if (allZero) return true; // :: unspecified
  const isLoopback = words.slice(0, 7).every((w) => w === 0) && words[7] === 1;
  if (isLoopback) return true; // ::1 loopback

  // IPv4-mapped IPv6 (::ffff:0:0/96)
  const isIpv4Mapped =
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0xffff;
  // IPv4-translated IPv6 (::ffff:0:0:0/96, RFC 2765 — non-globally-reachable per RFC 6890)
  const isIpv4Translated =
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0xffff &&
    words[5] === 0;
  if (isIpv4Translated) return true;
  // Deprecated IPv4-compatible IPv6 (::/96)
  const isIpv4Compatible =
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0;
  // RFC 8215 Local-Use NAT64 (64:ff9b:1::/48) — reject unconditionally
  const isNat64LocalUse =
    words[0] === 0x0064 &&
    words[1] === 0xff9b &&
    words[2] === 0x0001;
  if (isNat64LocalUse) return true;
  // RFC 6052 Well-Known NAT64 (64:ff9b::/96) — inspect embedded IPv4
  const isNat64WellKnown =
    words[0] === 0x0064 &&
    words[1] === 0xff9b &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0;
  if (isIpv4Mapped || isIpv4Compatible || isNat64WellKnown) {
    const embeddedOctets = [
      (words[6] >> 8) & 0xff,
      words[6] & 0xff,
      (words[7] >> 8) & 0xff,
      words[7] & 0xff,
    ];
    if (isBlockedIpv4Octets(embeddedOctets)) {
      return true;
    }
  }

  // Unique Local Address (fc00::/7)
  if ((words[0] & 0xfe00) === 0xfc00) return true;
  // Link-Local (fe80::/10)
  if ((words[0] & 0xffc0) === 0xfe80) return true;
  // Site-Local deprecated (fec0::/10)
  if ((words[0] & 0xffc0) === 0xfec0) return true;
  // Multicast (ff00::/8)
  if ((words[0] & 0xff00) === 0xff00) return true;
  // Discard-only (100::/64)
  if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true;
  // Documentation (2001:db8::/32)
  if (words[0] === 0x2001 && words[1] === 0x0db8) return true;
  // Teredo (2001:0000::/32) & 6to4 (2002::/16)
  if (words[0] === 0x2001 && words[1] === 0x0000) return true;
  if (words[0] === 0x2002) return true;

  return false;
}

/**
 * Hardened SSRF validator for outbound HTTPS probe targets.
 *
 * DNS-Rebinding & Redirect Limitation Note:
 * Inside Telegram Serverless V8 isolates (`sdk/fetch`), JavaScript has no DNS resolver or
 * socket-pinning API, and `sdk/fetch` documents automatic redirect following (`res.url` is
 * the final URL after hops; `redirect: 'error'` is undocumented). Static URL validation and
 * post-response `res.url` host/policy revalidation reduce redirect exposure, but do NOT
 * completely prevent DNS rebinding or all redirect-based SSRF; full runtime enforcement
 * relies on strict owner-only authentication and platform egress IP/redirect filtering.
 */
export function assertSafeHttpsExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('STAGING_GUARD_REJECTED: explicit HTTPS URL is required.');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('STAGING_GUARD_REJECTED: malformed URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('STAGING_GUARD_REJECTED: only https:// URLs are permitted.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('STAGING_GUARD_REJECTED: embedded URL credentials are forbidden.');
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host) {
    throw new Error('STAGING_GUARD_REJECTED: URL hostname is required.');
  }

  // Reject local/internal domain names & single-label hostnames
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain') ||
    host.endsWith('.home.arpa') ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    throw new Error('STAGING_GUARD_REJECTED: private, loopback, or internal hosts are forbidden.');
  }

  // IPv6 literal check (URL.hostname wraps IPv6 in `[...]`)
  if (host.startsWith('[') || host.includes(':')) {
    if (isBlockedIpv6Literal(host)) {
      throw new Error('STAGING_GUARD_REJECTED: private, loopback, or reserved IPv6 hosts are forbidden.');
    }
    return parsed.toString();
  }

  // IPv4 literal check (WHATWG URL normalizes decimal/octal/hex IPv4 into dotted-quad)
  const ipv4Octets = parseIpv4Octets(host);
  if (ipv4Octets) {
    if (isBlockedIpv4Octets(ipv4Octets)) {
      throw new Error('STAGING_GUARD_REJECTED: private, loopback, or reserved IPv4 hosts are forbidden.');
    }
    return parsed.toString();
  }

  // Require at least one dot for public DNS hostnames (blocks bare intranet names)
  if (!host.includes('.')) {
    throw new Error('STAGING_GUARD_REJECTED: single-label hostnames are forbidden.');
  }

  return parsed.toString();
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

/**
 * Returns a monotonic timestamp in milliseconds (`performance.now()` when exposed by runtime)
 * strictly separated from UTC wall-clock `Date.now()`. Never compare monotonic values across
 * distinct V8 isolates or OS worker threads.
 */
export function nowMonotonicSample() {
  if (typeof globalThis.performance !== 'undefined' && typeof globalThis.performance.now === 'function') {
    const ms = globalThis.performance.now();
    if (typeof ms === 'number' && Number.isFinite(ms)) {
      return {
        ms,
        clockSource: 'performance.now',
      };
    }
  }
  return {
    ms: Date.now(),
    clockSource: 'Date.now',
  };
}

export function roundDurationMs(deltaMs) {
  if (typeof deltaMs !== 'number' || !Number.isFinite(deltaMs)) {
    throw new RangeError('INVALID_DURATION_MS: expected a finite numeric duration in milliseconds.');
  }
  if (deltaMs < 0) {
    return 0;
  }
  return Math.round(deltaMs * 1000) / 1000;
}

function readOwnPropertySafe(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) {
    return { present: false, valid: false, value: undefined };
  }
  try {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) {
      return { present: false, valid: false, value: undefined };
    }
    const value = obj[key];
    if (value === undefined || value === null) {
      return { present: false, valid: false, value: undefined };
    }
    return { present: true, valid: true, value };
  } catch {
    return { present: true, valid: false, value: undefined };
  }
}

function safeCoercePrimitiveMessage(val) {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') {
    return String(val);
  }
  try {
    return String(val);
  } catch {
    return '[UnserializableError]';
  }
}

function parseStrictOwnString(prop) {
  if (!prop.present) return { present: false, valid: true, value: '' };
  if (!prop.valid || typeof prop.value !== 'string') {
    return { present: true, valid: false, value: '' };
  }
  const trimmed = prop.value.trim();
  if (!trimmed) return { present: false, valid: true, value: '' };
  return { present: true, valid: true, value: trimmed };
}

function parseStrictHttpStatus(prop) {
  if (!prop.present) return { present: false, valid: true, value: null };
  if (!prop.valid) return { present: true, valid: false, value: null };
  const val = prop.value;
  if (typeof val === 'number') {
    if (Number.isFinite(val) && Number.isInteger(val) && val >= 100 && val <= 599) {
      return { present: true, valid: true, value: val };
    }
    return { present: true, valid: false, value: null };
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return { present: false, valid: true, value: null };
    if (/^\d{3}$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      if (parsed >= 100 && parsed <= 599) {
        return { present: true, valid: true, value: parsed };
      }
    }
    return { present: true, valid: false, value: null };
  }
  return { present: true, valid: false, value: null };
}

function inspectOwnKvErrorFields(err) {
  if (err === null || err === undefined) {
    return { valid: false };
  }
  if (typeof err === 'string') {
    const trimmed = err.trim();
    return {
      valid: true,
      hasStructured: false,
      type: null,
      code: null,
      status: null,
      statusCode: null,
      description: '',
      message: trimmed,
      isErrorInstance: false,
      isRawString: true,
    };
  }
  if (typeof err !== 'object') {
    return { valid: false };
  }

  let isErrorInstance = false;
  try {
    isErrorInstance = err instanceof Error;
  } catch {
    return { valid: false };
  }

  const typeProp = parseStrictOwnString(readOwnPropertySafe(err, 'type'));
  const codeProp = parseStrictOwnString(readOwnPropertySafe(err, 'code'));
  const statusProp = parseStrictHttpStatus(readOwnPropertySafe(err, 'status'));
  const statusCodeProp = parseStrictHttpStatus(readOwnPropertySafe(err, 'statusCode'));
  const descProp = parseStrictOwnString(readOwnPropertySafe(err, 'description'));
  const msgProp = parseStrictOwnString(readOwnPropertySafe(err, 'message'));

  // Any malformed, non-primitive, coercion-based, or throwing own property fails closed
  if (
    !typeProp.valid ||
    !codeProp.valid ||
    !statusProp.valid ||
    !statusCodeProp.valid ||
    !descProp.valid ||
    !msgProp.valid
  ) {
    return { valid: false };
  }

  const hasStructured =
    typeProp.present || codeProp.present || statusProp.present || statusCodeProp.present;

  return {
    valid: true,
    hasStructured,
    type: typeProp.present ? typeProp.value : null,
    code: codeProp.present ? codeProp.value : null,
    status: statusProp.present ? statusProp.value : null,
    statusCode: statusCodeProp.present ? statusCodeProp.value : null,
    description: descProp.present ? descProp.value : '',
    message: msgProp.present ? msgProp.value : '',
    isErrorInstance,
    isRawString: false,
  };
}

export function serializeSafeError(err) {
  if (!err) {
    return { name: 'UnknownError', code: null, message: 'Unknown error' };
  }
  let isErrInstance = false;
  try {
    isErrInstance = err instanceof Error;
  } catch {
    isErrInstance = false;
  }

  const msgProp = readOwnPropertySafe(err, 'message');
  const descProp = readOwnPropertySafe(err, 'description');
  const codeProp = readOwnPropertySafe(err, 'code');
  const typeProp = readOwnPropertySafe(err, 'type');
  const nameProp = readOwnPropertySafe(err, 'name');

  const rawMessage =
    isErrInstance && msgProp.valid && typeof msgProp.value === 'string'
      ? msgProp.value
      : descProp.valid && typeof descProp.value === 'string'
        ? descProp.value
        : msgProp.valid && typeof msgProp.value === 'string'
          ? msgProp.value
          : safeCoercePrimitiveMessage(err);

  const sanitized = rawMessage
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      '[REDACTED_PEM_KEY]'
    )
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PEM_HEADER]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b\d{8,12}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_TG_BOT_TOKEN]')
    .replace(/\bapp\d+:[A-Za-z0-9._-]{8,}\b/gi, '[REDACTED_TGCLOUD_TOKEN]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]+\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/\btgc_[A-Za-z0-9_-]+\b/g, '[REDACTED_TGCLOUD_TOKEN]')
    .replace(/\b[0-9a-f]{64}\b/gi, '[REDACTED_HEX64]')
    .slice(0, 400);

  const code =
    codeProp.valid && typeof codeProp.value === 'string'
      ? codeProp.value
      : codeProp.valid && typeof codeProp.value === 'number' && Number.isFinite(codeProp.value)
        ? String(codeProp.value)
        : typeProp.valid && typeof typeProp.value === 'string'
          ? typeProp.value
          : null;

  const safeName =
    nameProp.valid && typeof nameProp.value === 'string'
      ? nameProp.value
      : isErrInstance
        ? 'Error'
        : 'Error';

  return {
    name: safeName,
    code,
    message: sanitized,
  };
}

const KV_RATE_LIMIT_TOKEN_RE = /^(?:RATE_LIMITED|TOO_MANY_REQUESTS|429)$/i;
const KV_RATE_LIMIT_TEXT_RE =
  /(?:\b(?:RATE_LIMITED|TOO_MANY_REQUESTS)\b|\b(?:HTTP|STATUS|ERROR)\s*:?\s*429\b|^429$)/i;
const KV_RATE_LIMIT_CONFLICT_TEXT_RE =
  /\b(?:INTERNAL_ERROR|FORBIDDEN|UNAVAILABLE|NOT_FOUND|KEY_NOT_FOUND|BAD_REQUEST|UNAUTHORIZED|500|502|503|504|403|404)\b/i;

const KV_NOT_FOUND_TOKEN_RE = /^(?:NOT_FOUND|KEY_NOT_FOUND|404)$/i;
const KV_NOT_FOUND_TEXT_RE = /\b(?:key\s+not\s+found|KEY_NOT_FOUND|NOT_FOUND)\b/i;
const KV_NOT_FOUND_CONFLICT_TEXT_RE =
  /\b(?:RATE_LIMITED|TOO_MANY_REQUESTS|INTERNAL_ERROR|FORBIDDEN|UNAVAILABLE|UNAUTHORIZED|BAD_REQUEST|TIMEOUT|TIMED_OUT|429|500|502|503|504|403|401)\b/i;

/**
 * Positively classifies ONLY explicit KV rate-limit errors (fail-closed on everything else).
 *
 * Accepted representations & precedence (own properties only; primitive types only):
 * 1. Structured fields (`type`, `code`, `status`, `statusCode`):
 *    - `type` / `code` must be own primitive strings matching `RATE_LIMITED`, `TOO_MANY_REQUESTS`, or `429`.
 *    - `status` / `statusCode` must be own finite integer `429` or numeric string `"429"`.
 *    - **Conflict policy:** When ANY structured field is present, EVERY present structured field MUST
 *      unanimously agree on rate-limiting (e.g. `{ type: 'RATE_LIMITED', status: 500 }` or
 *      `{ type: 'RATE_LIMITED', code: 'INTERNAL_ERROR' }` fails closed -> `false`).
 * 2. Conservative text fallback (ONLY when ZERO structured fields are present):
 *    - Inspects own primitive string `description` and own primitive string `message` (or raw string `err`).
 *    - Rejects immediately if any conflicting error/status indicator (`INTERNAL_ERROR`, `FORBIDDEN`,
 *      `UNAVAILABLE`, `NOT_FOUND`, `500`, `502`, `503`, `504`, `403`, `404`, etc.) appears.
 *    - Matches explicit `RATE_LIMITED`, `TOO_MANY_REQUESTS`, or explicit `HTTP/STATUS/ERROR 429`.
 * 3. Adversarial safety:
 *    - Rejects inherited prototype properties, arrays, objects, functions, symbols, and coercion values.
 *    - Safely handles `Object.create(null)`, null-prototype property values, throwing getters, and proxies
 *      without ever throwing an uncaught TypeError.
 */
export function isKvRateLimitedError(err) {
  const info = inspectOwnKvErrorFields(err);
  if (!info.valid) return false;

  if (info.hasStructured) {
    if (info.type !== null && !KV_RATE_LIMIT_TOKEN_RE.test(info.type)) return false;
    if (info.code !== null && !KV_RATE_LIMIT_TOKEN_RE.test(info.code)) return false;
    if (info.status !== null && info.status !== 429) return false;
    if (info.statusCode !== null && info.statusCode !== 429) return false;
    return true;
  }

  const desc = info.description;
  const msg = info.message;
  if (!desc && !msg) return false;
  if (
    (desc && KV_RATE_LIMIT_CONFLICT_TEXT_RE.test(desc)) ||
    (msg && KV_RATE_LIMIT_CONFLICT_TEXT_RE.test(msg))
  ) {
    return false;
  }
  return (desc && KV_RATE_LIMIT_TEXT_RE.test(desc)) || (msg && KV_RATE_LIMIT_TEXT_RE.test(msg));
}

/**
 * Positively classifies ONLY explicit KV missing-key errors (fail-closed on everything else).
 *
 * Accepted representations & precedence (own properties only; primitive types only):
 * 1. Structured fields (`type`, `code`, `status`, `statusCode`):
 *    - `type` / `code` must be own primitive strings matching `NOT_FOUND`, `KEY_NOT_FOUND`, or `404`.
 *    - `status` / `statusCode` must be own finite integer `404` or numeric string `"404"`.
 *    - **Conflict policy:** When ANY structured field is present, EVERY present structured field MUST
 *      unanimously agree on `NOT_FOUND` / `404` (e.g. `{ type: 'NOT_FOUND', code: 'INTERNAL_ERROR' }`,
 *      `{ type: 'NOT_FOUND', status: 500 }`, `{ code: 'NOT_FOUND', status: 503 }`,
 *      `{ status: 404, statusCode: 500 }`, or `{ type: 'NOT_FOUND', status: 429 }` ALL fail closed -> `false`).
 * 2. Conservative text fallback (ONLY when ZERO structured fields are present):
 *    - Inspects own primitive string `description`, and own primitive string `message` ONLY when
 *      `err instanceof Error` or `typeof err === 'string'`.
 *    - Rejects immediately if any conflicting error/status indicator (`RATE_LIMITED`, `INTERNAL_ERROR`,
 *      `FORBIDDEN`, `UNAVAILABLE`, `500`, `502`, `503`, `504`, `429`, `403`, `401`, etc.) appears.
 *    - Matches unambiguous missing-key wording (`"key not found"`, `"KEY_NOT_FOUND"`, or `"NOT_FOUND"`).
 * 3. Adversarial safety:
 *    - Rejects inherited prototype properties, arrays, objects, functions, symbols, and coercion values.
 *    - Safely handles `Object.create(null)`, null-prototype property values, throwing getters, and proxies
 *      without ever throwing an uncaught TypeError.
 *    - `kv.get()` returning `null` remains a normal absent-key result.
 */
export function isKvNotFoundError(err) {
  const info = inspectOwnKvErrorFields(err);
  if (!info.valid) return false;

  if (info.hasStructured) {
    if (info.type !== null && !KV_NOT_FOUND_TOKEN_RE.test(info.type)) return false;
    if (info.code !== null && !KV_NOT_FOUND_TOKEN_RE.test(info.code)) return false;
    if (info.status !== null && info.status !== 404) return false;
    if (info.statusCode !== null && info.statusCode !== 404) return false;
    return true;
  }

  const desc = info.description;
  const msg = info.isErrorInstance || info.isRawString ? info.message : '';
  if (!desc && !msg) return false;
  if (
    (desc && KV_NOT_FOUND_CONFLICT_TEXT_RE.test(desc)) ||
    (msg && KV_NOT_FOUND_CONFLICT_TEXT_RE.test(msg))
  ) {
    return false;
  }
  return (desc && KV_NOT_FOUND_TEXT_RE.test(desc)) || (msg && KV_NOT_FOUND_TEXT_RE.test(msg));
}

export function isSqliteBusyError(err) {
  if (!err) return false;
  const code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : '';
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /SQLITE_BUSY/i.test(code) ||
    /SQLITE_LOCKED/i.test(code) ||
    /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test(msg)
  );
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
  return msg.includes(expectedIdentifier);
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

/**
 * Strict half-open `[start, end)` sweep-line concurrency analyzer.
 *
 * Correctness guarantees:
 * 1. At equal timestamps, END (`-1`) is strictly processed BEFORE START (`+1`), so
 *    back-to-back serial intervals `[10, 15]` and `[15, 20]` yield `maxConcurrent = 1`.
 * 2. Zero-duration intervals (`end <= start`) are counted explicitly in
 *    `zeroDurationIntervalCount` and excluded from overlap stacking so N serial `< 1 ms`
 *    operations within the same `Date.now()` tick NEVER inflate `maxConcurrent >= 2`.
 * 3. `strictOverlapPairCount` counts pairs `(i, j)` where `start_i < end_j && start_j < end_i`
 *    and both intervals have positive duration (`end > start`).
 */
export function analyzeConcurrencyIntervals(intervals) {
  const positiveIntervals = [];
  let validIntervalCount = 0;
  let zeroDurationIntervalCount = 0;

  for (const item of intervals || []) {
    if (
      item &&
      typeof item.startedAtMs === 'number' &&
      typeof item.finishedAtMs === 'number' &&
      Number.isFinite(item.startedAtMs) &&
      Number.isFinite(item.finishedAtMs)
    ) {
      validIntervalCount += 1;
      if (item.finishedAtMs > item.startedAtMs) {
        positiveIntervals.push({ start: item.startedAtMs, end: item.finishedAtMs });
      } else {
        zeroDurationIntervalCount += 1;
      }
    }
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

  const events = [];
  for (const iv of positiveIntervals) {
    events.push({ ts: iv.start, delta: 1 });
    events.push({ ts: iv.end, delta: -1 });
  }
  // CRITICAL: Process END (-1) strictly BEFORE START (+1) at equal timestamps
  events.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.delta - b.delta));

  let current = 0;
  let maxConcurrent = 0;
  for (const ev of events) {
    current += ev.delta;
    if (current > maxConcurrent) {
      maxConcurrent = current;
    }
  }

  // If valid calls ran but all had 0ms wall-clock duration, baseline is 1 (never >= 2)
  if (maxConcurrent === 0 && validIntervalCount > 0) {
    maxConcurrent = 1;
  }

  return {
    validIntervalCount,
    positiveDurationIntervalCount: positiveIntervals.length,
    zeroDurationIntervalCount,
    strictOverlapPairCount,
    maxConcurrentInFlight: maxConcurrent,
    provenConcurrent: maxConcurrent >= 2 && strictOverlapPairCount > 0,
    clockDomainsSeparated: true,
  };
}

export function computeMaxConcurrentInFlight(intervals) {
  return analyzeConcurrencyIntervals(intervals).maxConcurrentInFlight;
}
