/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Strict Polygon PoS JSON-RPC Adapter (`tgcloud/lib/polygonRpcAdapter.js`)
 * Phase 57.2.5 — Scope B (MOCK-ONLY / ZERO LIVE RPC / FAIL-CLOSED)
 *
 * Security & Reliability Guarantees:
 * - Zero hardcoded real RPC URLs or API keys.
 * - Zero implicit outbound network calls (`fetchImpl` MUST be explicitly injected).
 * - Strictly enforces HTTPS + explicit server-side host allowlist; never accepts per-call URLs.
 * - Blocks loopback, private, link-local, multicast, reserved, trailing-dot hosts,
 *   non-443 HTTPS ports, and canonicalized IPv6 / IPv4-mapped IPv6 forms (e.g. `::ffff:7f00:1`).
 * - Redirect protection (adapter-level, fail-closed): sets `redirect: 'manual'`, rejects
 *   3xx statuses, rejects `res.redirected === true`, rejects missing/empty `res.url`, and
 *   validates final `res.url` scheme, port, host, origin, and path against the allowlist.
 *   NOTE: Runtime-level prevention of following a redirect BEFORE the second request is
 *   sent remains `UNVERIFIED_CLOUD` until verified in `tgcloud` Cloud Runtime.
 * - Strict 1 MiB response size cap enforced BEFORE full buffering: pre-checks `Content-Length`
 *   and reads `res.body` incrementally via streaming (`getReader()` or async iterator).
 *   Zero calls to `res.text()` or `res.json()` and zero full-buffer fallback.
 * - Strict JSON-RPC 2.0 validation: `jsonrpc === '2.0'`, exact `id` match, absence of `error`,
 *   presence of `result`, and strict structural validation on Transaction, Receipt, and Block.
 * - Rejects receipts containing `log.removed === true` (or invalid non-boolean `removed`).
 * - Detects HTTP 429 and marks it `retryable: true` ONLY when a valid `Retry-After` is present.
 * - Cross-checks consistency across `tx`, `receipt`, and `block` headers (`hash`, `blockNumber`, `blockHash`).
 * - Honest Cloud Runtime capability reporting: NO mandatory dependency on `setTimeout`,
 *   `setInterval`, or `AbortController`. Explicitly reports `timeoutGuaranteed: false`
 *   when timers/abort cannot be guaranteed in the target runtime (e.g., tgcloud Cloud Runtime).
 */

const TX_HASH_REGEX = /^0x[0-9a-f]{64}$/;
const BLOCK_HASH_REGEX = /^0x[0-9a-f]{64}$/;
const HEX_QUANTITY_REGEX = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const HEX_QUANTITY_LENIENT_REGEX = /^0x[0-9a-f]+$/;
const EVM_ADDRESS_REGEX = /^0x[0-9a-f]{40}$/;

export const DEFAULT_RPC_TIMEOUT_MS = 5_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576; // 1 MiB
export const MAX_RETRY_AFTER_SECONDS = 86_400; // 24h cap for safe clamping

export const RPC_ADAPTER_ERROR_CODES = Object.freeze({
  RPC_FETCH_NOT_INJECTED: 'RPC_FETCH_NOT_INJECTED',
  RPC_ALLOWLIST_EMPTY: 'RPC_ALLOWLIST_EMPTY',
  RPC_ALLOWLIST_INVALID: 'RPC_ALLOWLIST_INVALID',
  RPC_INVALID_ARGUMENT: 'RPC_INVALID_ARGUMENT',
  RPC_NETWORK_ERROR: 'RPC_NETWORK_ERROR',
  RPC_TIMEOUT: 'RPC_TIMEOUT',
  RPC_REDIRECT_BLOCKED: 'RPC_REDIRECT_BLOCKED',
  RPC_RATE_LIMITED: 'RPC_RATE_LIMITED',
  RPC_HTTP_ERROR: 'RPC_HTTP_ERROR',
  RPC_RESPONSE_TOO_LARGE: 'RPC_RESPONSE_TOO_LARGE',
  RPC_INVALID_JSON: 'RPC_INVALID_JSON',
  RPC_INVALID_ENVELOPE: 'RPC_INVALID_ENVELOPE',
  RPC_INVALID_ID: 'RPC_INVALID_ID',
  RPC_JSONRPC_ERROR: 'RPC_JSONRPC_ERROR',
  RPC_INCOMPLETE_RESPONSE: 'RPC_INCOMPLETE_RESPONSE',
  RPC_INCONSISTENT_RESPONSE: 'RPC_INCONSISTENT_RESPONSE',
  BLOCK_HASH_MISMATCH: 'BLOCK_HASH_MISMATCH',
  BLOCK_NUMBER_MISMATCH: 'BLOCK_NUMBER_MISMATCH',
  REMOVED_LOG_DETECTED: 'REMOVED_LOG_DETECTED',
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeHex32(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const clean = raw.trim().toLowerCase();
  return TX_HASH_REGEX.test(clean) ? clean : null;
}

function normalizeAddress(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const clean = raw.trim().toLowerCase();
  return EVM_ADDRESS_REGEX.test(clean) ? clean : null;
}

function parseHexQuantity(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const clean = raw.trim().toLowerCase();
  if (!HEX_QUANTITY_LENIENT_REGEX.test(clean)) {
    return null;
  }
  try {
    const big = BigInt(clean);
    if (big < 0n || big > BigInt(Number.MAX_SAFE_INTEGER)) {
      return null;
    }
    return Number(big);
  } catch {
    return null;
  }
}

function parseIpv4Octets(raw) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (!match) {
    return null;
  }
  const octets = match.slice(1).map((n) => Number(n));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return octets;
}

function isDisallowedIpv4Octets(octets) {
  if (!octets || octets.length !== 4) {
    return true;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true; // CGNAT 100.64.0.0/10
  }
  if (a === 169 && b === 254) {
    return true; // Link-local / metadata 169.254.0.0/16
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true; // RFC1918 172.16.0.0/12
  }
  if (a === 192 && b === 168) {
    return true; // RFC1918 192.168.0.0/16
  }
  if (a >= 224) {
    return true; // Multicast (224.0.0.0/4) & reserved/broadcast (240.0.0.0/4)
  }
  return false;
}

/**
 * Expands any valid IPv6 literal (including compressed `::` and embedded IPv4 tail)
 * into exactly 8 canonical 16-bit integer hextets. Returns `null` on malformed syntax.
 */
export function expandIpv6ToHextets(rawIpv6) {
  const input = String(rawIpv6 ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!input || input.includes('%')) {
    return null;
  }

  let working = input;
  const lastColon = working.lastIndexOf(':');
  if (lastColon === -1) {
    return null;
  }

  let tailHextets = [];
  const possibleIpv4 = working.slice(lastColon + 1);
  if (possibleIpv4.includes('.')) {
    const octets = parseIpv4Octets(possibleIpv4);
    if (!octets) {
      return null;
    }
    tailHextets = [
      (octets[0] << 8) | octets[1],
      (octets[2] << 8) | octets[3],
    ];
    working = `${working.slice(0, lastColon + 1)}0:0`;
  }

  const doubleColonParts = working.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseGroups = (segment) => {
    if (segment === '') {
      return [];
    }
    const parts = segment.split(':');
    const out = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) {
        return null;
      }
      out.push(Number.parseInt(part, 16));
    }
    return out;
  };

  let hextets;
  if (doubleColonParts.length === 2) {
    const left = parseGroups(doubleColonParts[0]);
    const right = parseGroups(doubleColonParts[1]);
    if (!left || !right) {
      return null;
    }
    const missing = 8 - (left.length + right.length);
    if (missing < 1) {
      return null;
    }
    hextets = [...left, ...new Array(missing).fill(0), ...right];
  } else {
    hextets = parseGroups(working);
    if (!hextets || hextets.length !== 8) {
      return null;
    }
  }

  if (tailHextets.length === 2) {
    hextets[6] = tailHextets[0];
    hextets[7] = tailHextets[1];
  }

  return hextets;
}

function isDisallowedIpv6Hextets(h) {
  if (!h || h.length !== 8) {
    return true;
  }

  const isZeroPrefix = (count) => {
    for (let i = 0; i < count; i += 1) {
      if (h[i] !== 0) {
        return false;
      }
    }
    return true;
  };

  // Unspecified `::`
  if (isZeroPrefix(8)) {
    return true;
  }

  // Loopback `::1`
  if (isZeroPrefix(7) && h[7] === 1) {
    return true;
  }

  // IPv4-mapped IPv6 `::ffff:0:0/96` (covers BOTH dotted and hex forms like `::ffff:7f00:1`)
  if (isZeroPrefix(5) && h[5] === 0xffff) {
    const mappedIpv4 = [
      (h[6] >> 8) & 0xff,
      h[6] & 0xff,
      (h[7] >> 8) & 0xff,
      h[7] & 0xff,
    ];
    return isDisallowedIpv4Octets(mappedIpv4);
  }

  // Deprecated IPv4-compatible `::/96`
  if (isZeroPrefix(6)) {
    return true;
  }

  // IPv4-translated `::ffff:0:0:0/96`
  if (isZeroPrefix(4) && h[4] === 0xffff && h[5] === 0) {
    return true;
  }

  // NAT64 prefixes `64:ff9b::/96` and `64:ff9b:1::/48`
  if (h[0] === 0x0064 && h[1] === 0xff9b && (h[2] === 1 || (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0))) {
    return true;
  }

  // Unique Local Address (ULA) `fc00::/7`
  if ((h[0] & 0xfe00) === 0xfc00) {
    return true;
  }

  // Link-local `fe80::/10`
  if ((h[0] & 0xffc0) === 0xfe80) {
    return true;
  }

  // Deprecated site-local `fec0::/10`
  if ((h[0] & 0xffc0) === 0xfec0) {
    return true;
  }

  // Multicast `ff00::/8`
  if ((h[0] & 0xff00) === 0xff00) {
    return true;
  }

  // Documentation `2001:db8::/32`
  if (h[0] === 0x2001 && h[1] === 0x0db8) {
    return true;
  }

  // Teredo tunneling `2001:0000::/32`
  if (h[0] === 0x2001 && h[1] === 0x0000) {
    return true;
  }

  // 6to4 transition prefix `2002::/16`
  if (h[0] === 0x2002) {
    return true;
  }

  return false;
}

export function isDisallowedHost(hostname) {
  const host = String(hostname ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    return true;
  }

  // Reject trailing dots (e.g. `localhost.`), leading dots, double dots, zone IDs, or control/whitespace chars.
  if (
    host.endsWith('.') ||
    host.startsWith('.') ||
    host.includes('..') ||
    host.includes('%') ||
    /[\s\\/@]/.test(host)
  ) {
    return true;
  }

  const trimmedDot = host.replace(/\.+$/, '');
  if (
    trimmedDot === 'localhost' ||
    trimmedDot.endsWith('.localhost') ||
    trimmedDot.endsWith('.local') ||
    trimmedDot === '0.0.0.0' ||
    trimmedDot === '::' ||
    trimmedDot === '::1'
  ) {
    return true;
  }

  // IPv4 literal check (including all RFC1918, CGNAT, loopback, link-local/metadata, multicast, reserved).
  const ipv4Octets = parseIpv4Octets(host);
  if (ipv4Octets) {
    return isDisallowedIpv4Octets(ipv4Octets);
  }

  // Canonical IPv6 check (handles compressed `::`, hex IPv4-mapped `::ffff:7f00:1`, etc.).
  if (host.includes(':')) {
    const hextets = expandIpv6ToHextets(host);
    if (!hextets) {
      return true;
    }
    return isDisallowedIpv6Hextets(hextets);
  }

  return false;
}

function isAllowedHttpsPort(parsedUrl) {
  // WHATWG URL parser normalizes explicit `:443` for https: to `''`.
  // Reject any explicit non-443 port.
  return parsedUrl.port === '' || parsedUrl.port === '443';
}

/**
 * Validates and normalizes a strict server-side allowlist of HTTPS JSON-RPC URLs.
 * Rejects empty lists, non-HTTPS schemes, embedded credentials, non-443 ports,
 * trailing-dot/ambiguous hostnames, and private/loopback/link-local/mapped-IPv6 hosts.
 */
export function validateAllowlistedRpcUrls(allowlistedUrls) {
  if (!Array.isArray(allowlistedUrls) || allowlistedUrls.length === 0) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_ALLOWLIST_EMPTY,
      reason: 'ALLOWLISTED_RPC_URLS_REQUIRED',
    };
  }

  const entries = [];
  const seenOrigins = new Set();

  for (const rawUrl of allowlistedUrls) {
    if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_ALLOWLIST_INVALID,
        reason: 'ALLOWLIST_ENTRY_MUST_BE_NON_EMPTY_STRING',
      };
    }

    let parsed;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_ALLOWLIST_INVALID,
        reason: 'ALLOWLIST_URL_UNPARSEABLE',
      };
    }

    if (parsed.protocol !== 'https:') {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_ALLOWLIST_INVALID,
        reason: 'ONLY_HTTPS_RPC_URLS_ALLOWED',
      };
    }

    if (parsed.username || parsed.password) {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_ALLOWLIST_INVALID,
        reason: 'EMBEDDED_URL_CREDENTIALS_FORBIDDEN',
      };
    }

    if (!isAllowedHttpsPort(parsed)) {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_ALLOWLIST_INVALID,
        reason: 'NON_STANDARD_HTTPS_PORT_FORBIDDEN',
      };
    }

    if (isDisallowedHost(parsed.hostname)) {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_ALLOWLIST_INVALID,
        reason: 'DISALLOWED_PRIVATE_OR_LOOPBACK_HOST',
      };
    }

    entries.push(
      Object.freeze({
        href: parsed.href,
        origin: parsed.origin,
        hostname: parsed.hostname.toLowerCase(),
        pathname: parsed.pathname,
      })
    );
    seenOrigins.add(parsed.origin);
  }

  return {
    ok: true,
    entries: Object.freeze(entries),
    allowedOrigins: Object.freeze(Array.from(seenOrigins)),
  };
}

const DELTA_SECONDS_REGEX = /^\d+$/;
const IMF_FIXDATE_REGEX =
  /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const RFC850_DATE_REGEX =
  /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const ASCTIME_DATE_REGEX =
  /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( \d|\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/;

const HTTP_MONTH_MAP = Object.freeze({
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
});

const HTTP_DAY_SHORT_MAP = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
});

const HTTP_DAY_LONG_MAP = Object.freeze({
  Sunday: 0,
  Monday: 1,
  Tuesday: 2,
  Wednesday: 3,
  Thursday: 4,
  Friday: 5,
  Saturday: 6,
});

const MIN_HTTP_DATE_YEAR = 1970;
const MAX_HTTP_DATE_YEAR = 9999;

function parseStrictHttpDateMs(clean, nowMs) {
  let expectedDay;
  let day;
  let month;
  let year;
  let hour;
  let minute;
  let second;

  const imfMatch = IMF_FIXDATE_REGEX.exec(clean);
  if (imfMatch) {
    expectedDay = HTTP_DAY_SHORT_MAP[imfMatch[1]];
    day = Number.parseInt(imfMatch[2], 10);
    month = HTTP_MONTH_MAP[imfMatch[3]];
    year = Number.parseInt(imfMatch[4], 10);
    hour = Number.parseInt(imfMatch[5], 10);
    minute = Number.parseInt(imfMatch[6], 10);
    second = Number.parseInt(imfMatch[7], 10);
  } else {
    const rfc850Match = RFC850_DATE_REGEX.exec(clean);
    if (rfc850Match) {
      expectedDay = HTTP_DAY_LONG_MAP[rfc850Match[1]];
      day = Number.parseInt(rfc850Match[2], 10);
      month = HTTP_MONTH_MAP[rfc850Match[3]];
      const twoDigitYear = Number.parseInt(rfc850Match[4], 10);
      const currentYear = new Date(nowMs).getUTCFullYear();
      let resolvedYear = Math.floor(currentYear / 100) * 100 + twoDigitYear;
      // RFC 9110 §5.6.7 two-digit year sliding window (+/- 50 years)
      if (resolvedYear - currentYear > 50) {
        resolvedYear -= 100;
      } else if (currentYear - resolvedYear > 50) {
        resolvedYear += 100;
      }
      year = resolvedYear;
      hour = Number.parseInt(rfc850Match[5], 10);
      minute = Number.parseInt(rfc850Match[6], 10);
      second = Number.parseInt(rfc850Match[7], 10);
    } else {
      const asctimeMatch = ASCTIME_DATE_REGEX.exec(clean);
      if (!asctimeMatch) {
        return null;
      }
      expectedDay = HTTP_DAY_SHORT_MAP[asctimeMatch[1]];
      month = HTTP_MONTH_MAP[asctimeMatch[2]];
      day = Number.parseInt(asctimeMatch[3].trim(), 10);
      hour = Number.parseInt(asctimeMatch[4], 10);
      minute = Number.parseInt(asctimeMatch[5], 10);
      second = Number.parseInt(asctimeMatch[6], 10);
      year = Number.parseInt(asctimeMatch[7], 10);
    }
  }

  if (
    expectedDay === undefined ||
    month === undefined ||
    !Number.isInteger(year) ||
    year < MIN_HTTP_DATE_YEAR ||
    year > MAX_HTTP_DATE_YEAR ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }

  const targetMs = Date.UTC(year, month, day, hour, minute, second);
  if (!Number.isFinite(targetMs)) {
    return null;
  }

  const verified = new Date(targetMs);
  if (
    verified.getUTCFullYear() !== year ||
    verified.getUTCMonth() !== month ||
    verified.getUTCDate() !== day ||
    verified.getUTCHours() !== hour ||
    verified.getUTCMinutes() !== minute ||
    verified.getUTCSeconds() !== second ||
    verified.getUTCDay() !== expectedDay
  ) {
    return null;
  }

  return targetMs;
}

/**
 * Strictly parses HTTP `Retry-After` (RFC 9110 §10.2.3 & §5.6.7) into non-negative seconds
 * clamped to `[0, MAX_RETRY_AFTER_SECONDS]`. NEVER delegates arbitrary strings to `Date.parse()`.
 *
 * Accepted formats ONLY:
 * 1. Non-negative integer `delta-seconds` (`1*DIGIT`, ASCII `0-9` only; rejects `-5`, `-0`, `+5`, decimals).
 * 2. Valid RFC 9110 `HTTP-date`: IMF-fixdate, RFC 850 obs-date, or ANSI C asctime() date,
 *    with exact calendar/leap-year/weekday/year-range (`1970..9999`) verification.
 *
 * Returns `null` on any invalid, negative, signed, malformed, extra-character, or out-of-range value
 * so HTTP 429 fails closed as non-retryable (`retryable: false`).
 *
 * Retry Policy Contract:
 * - This adapter ONLY parses `Retry-After`; it performs NO retry loop or scheduling.
 * - Any future caller retrying HTTP 429 MUST enforce a minimum backoff delay with jitter.
 * - Any future caller MUST enforce an independent maximum retry-attempt budget.
 * - `retryAfterSec === 0` (from `Retry-After: 0` or a valid past HTTP-date) is NOT permission
 *   for immediate or unbounded retries.
 */
export function parseRetryAfterHeader(headerValue, nowMs = Date.now()) {
  if (typeof headerValue !== 'string' || !Number.isFinite(nowMs)) {
    return null;
  }
  // Strip RFC 9110 optional whitespace (SP / HTAB) only; reject CR/LF and other control chars.
  const clean = headerValue.replace(/^[ \t]+|[ \t]+$/g, '');
  if (!clean) {
    return null;
  }

  if (DELTA_SECONDS_REGEX.test(clean)) {
    const seconds = Number.parseInt(clean, 10);
    if (!Number.isSafeInteger(seconds) || seconds < 0) {
      return null;
    }
    return Math.min(seconds, MAX_RETRY_AFTER_SECONDS);
  }

  const targetMs = parseStrictHttpDateMs(clean, nowMs);
  if (targetMs === null) {
    return null;
  }

  const deltaSec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  return Math.min(deltaSec, MAX_RETRY_AFTER_SECONDS);
}

function getResponseHeader(headers, name) {
  if (!headers) {
    return null;
  }
  if (typeof headers.get === 'function') {
    const val = headers.get(name) ?? headers.get(name.toLowerCase()) ?? headers.get(name.toUpperCase());
    return typeof val === 'string' ? val : null;
  }
  if (typeof headers === 'object') {
    const target = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === target && typeof v === 'string') {
        return v;
      }
    }
  }
  return null;
}

/**
 * Reports runtime timeout/abort/redirect capabilities honestly without false guarantees.
 * In tgcloud Cloud Runtime, `setTimeout`/`setInterval` are unsupported and
 * `AbortController`/`redirect: 'manual'` are unverified, so `timeoutGuaranteed` is strictly `false`
 * unless explicitly verified for the runtime environment.
 */
export function detectRuntimeCapabilities(options = {}) {
  const timerAvailable =
    options.forceNoTimers === true
      ? false
      : typeof globalThis.setTimeout === 'function';
  const clearTimerAvailable =
    options.forceNoTimers === true
      ? false
      : typeof globalThis.clearTimeout === 'function';
  const abortControllerAvailable =
    options.forceNoAbortController === true
      ? false
      : typeof globalThis.AbortController === 'function';

  // Never claim guaranteed platform timeout in unverified runtimes (e.g. tgcloud Cloud Runtime).
  const timeoutGuaranteed =
    options.platformTimeoutVerified === true &&
    timerAvailable &&
    clearTimerAvailable &&
    abortControllerAvailable;

  return Object.freeze({
    timerAvailable,
    clearTimerAvailable,
    abortControllerAvailable,
    timeoutGuaranteed,
    redirectManualGuaranteed: false,
    limitationNote: timeoutGuaranteed
      ? null
      : 'PLATFORM_TIMEOUT_AND_MANUAL_REDIRECT_NOT_GUARANTEED_IN_TGCLOUD_RUNTIME',
  });
}

function validateTransactionShape(tx) {
  if (tx === null) {
    return { ok: true, value: null };
  }
  if (!isPlainObject(tx)) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'TRANSACTION_NOT_OBJECT',
    };
  }

  const hash = normalizeHex32(tx.hash);
  const blockHash = tx.blockHash === null ? null : normalizeHex32(tx.blockHash);
  const blockNumber = tx.blockNumber === null ? null : parseHexQuantity(tx.blockNumber);
  const from = normalizeAddress(tx.from);
  const to = tx.to === null ? null : normalizeAddress(tx.to);

  if (!hash || !from) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'TRANSACTION_MISSING_REQUIRED_HASH_OR_FROM',
    };
  }
  if (tx.blockHash !== null && tx.blockHash !== undefined && !blockHash) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'TRANSACTION_BLOCK_HASH_INVALID',
    };
  }
  if (tx.blockNumber !== null && tx.blockNumber !== undefined && blockNumber === null) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'TRANSACTION_BLOCK_NUMBER_INVALID',
    };
  }
  if (tx.to !== null && tx.to !== undefined && !to) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'TRANSACTION_TO_ADDRESS_INVALID',
    };
  }

  return {
    ok: true,
    value: Object.freeze({
      ...tx,
      hash,
      blockHash: tx.blockHash === undefined ? null : blockHash,
      blockNumber: tx.blockNumber === undefined ? null : tx.blockNumber,
      from,
      to: tx.to === undefined ? null : to,
    }),
  };
}

function validateReceiptShape(receipt) {
  if (receipt === null) {
    return { ok: true, value: null };
  }
  if (!isPlainObject(receipt)) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'RECEIPT_NOT_OBJECT',
    };
  }

  const transactionHash = normalizeHex32(receipt.transactionHash);
  const blockHash = normalizeHex32(receipt.blockHash);
  const blockNumber = parseHexQuantity(receipt.blockNumber);
  const status = typeof receipt.status === 'string' ? receipt.status.trim().toLowerCase() : '';

  if (
    !transactionHash ||
    !blockHash ||
    blockNumber === null ||
    (status !== '0x0' && status !== '0x1') ||
    !Array.isArray(receipt.logs)
  ) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'RECEIPT_MISSING_REQUIRED_FIELDS',
    };
  }

  for (let i = 0; i < receipt.logs.length; i += 1) {
    const log = receipt.logs[i];
    if (!isPlainObject(log)) {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
        reason: `RECEIPT_LOG_${i}_NOT_OBJECT`,
      };
    }
    if (log.removed === true) {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.REMOVED_LOG_DETECTED,
        reason: `RECEIPT_CONTAINS_REMOVED_LOG_AT_${i}`,
      };
    }
    if (log.removed !== undefined && log.removed !== false) {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.REMOVED_LOG_DETECTED,
        reason: `RECEIPT_LOG_${i}_REMOVED_FLAG_INVALID`,
      };
    }
  }

  return {
    ok: true,
    value: Object.freeze({
      ...receipt,
      transactionHash,
      blockHash,
      blockNumber: receipt.blockNumber,
      status,
    }),
  };
}

function validateBlockShape(block) {
  if (block === null) {
    return { ok: true, value: null };
  }
  if (!isPlainObject(block)) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'BLOCK_NOT_OBJECT',
    };
  }

  const hash = normalizeHex32(block.hash);
  const number = parseHexQuantity(block.number);
  const timestamp = parseHexQuantity(block.timestamp);

  if (!hash || number === null || timestamp === null || timestamp <= 0) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'BLOCK_MISSING_REQUIRED_FIELDS',
    };
  }

  return {
    ok: true,
    value: Object.freeze({
      ...block,
      hash,
      number: block.number,
      timestamp: block.timestamp,
    }),
  };
}

/**
 * Cross-checks consistency across Transaction, Receipt, and Block header responses.
 * Fails closed on missing fields, removed logs, or mismatched `hash`/`blockNumber`/`blockHash`.
 */
export function verifyTxReceiptBlockConsistency({ tx, receipt, block, expectedTxHash }) {
  const txVal = validateTransactionShape(tx);
  if (!txVal.ok || !txVal.value) {
    return {
      ok: false,
      code: txVal.ok ? RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE : txVal.code,
      reason: txVal.ok ? 'TRANSACTION_NULL_OR_MISSING' : txVal.reason,
      retryable: true,
    };
  }

  const receiptVal = validateReceiptShape(receipt);
  if (!receiptVal.ok || !receiptVal.value) {
    return {
      ok: false,
      code: receiptVal.ok ? RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE : receiptVal.code,
      reason: receiptVal.ok ? 'RECEIPT_NULL_OR_MISSING' : receiptVal.reason,
      retryable: true,
    };
  }

  const blockVal = validateBlockShape(block);
  if (!blockVal.ok || !blockVal.value) {
    return {
      ok: false,
      code: blockVal.ok ? RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE : blockVal.code,
      reason: blockVal.ok ? 'BLOCK_NULL_OR_MISSING' : blockVal.reason,
      retryable: true,
    };
  }

  if (expectedTxHash !== undefined) {
    const normalizedExpected = normalizeHex32(expectedTxHash);
    if (!normalizedExpected) {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_INVALID_ARGUMENT,
        reason: 'EXPECTED_TX_HASH_INVALID',
        retryable: false,
      };
    }
    if (txVal.value.hash !== normalizedExpected || receiptVal.value.transactionHash !== normalizedExpected) {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_INCONSISTENT_RESPONSE,
        reason: 'TX_HASH_DOES_NOT_MATCH_EXPECTED_HASH',
        retryable: true,
      };
    }
  }

  if (txVal.value.hash !== receiptVal.value.transactionHash) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCONSISTENT_RESPONSE,
      reason: 'TX_HASH_DOES_NOT_MATCH_RECEIPT',
      retryable: true,
    };
  }

  const txBlockNumber = parseHexQuantity(txVal.value.blockNumber);
  const receiptBlockNumber = parseHexQuantity(receiptVal.value.blockNumber);
  const blockNumber = parseHexQuantity(blockVal.value.number);

  if (txBlockNumber === null || receiptBlockNumber === null || blockNumber === null) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'BLOCK_NUMBER_MISSING_FOR_CONSISTENCY_CHECK',
      retryable: true,
    };
  }

  if (txBlockNumber !== receiptBlockNumber || receiptBlockNumber !== blockNumber) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.BLOCK_NUMBER_MISMATCH,
      reason: 'BLOCK_NUMBER_MISMATCH_ACROSS_TX_RECEIPT_BLOCK',
      retryable: true,
    };
  }

  if (
    !txVal.value.blockHash ||
    txVal.value.blockHash !== receiptVal.value.blockHash ||
    receiptVal.value.blockHash !== blockVal.value.hash
  ) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.BLOCK_HASH_MISMATCH,
      reason: 'BLOCK_HASH_MISMATCH_ACROSS_TX_RECEIPT_BLOCK',
      retryable: true,
    };
  }

  return {
    ok: true,
    normalized: Object.freeze({
      txHash: txVal.value.hash,
      blockNumber,
      blockHash: blockVal.value.hash,
      blockTimestamp: parseHexQuantity(blockVal.value.timestamp),
    }),
  };
}

async function cancelStreamQuietly(stream, reader) {
  try {
    if (reader && typeof reader.cancel === 'function') {
      await reader.cancel();
      return;
    }
    if (stream && typeof stream.cancel === 'function') {
      await stream.cancel();
    }
  } catch {
    // Non-fatal cleanup error; never mask the original security or stream error.
  }
}

async function cancelResponseBodyQuietly(res) {
  try {
    await cancelStreamQuietly(res?.body, null);
  } catch {
    // Non-fatal cleanup error (including throwing `.body` getters); never mask the original error.
  }
}

async function closeAsyncIteratorQuietly(iterator) {
  if (!iterator || typeof iterator.return !== 'function') {
    return;
  }
  try {
    await iterator.return();
  } catch {
    // Non-fatal cleanup error; never mask the original stream error or change retryability.
  }
}

/**
 * Checks in zero-allocation linear time (O(1) fast paths for oversized/small ASCII strings)
 * whether the UTF-8 encoded byte length of `str` strictly exceeds `limit`.
 */
function exceedsUtf8ByteLimit(str, limit) {
  if (limit < 0 || str.length > limit) {
    return true;
  }
  if (str.length * 3 <= limit) {
    return false;
  }
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i += 1;
        } else {
          bytes += 3; // lone high surrogate encodes as U+FFFD (3 bytes)
        }
      } else {
        bytes += 3; // trailing lone high surrogate encodes as U+FFFD (3 bytes)
      }
    } else {
      bytes += 3; // BMP >= 0x800 or lone low surrogate encodes as U+FFFD (3 bytes)
    }
    if (bytes > limit) {
      return true;
    }
  }
  return false;
}

function parseContentLengthHeader(headers) {
  const raw = getResponseHeader(headers, 'content-length');
  if (raw === null) {
    return { present: false, ok: true, value: null };
  }
  const clean = raw.trim();
  if (!clean) {
    return { present: false, ok: true, value: null };
  }
  if (!/^\d+$/.test(clean)) {
    return { present: true, ok: false, value: null };
  }
  const parsed = Number.parseInt(clean, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return { present: true, ok: false, value: null };
  }
  return { present: true, ok: true, value: parsed };
}

/**
 * Strictly reads an HTTP response body via incremental streaming with a hard byte cap
 * enforced BEFORE buffering the full payload. NEVER calls `res.text()` or `res.json()`.
 */
async function readResponseBodyWithLimit(res, maxResponseBytes) {
  const cl = parseContentLengthHeader(res.headers);
  if (cl.present && !cl.ok) {
    await cancelStreamQuietly(res.body, null);
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'CONTENT_LENGTH_HEADER_INVALID',
      retryable: false,
    };
  }
  if (cl.present && cl.value > maxResponseBytes) {
    await cancelStreamQuietly(res.body, null);
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_RESPONSE_TOO_LARGE,
      reason: 'CONTENT_LENGTH_EXCEEDS_MAX_BYTES',
      retryable: false,
    };
  }

  if (res.bodyUsed === true) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'RESPONSE_BODY_ALREADY_USED',
      retryable: false,
    };
  }

  const body = res.body;
  const hasReader = !!body && typeof body.getReader === 'function';
  const hasAsyncIter =
    !!body &&
    typeof Symbol === 'function' &&
    typeof body[Symbol.asyncIterator] === 'function';

  // Fail closed when no reliable streaming interface is exposed (NO res.text()/res.json() fallback!).
  if (!hasReader && !hasAsyncIter) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
      reason: 'STREAM_READER_UNAVAILABLE',
      retryable: false,
    };
  }

  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  const normalizeChunkWithLimit = (chunk, remainingBytes) => {
    if (chunk instanceof Uint8Array) {
      if (chunk.byteLength > remainingBytes) {
        return { tooLarge: true, bytes: null };
      }
      return { tooLarge: false, bytes: chunk };
    }
    if (ArrayBuffer.isView(chunk)) {
      if (chunk.byteLength > remainingBytes) {
        return { tooLarge: true, bytes: null };
      }
      return { tooLarge: false, bytes: new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength) };
    }
    if (chunk instanceof ArrayBuffer) {
      if (chunk.byteLength > remainingBytes) {
        return { tooLarge: true, bytes: null };
      }
      return { tooLarge: false, bytes: new Uint8Array(chunk) };
    }
    if (typeof chunk === 'string') {
      if (encoder) {
        // Check UTF-8 byte cap BEFORE allocating via TextEncoder.encode().
        if (exceedsUtf8ByteLimit(chunk, remainingBytes)) {
          return { tooLarge: true, bytes: null };
        }
        const encoded = encoder.encode(chunk);
        if (encoded.byteLength > remainingBytes) {
          return { tooLarge: true, bytes: null };
        }
        return { tooLarge: false, bytes: encoded };
      }
      if (chunk.length > remainingBytes) {
        return { tooLarge: true, bytes: null };
      }
      return { tooLarge: false, bytes: Uint8Array.from(chunk, (c) => c.charCodeAt(0) & 0xff) };
    }
    return { tooLarge: false, bytes: null };
  };

  const chunks = [];
  let totalBytes = 0;

  if (hasReader) {
    let reader;
    try {
      reader = body.getReader();
    } catch {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
        reason: 'STREAM_READER_INIT_FAILED',
        retryable: false,
      };
    }

    try {
      while (true) {
        const step = await reader.read();
        if (!step || typeof step !== 'object') {
          await cancelStreamQuietly(body, reader);
          return {
            ok: false,
            code: RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON,
            reason: 'STREAM_READ_RESULT_INVALID',
            retryable: true,
          };
        }
        if (step.done === true) {
          break;
        }
        if (step.value === undefined || step.value === null) {
          continue;
        }
        const normalized = normalizeChunkWithLimit(step.value, maxResponseBytes - totalBytes);
        if (normalized.tooLarge) {
          await cancelStreamQuietly(body, reader);
          return {
            ok: false,
            code: RPC_ADAPTER_ERROR_CODES.RPC_RESPONSE_TOO_LARGE,
            reason: 'STREAM_EXCEEDS_MAX_BYTES',
            retryable: false,
          };
        }
        if (!normalized.bytes) {
          await cancelStreamQuietly(body, reader);
          return {
            ok: false,
            code: RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON,
            reason: 'STREAM_CHUNK_TYPE_INVALID',
            retryable: true,
          };
        }
        totalBytes += normalized.bytes.byteLength;
        chunks.push(normalized.bytes);
      }
    } catch {
      await cancelStreamQuietly(body, reader);
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON,
        reason: 'STREAM_READ_ERROR',
        retryable: true,
      };
    } finally {
      if (reader && typeof reader.releaseLock === 'function') {
        try {
          reader.releaseLock();
        } catch {
          // Non-fatal
        }
      }
    }
  } else {
    let iterator;
    try {
      iterator = body[Symbol.asyncIterator]();
      while (true) {
        const step = await iterator.next();
        if (!step || typeof step !== 'object') {
          await closeAsyncIteratorQuietly(iterator);
          return {
            ok: false,
            code: RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON,
            reason: 'STREAM_READ_RESULT_INVALID',
            retryable: true,
          };
        }
        if (step.done === true) {
          break;
        }
        if (step.value === undefined || step.value === null) {
          continue;
        }
        const normalized = normalizeChunkWithLimit(step.value, maxResponseBytes - totalBytes);
        if (normalized.tooLarge) {
          await closeAsyncIteratorQuietly(iterator);
          await cancelStreamQuietly(body, null);
          return {
            ok: false,
            code: RPC_ADAPTER_ERROR_CODES.RPC_RESPONSE_TOO_LARGE,
            reason: 'STREAM_EXCEEDS_MAX_BYTES',
            retryable: false,
          };
        }
        if (!normalized.bytes) {
          await closeAsyncIteratorQuietly(iterator);
          return {
            ok: false,
            code: RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON,
            reason: 'STREAM_CHUNK_TYPE_INVALID',
            retryable: true,
          };
        }
        totalBytes += normalized.bytes.byteLength;
        chunks.push(normalized.bytes);
      }
    } catch {
      await closeAsyncIteratorQuietly(iterator);
      await cancelStreamQuietly(body, null);
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON,
        reason: 'STREAM_READ_ERROR',
        retryable: true,
      };
    }
  }

  if (totalBytes === 0) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON,
      reason: 'RESPONSE_BODY_EMPTY',
      retryable: true,
    };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let rawText;
  try {
    if (typeof TextDecoder !== 'function') {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
        reason: 'TEXT_DECODER_UNAVAILABLE',
        retryable: false,
      };
    }
    rawText = new TextDecoder('utf-8', { fatal: true }).decode(merged);
  } catch {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON,
      reason: 'RESPONSE_UTF8_INVALID',
      retryable: true,
    };
  }

  if (rawText.trim().length === 0) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON,
      reason: 'RESPONSE_BODY_EMPTY',
      retryable: true,
    };
  }

  return { ok: true, text: rawText, byteLength: totalBytes };
}

/**
 * Strictly fail-closed post-response redirect & allowlist validation.
 * NOTE: Does NOT prove that the underlying Cloud Runtime prevented sending a
 * redirect hop BEFORE returning `res` (remains `UNVERIFIED_CLOUD`).
 */
export function verifyFinalResponseUrlAgainstAllowlist(res, allowlistEntries) {
  if (!res || typeof res !== 'object') {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'RESPONSE_OBJECT_INVALID',
    };
  }

  if (!Array.isArray(allowlistEntries) || allowlistEntries.length === 0) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'ALLOWLIST_ENTRIES_INVALID',
    };
  }

  const status = typeof res.status === 'number' ? res.status : 0;
  if (status >= 300 && status < 400) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: `HTTP_REDIRECT_STATUS_${status}_DISALLOWED`,
    };
  }

  if (res.redirected === true) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'HTTP_REDIRECT_FOLLOWED_DISALLOWED',
    };
  }

  if (typeof res.url !== 'string' || res.url.length === 0) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'FINAL_RESPONSE_URL_MISSING_OR_EMPTY',
    };
  }

  const finalUrlRaw = res.url;
  if (finalUrlRaw.trim().length === 0 || /[\s\x00-\x1f\x7f\\]/.test(finalUrlRaw)) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'FINAL_RESPONSE_URL_MALFORMED_CHARS',
    };
  }

  if (finalUrlRaw.includes('?')) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'FINAL_RESPONSE_URL_QUERY_FORBIDDEN',
    };
  }

  if (finalUrlRaw.includes('#')) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'FINAL_RESPONSE_URL_FRAGMENT_FORBIDDEN',
    };
  }

  // Reject malformed percent-encoding unconditionally.
  if (/%(?![0-9a-fA-F]{2})/.test(finalUrlRaw)) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'FINAL_RESPONSE_URL_ENCODING_FORBIDDEN',
    };
  }

  // Reject unnormalized dot-segments before WHATWG URL parsing collapses them.
  const schemeEnd = finalUrlRaw.indexOf('://');
  if (schemeEnd === -1) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'FINAL_RESPONSE_URL_UNPARSEABLE',
    };
  }
  const afterScheme = finalUrlRaw.slice(schemeEnd + 3);
  const pathStart = afterScheme.indexOf('/');
  if (pathStart !== -1) {
    const rawPath = afterScheme.slice(pathStart);
    if (/(?:^|\/)\.\.?(?:\/|$)/.test(rawPath)) {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
        reason: 'FINAL_RESPONSE_URL_PATH_TRAVERSAL_FORBIDDEN',
      };
    }
  }

  let parsedFinal;
  try {
    parsedFinal = new URL(finalUrlRaw);
  } catch {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'FINAL_RESPONSE_URL_UNPARSEABLE',
    };
  }

  if (parsedFinal.search !== '') {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'FINAL_RESPONSE_URL_QUERY_FORBIDDEN',
    };
  }

  if (parsedFinal.hash !== '') {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'FINAL_RESPONSE_URL_FRAGMENT_FORBIDDEN',
    };
  }

  if (
    parsedFinal.protocol !== 'https:' ||
    parsedFinal.username ||
    parsedFinal.password ||
    !isAllowedHttpsPort(parsedFinal) ||
    isDisallowedHost(parsedFinal.hostname)
  ) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'FINAL_RESPONSE_URL_SCHEME_PORT_OR_HOST_DISALLOWED',
    };
  }

  // Reject any unexpected percent-encoding in the final URL unless verbatim in the matched allowlist path.
  if (finalUrlRaw.includes('%')) {
    const exactEncodedMatch = allowlistEntries.some(
      (entry) =>
        entry.origin === parsedFinal.origin &&
        entry.pathname.includes('%') &&
        entry.pathname === parsedFinal.pathname
    );
    if (!exactEncodedMatch) {
      return {
        ok: false,
        code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
        reason: 'FINAL_RESPONSE_URL_ENCODING_FORBIDDEN',
      };
    }
  }

  const matchedEntry = allowlistEntries.find(
    (entry) =>
      entry.origin === parsedFinal.origin &&
      (parsedFinal.pathname === entry.pathname ||
        parsedFinal.pathname.startsWith(`${entry.pathname.replace(/\/$/, '')}/`))
  );

  if (!matchedEntry) {
    return {
      ok: false,
      code: RPC_ADAPTER_ERROR_CODES.RPC_REDIRECT_BLOCKED,
      reason: 'REDIRECT_ESCAPED_ALLOWLIST',
    };
  }

  return { ok: true };
}

/**
 * Factory creating a strict, allowlisted, mock-injectable Polygon PoS JSON-RPC adapter.
 *
 * Phase 57.2.5: NEVER selects a default live RPC endpoint and NEVER calls global `fetch`.
 */
export function createPolygonRpcAdapter(options = {}) {
  const allowlistResult = validateAllowlistedRpcUrls(options.allowlistedUrls);
  if (!allowlistResult.ok) {
    const err = new Error(allowlistResult.reason);
    err.code = allowlistResult.code;
    throw err;
  }

  const fetchImpl = options.fetchImpl;
  if (typeof fetchImpl !== 'function') {
    const err = new Error('Explicit fetchImpl injection is required in mock-only Phase 57.2.5.');
    err.code = RPC_ADAPTER_ERROR_CODES.RPC_FETCH_NOT_INJECTED;
    throw err;
  }

  const timeoutMs =
    Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_RPC_TIMEOUT_MS;
  const maxResponseBytes =
    Number.isInteger(options.maxResponseBytes) && options.maxResponseBytes > 0
      ? options.maxResponseBytes
      : DEFAULT_MAX_RESPONSE_BYTES;
  const nowMsFn = typeof options.nowMs === 'function' ? options.nowMs : () => Date.now();

  let seqId = 0;
  const nextRequestId =
    typeof options.requestIdGenerator === 'function'
      ? options.requestIdGenerator
      : () => {
          seqId += 1;
          return seqId;
        };

  const capabilities = detectRuntimeCapabilities({
    platformTimeoutVerified: options.platformTimeoutVerified === true,
    forceNoTimers: options.forceNoTimers === true,
    forceNoAbortController: options.forceNoAbortController === true,
  });

  const targetEntry = allowlistResult.entries[0];

  function failResult(code, reason, extra = {}) {
    return {
      ok: false,
      code,
      reason,
      retryable: extra.retryable ?? false,
      timeoutGuaranteed: capabilities.timeoutGuaranteed,
      ...(extra.status !== undefined ? { status: extra.status } : {}),
      ...(extra.retryAfterSec !== undefined ? { retryAfterSec: extra.retryAfterSec } : {}),
      ...(extra.rpcErrorCode !== undefined ? { rpcErrorCode: extra.rpcErrorCode } : {}),
    };
  }

  async function executeJsonRpc(method, params) {
    const rpcId = nextRequestId();
    const requestPayload = JSON.stringify({
      jsonrpc: '2.0',
      id: rpcId,
      method,
      params,
    });

    const controller =
      capabilities.timerAvailable && capabilities.abortControllerAvailable
        ? new globalThis.AbortController()
        : null;

    let timerId = null;

    const doRequest = async () => {
      const fetchOptions = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: requestPayload,
        redirect: 'manual',
        ...(controller ? { signal: controller.signal } : {}),
      };

      let res;
      try {
        res = await fetchImpl(targetEntry.href, fetchOptions);
      } catch (err) {
        if (err && (err.name === 'AbortError' || err.code === 'RPC_TIMEOUT')) {
          return failResult(RPC_ADAPTER_ERROR_CODES.RPC_TIMEOUT, 'RPC_CALL_TIMED_OUT', {
            retryable: true,
          });
        }
        return failResult(RPC_ADAPTER_ERROR_CODES.RPC_NETWORK_ERROR, 'RPC_FETCH_FAILED', {
          retryable: true,
        });
      }

      if (!res || typeof res !== 'object') {
        return failResult(
          RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
          'FETCH_RESPONSE_OBJECT_INVALID',
          { retryable: true }
        );
      }

      // 1. Strict redirect & final URL allowlist verification (cancel body quietly on reject)
      const redirectCheck = verifyFinalResponseUrlAgainstAllowlist(res, allowlistResult.entries);
      if (!redirectCheck.ok) {
        await cancelResponseBodyQuietly(res);
        return failResult(redirectCheck.code, redirectCheck.reason, {
          status: typeof res.status === 'number' ? res.status : undefined,
          retryable: false,
        });
      }

      const status = typeof res.status === 'number' ? res.status : 0;

      // 2. Explicit HTTP 429 rate-limit handling with strict Retry-After policy:
      //    Retryable ONLY when a valid Retry-After header is present.
      if (status === 429) {
        await cancelStreamQuietly(res.body, null);
        const retryAfterHeader = getResponseHeader(res.headers, 'retry-after');
        const retryAfterSec = parseRetryAfterHeader(retryAfterHeader, nowMsFn());
        return failResult(
          RPC_ADAPTER_ERROR_CODES.RPC_RATE_LIMITED,
          retryAfterSec !== null
            ? 'HTTP_429_TOO_MANY_REQUESTS'
            : 'HTTP_429_MISSING_VALID_RETRY_AFTER',
          {
            status: 429,
            retryable: retryAfterSec !== null,
            retryAfterSec,
          }
        );
      }

      // 3. Reject any non-2xx HTTP status (401/403/404 are strictly non-retryable)
      if (res.ok === false || status < 200 || status >= 300) {
        await cancelStreamQuietly(res.body, null);
        const isTransientHttp = status === 408 || status >= 500;
        return failResult(RPC_ADAPTER_ERROR_CODES.RPC_HTTP_ERROR, `HTTP_${status || 'UNKNOWN'}`, {
          status,
          retryable: isTransientHttp,
        });
      }

      // 4. Strictly stream response body with pre-buffer 1 MiB cap (NO res.text()/res.json() fallback)
      const bodyResult = await readResponseBodyWithLimit(res, maxResponseBytes);
      if (!bodyResult.ok) {
        return failResult(bodyResult.code, bodyResult.reason, {
          retryable: bodyResult.retryable,
        });
      }
      const rawText = bodyResult.text;

      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return failResult(
          RPC_ADAPTER_ERROR_CODES.RPC_INVALID_JSON,
          'RESPONSE_JSON_PARSE_FAILED',
          { retryable: true }
        );
      }

      // 5. Strict JSON-RPC 2.0 envelope & matching `id` checks
      if (!isPlainObject(parsed)) {
        return failResult(
          RPC_ADAPTER_ERROR_CODES.RPC_INVALID_ENVELOPE,
          'JSONRPC_RESPONSE_NOT_OBJECT',
          { retryable: true }
        );
      }

      if (parsed.jsonrpc !== '2.0') {
        return failResult(
          RPC_ADAPTER_ERROR_CODES.RPC_INVALID_ENVELOPE,
          'JSONRPC_VERSION_NOT_2_0',
          { retryable: true }
        );
      }

      if (parsed.id !== rpcId) {
        return failResult(
          RPC_ADAPTER_ERROR_CODES.RPC_INVALID_ID,
          'JSONRPC_RESPONSE_ID_MISMATCH',
          { retryable: true }
        );
      }

      if (
        Object.prototype.hasOwnProperty.call(parsed, 'error') &&
        parsed.error !== undefined &&
        parsed.error !== null
      ) {
        const rpcErrorCode =
          isPlainObject(parsed.error) && typeof parsed.error.code === 'number'
            ? parsed.error.code
            : undefined;
        return failResult(
          RPC_ADAPTER_ERROR_CODES.RPC_JSONRPC_ERROR,
          'JSONRPC_ERROR_RETURNED',
          { retryable: true, rpcErrorCode }
        );
      }

      if (!Object.prototype.hasOwnProperty.call(parsed, 'result')) {
        return failResult(
          RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
          'JSONRPC_RESULT_FIELD_MISSING',
          { retryable: true }
        );
      }

      return {
        ok: true,
        value: parsed.result,
        rpcId,
        timeoutGuaranteed: capabilities.timeoutGuaranteed,
      };
    };

    if (!capabilities.timerAvailable) {
      // Honest no-timer fallback: never relies on setTimeout/setInterval when absent.
      return doRequest();
    }

    try {
      return await Promise.race([
        doRequest(),
        new Promise((resolve) => {
          timerId = globalThis.setTimeout(() => {
            if (controller) {
              try {
                controller.abort();
              } catch {
                // Ignore abort implementation quirks in mock runtimes
              }
            }
            resolve(
              failResult(RPC_ADAPTER_ERROR_CODES.RPC_TIMEOUT, 'RPC_CALL_TIMED_OUT', {
                retryable: true,
              })
            );
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timerId !== null && capabilities.clearTimerAvailable) {
        globalThis.clearTimeout(timerId);
      }
    }
  }

  async function getChainId() {
    const res = await executeJsonRpc('eth_chainId', []);
    if (!res.ok) {
      return res;
    }
    const parsedChainId = parseHexQuantity(res.value);
    if (parsedChainId === null) {
      return failResult(
        RPC_ADAPTER_ERROR_CODES.RPC_INCOMPLETE_RESPONSE,
        'CHAIN_ID_HEX_INVALID',
        { retryable: true }
      );
    }
    return {
      ok: true,
      value: parsedChainId,
      rpcId: res.rpcId,
      timeoutGuaranteed: capabilities.timeoutGuaranteed,
    };
  }

  async function getTransactionByHash(txHash) {
    const normalized = normalizeHex32(txHash);
    if (!normalized) {
      return failResult(RPC_ADAPTER_ERROR_CODES.RPC_INVALID_ARGUMENT, 'INVALID_TX_HASH', {
        retryable: false,
      });
    }
    const res = await executeJsonRpc('eth_getTransactionByHash', [normalized]);
    if (!res.ok) {
      return res;
    }
    const validated = validateTransactionShape(res.value);
    if (!validated.ok) {
      return failResult(validated.code, validated.reason, { retryable: true });
    }
    return {
      ok: true,
      value: validated.value,
      rpcId: res.rpcId,
      timeoutGuaranteed: capabilities.timeoutGuaranteed,
    };
  }

  async function getTransactionReceipt(txHash) {
    const normalized = normalizeHex32(txHash);
    if (!normalized) {
      return failResult(RPC_ADAPTER_ERROR_CODES.RPC_INVALID_ARGUMENT, 'INVALID_TX_HASH', {
        retryable: false,
      });
    }
    const res = await executeJsonRpc('eth_getTransactionReceipt', [normalized]);
    if (!res.ok) {
      return res;
    }
    const validated = validateReceiptShape(res.value);
    if (!validated.ok) {
      return failResult(validated.code, validated.reason, {
        retryable: validated.code !== RPC_ADAPTER_ERROR_CODES.REMOVED_LOG_DETECTED,
      });
    }
    return {
      ok: true,
      value: validated.value,
      rpcId: res.rpcId,
      timeoutGuaranteed: capabilities.timeoutGuaranteed,
    };
  }

  async function getBlockByNumber(blockRef, includeTx = false) {
    let ref;
    if (blockRef === 'latest') {
      ref = 'latest';
    } else if (typeof blockRef === 'string') {
      const clean = blockRef.trim().toLowerCase();
      if (!HEX_QUANTITY_REGEX.test(clean) && !HEX_QUANTITY_LENIENT_REGEX.test(clean)) {
        return failResult(RPC_ADAPTER_ERROR_CODES.RPC_INVALID_ARGUMENT, 'INVALID_BLOCK_REF', {
          retryable: false,
        });
      }
      ref = clean;
    } else {
      return failResult(RPC_ADAPTER_ERROR_CODES.RPC_INVALID_ARGUMENT, 'INVALID_BLOCK_REF', {
        retryable: false,
      });
    }

    const res = await executeJsonRpc('eth_getBlockByNumber', [ref, includeTx === true]);
    if (!res.ok) {
      return res;
    }
    const validated = validateBlockShape(res.value);
    if (!validated.ok) {
      return failResult(validated.code, validated.reason, { retryable: true });
    }
    return {
      ok: true,
      value: validated.value,
      rpcId: res.rpcId,
      timeoutGuaranteed: capabilities.timeoutGuaranteed,
    };
  }

  return Object.freeze({
    capabilities,
    allowlistedOrigins: allowlistResult.allowedOrigins,
    getChainId,
    getTransactionByHash,
    getTransactionReceipt,
    getBlockByNumber,
    verifyTxReceiptBlockConsistency,
  });
}
