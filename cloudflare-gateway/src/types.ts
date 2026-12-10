/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.7.0 Cloudflare Gateway
 * Shared types for the stateless HTTPS communication gateway.
 *
 * Strictly stateless: NO Cloudflare D1, R2, KV, or Durable Objects bindings exist.
 */

export type GatewayEnvironment = 'development' | 'production' | 'test';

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
   * Future-phase Cloudflare Worker Secrets (configured ONLY via `wrangler secret put`).
   * Unused while TELEGRAM_CONNECTIVITY_STATUS is "unverified" and
   * COMMERCIAL_OPERATIONS_ENABLED is "false".
   */
  TELEGRAM_BACKEND_URL?: string;
  GATEWAY_BACKEND_SHARED_SECRET?: string;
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
  | 'RATE_LIMIT_EXCEEDED'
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

export interface VerifiedDeviceAuth {
  scheme: 'device-ecdsa-p256';
  deviceId: string;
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
