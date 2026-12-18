import type {
  GatewayConfig,
  GatewayEnvironment,
  TelegramConnectivityStatus,
  WorkerEnv,
} from './types';

const DEFAULT_MAX_PAYLOAD_BYTES = 8_192;
const HARD_CAP_PAYLOAD_BYTES = 65_536;
const DEFAULT_MAX_TIMESTAMP_SKEW_SECONDS = 60;
const HARD_CAP_TIMESTAMP_SKEW_SECONDS = 300;
const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 60;
const DEFAULT_RATE_LIMIT_WINDOW_SECONDS = 60;
const DEFAULT_HANDOFF_DEVICE_RATE_LIMIT_MAX = 10;
const HARD_CAP_HANDOFF_DEVICE_RATE_LIMIT_MAX = 120;

function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.min(parsed, max);
}

export function parseEnvironment(raw: string | undefined): GatewayEnvironment {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'development' || normalized === 'staging' || normalized === 'test') {
    return normalized;
  }
  return 'production';
}

function parseOrigins(
  raw: string | undefined,
  allowInsecureHttpOrigins = false
): readonly string[] {
  if (!raw || !raw.trim()) return [];
  const origins: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === '*') {
      // Never allow wildcard origins in the explicit allowlist.
      continue;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || (allowInsecureHttpOrigins && parsed.protocol === 'http:')) {
        origins.push(parsed.origin);
      }
    } catch {
      // Ignore malformed origins safely (fail-closed).
    }
  }
  return Object.freeze(Array.from(new Set(origins)));
}

/**
 * Parses Worker environment bindings into a hardened runtime config.
 * Phase 1.7.0 fail-closed invariants:
 * - Commercial operations remain disabled unless explicitly enabled AND backend connectivity is verified.
 * - No secrets are surfaced in GatewayConfig.
 */
export function resolveGatewayConfig(env: WorkerEnv): GatewayConfig {
  const environment = parseEnvironment(env.ENVIRONMENT);

  // In Phase 1.7.0, backend connectivity is strictly unverified unless an approved
  // backend bridge and secrets are configured in a later phase.
  const rawConnectivity = env.TELEGRAM_CONNECTIVITY_STATUS?.trim().toLowerCase();
  const telegramConnectivityStatus: TelegramConnectivityStatus =
    rawConnectivity === 'verified' && Boolean(env.TELEGRAM_BACKEND_URL?.trim())
      ? 'verified'
      : 'unverified';

  const commercialRequested = env.COMMERCIAL_OPERATIONS_ENABLED?.trim().toLowerCase() === 'true';
  const commercialOperationsEnabled =
    commercialRequested && telegramConnectivityStatus === 'verified';

  const allowInsecureLocalHttp =
    (environment === 'development' || environment === 'test') &&
    env.ALLOW_INSECURE_LOCAL_HTTP?.trim().toLowerCase() === 'true';

  return Object.freeze({
    serviceName: env.SERVICE_NAME?.trim() || 'edge-license-gateway',
    serviceVersion: env.SERVICE_VERSION?.trim() || '1.7.0',
    gatewayPhase: env.GATEWAY_PHASE?.trim() || '1.7.0',
    environment,
    allowedOrigins: parseOrigins(env.ALLOWED_ORIGINS, allowInsecureLocalHttp),
    maxPayloadBytes: parseBoundedInt(
      env.MAX_PAYLOAD_BYTES,
      DEFAULT_MAX_PAYLOAD_BYTES,
      512,
      HARD_CAP_PAYLOAD_BYTES
    ),
    maxTimestampSkewSeconds: parseBoundedInt(
      env.MAX_TIMESTAMP_SKEW_SECONDS,
      DEFAULT_MAX_TIMESTAMP_SKEW_SECONDS,
      10,
      HARD_CAP_TIMESTAMP_SKEW_SECONDS
    ),
    rateLimitMaxRequests: parseBoundedInt(
      env.RATE_LIMIT_MAX_REQUESTS,
      DEFAULT_RATE_LIMIT_MAX_REQUESTS,
      1,
      10_000
    ),
    rateLimitWindowSeconds: parseBoundedInt(
      env.RATE_LIMIT_WINDOW_SECONDS,
      DEFAULT_RATE_LIMIT_WINDOW_SECONDS,
      1,
      3_600
    ),
    handoffDeviceRateLimitMax: parseBoundedInt(
      env.HANDOFF_DEVICE_RATE_LIMIT_MAX,
      DEFAULT_HANDOFF_DEVICE_RATE_LIMIT_MAX,
      1,
      HARD_CAP_HANDOFF_DEVICE_RATE_LIMIT_MAX
    ),
    telegramConnectivityStatus,
    commercialOperationsEnabled,
    allowInsecureLocalHttp,
  });
}
