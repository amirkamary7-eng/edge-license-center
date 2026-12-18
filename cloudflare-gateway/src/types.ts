/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.7.0 Cloudflare Gateway
 * Shared types for the stateless HTTPS communication gateway.
 *
 * Strictly stateless: NO Cloudflare D1, R2, KV, or Durable Objects bindings exist.
 */

export type GatewayEnvironment = 'development' | 'staging' | 'production' | 'test';

export type TelegramConnectivityStatus = 'unverified' | 'verified';

export interface WorkerEnv {
  SERVICE_NAME?: string;
  SERVICE_VERSION?: string;
  GATEWAY_PHASE?: string;
  ENVIRONMENT?: string;
  ALLOWED_ORIGINS?: string;
  MAX_PAYLOAD_BYTES?: string;
  MAX_TIMESTAMP_SKEW_SECONDS?: string;
  RATE_LIMIT_MAX_REQUESTS?: string;
  RATE_LIMIT_WINDOW_SECONDS?: string;
  TELEGRAM_CONNECTIVITY_STATUS?: string;
  COMMERCIAL_OPERATIONS_ENABLED?: string;
  ALLOW_INSECURE_LOCAL_HTTP?: string;

  /**
   * Runtime Cloudflare Worker Secrets (configured ONLY via `wrangler secret put`).
   * NEVER placed in `wrangler.toml`, source code, `GatewayConfig`, logs, or responses.
   */
  TELEGRAM_BACKEND_URL?: string;
  GATEWAY_BACKEND_SHARED_SECRET?: string;
  HANDOFF_HMAC_KEYS_JSON?: string;
  HANDOFF_ACTIVE_KID?: string;
  HANDOFF_TOKEN_TTL_SECONDS?: string;
  HANDOFF_DEVICE_RATE_LIMIT_MAX?: string;
}

export interface GatewayConfig {
  serviceName: string;
  serviceVersion: string;
  gatewayPhase: string;
  environment: GatewayEnvironment;
  allowedOrigins: readonly string[];
  maxPayloadBytes: number;
  maxTimestampSkewSeconds: number;
  rateLimitMaxRequests: number;
  rateLimitWindowSeconds: number;
  handoffDeviceRateLimitMax: number;
  telegramConnectivityStatus: TelegramConnectivityStatus;
  commercialOperationsEnabled: boolean;
  allowInsecureLocalHttp: boolean;
}

export type GatewayErrorCode =
  | 'HTTPS_REQUIRED'
  | 'METHOD_NOT_ALLOWED'
  | 'ROUTE_NOT_FOUND'
  | 'CORS_ORIGIN_DENIED'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'PAYLOAD_TOO_LARGE'
  | 'INVALID_JSON'
  | 'INVALID_TIMESTAMP'
  | 'MISSING_AUTHENTICATION'
  | 'INVALID_AUTHENTICATION'
  | 'MALFORMED_REQUEST'
  | 'REPLAY_DETECTED'
  | 'RATE_LIMIT_EXCEEDED'
  | 'HANDOFF_SIGNING_UNAVAILABLE'
  | 'TELEGRAM_BACKEND_UNVERIFIED'
  | 'COMMERCIAL_OPERATIONS_DISABLED'
  | 'UPSTREAM_UNAVAILABLE'
  | 'INTERNAL_SERVER_ERROR';

export interface GatewayErrorBody {
  ok: false;
  error: {
    code: GatewayErrorCode;
    message: string;
    details?: Record<string, string | number | boolean>;
  };
  requestId: string;
  timestamp: string;
}

export interface HealthResponseBody {
  ok: true;
  status: 'healthy';
  requestId: string;
  timestamp: string;
}

export interface VersionResponseBody {
  ok: true;
  service: string;
  version: string;
  phase: string;
  environment: GatewayEnvironment;
  architecture: 'stateless-gateway';
  backendConnectivity: TelegramConnectivityStatus;
  commercialOperationsEnabled: boolean;
  requestId: string;
  timestamp: string;
}

export type GatewayRequestAction = 'ping' | 'license_status' | 'device_heartbeat';

export interface GatewayClientRequestBody {
  action: GatewayRequestAction;
  deviceId: string;
  clientVersion: string;
  payload?: Record<string, unknown>;
}

export interface TrialHandoffRequestBody {
  purpose: 'trial_activation';
  deviceId: string;
  clientVersion: string;
}

export interface TrialHandoffResponseBody {
  ok: true;
  requestId: string;
  timestamp: string;
  handoff: {
    token: string;
    version: number;
    kid: number;
    exp: number;
    expiresAt: string;
    ttlSeconds: number;
    fp160: string;
  };
}

export interface VerifiedDeviceAuth {
  scheme: 'device-ecdsa-p256';
  deviceId: string;
  deviceFp160: string;
  timestamp: number;
  nonce: string;
  signatureVerified: boolean;
  registryVerified: false;
}

export interface TelegramBackendBridgeResult {
  connected: boolean;
  mode: 'unverified' | 'mock' | 'live';
  statusCode: number;
  code: GatewayErrorCode | 'OK';
  message: string;
  data?: Record<string, unknown>;
}

export interface TelegramBackendBridge {
  readonly mode: 'unverified' | 'mock' | 'live';
  forward(params: {
    requestId: string;
    auth: VerifiedDeviceAuth;
    body: GatewayClientRequestBody;
  }): Promise<TelegramBackendBridgeResult>;
}

export interface GatewayDependencies {
  now?: () => number;
  backendBridge?: TelegramBackendBridge;
  logSink?: (entry: SafeLogEntry) => void;
}

export interface SafeLogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  requestId: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  errorCode?: GatewayErrorCode;
  cfRay?: string;
}
