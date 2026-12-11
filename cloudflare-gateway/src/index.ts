import { verifyDevicePublicKeyAuth } from './auth';
import { resolveGatewayConfig } from './config';
import { evaluateCors } from './cors';
import { issueCompactHandoffToken, resolveHandoffSigningConfig } from './handoffCrypto';
import { emitSafeLog } from './logger';
import { checkIsolateRateLimit, extractClientKey } from './rateLimit';
import { checkAndRecordIsolateNonce } from './replayGuard';
import { buildErrorResponse, buildJsonResponse, generateRequestId } from './response';
import { createTelegramBridge } from './telegramBridge';
import type {
  GatewayConfig,
  GatewayDependencies,
  GatewayErrorCode,
  HealthResponseBody,
  TrialHandoffResponseBody,
  VersionResponseBody,
  WorkerEnv,
} from './types';
import {
  assertJsonContentType,
  GatewayHttpError,
  parseStrictJsonObject,
  readBoundedBodyText,
  validateGatewayClientRequestBody,
  validateTimestampHeader,
  validateTrialHandoffRequestBody,
} from './validation';

function isLocalhostHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function assertHttpsTransport(url: URL, config: GatewayConfig): void {
  if (url.protocol === 'https:') {
    return;
  }
  if (config.allowInsecureLocalHttp && isLocalhostHost(url.hostname)) {
    return;
  }
  throw new GatewayHttpError(400, 'HTTPS_REQUIRED', 'HTTPS is required for all gateway requests.');
}

function mergeHeaders(
  ...headerMaps: Array<Record<string, string> | undefined>
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const map of headerMaps) {
    if (!map) continue;
    for (const [key, value] of Object.entries(map)) {
      merged[key] = value;
    }
  }
  return merged;
}

export async function handleGatewayRequest(
  request: Request,
  env: WorkerEnv,
  deps: GatewayDependencies = {}
): Promise<Response> {
  const nowFn = deps.now ?? (() => Date.now());
  const startMs = nowFn();
  const requestId = generateRequestId();
  const cfRay = request.headers.get('CF-Ray');
  const config = resolveGatewayConfig(env);

  let pathname = '/';
  let corsHeaders: Record<string, string> = { Vary: 'Origin' };
  let rateLimitHeaders: Record<string, string> = {};

  const finalize = (response: Response, errorCode?: GatewayErrorCode): Response => {
    emitSafeLog(
      {
        nowMs: nowFn(),
        requestId,
        method: request.method,
        path: pathname,
        status: response.status,
        durationMs: nowFn() - startMs,
        errorCode,
        cfRay,
      },
      deps.logSink
    );
    return response;
  };

  try {
    const url = new URL(request.url);
    pathname = url.pathname;

    assertHttpsTransport(url, config);

    const cors = evaluateCors(request, config);
    corsHeaders = cors.headers;

    // Handle CORS preflight strictly against explicit allowlist (no wildcard)
    if (request.method === 'OPTIONS') {
      if (!cors.originPresent || !cors.allowed) {
        return finalize(
          buildErrorResponse({
            status: 403,
            code: 'CORS_ORIGIN_DENIED',
            message: 'CORS origin is not in the configured application allowlist.',
            requestId,
            nowMs: nowFn(),
            extraHeaders: corsHeaders,
          }),
          'CORS_ORIGIN_DENIED'
        );
      }

      return finalize(
        new Response(null, {
          status: 204,
          headers: mergeHeaders(
            {
              'X-Request-Id': requestId,
              'Cache-Control': 'no-store',
              'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
              'X-Content-Type-Options': 'nosniff',
            },
            corsHeaders
          ),
        })
      );
    }

    if (cors.originPresent && !cors.allowed) {
      return finalize(
        buildErrorResponse({
          status: 403,
          code: 'CORS_ORIGIN_DENIED',
          message: 'Origin is not permitted to access this gateway.',
          requestId,
          nowMs: nowFn(),
          extraHeaders: corsHeaders,
        }),
        'CORS_ORIGIN_DENIED'
      );
    }

    const rateCheck = checkIsolateRateLimit({
      key: extractClientKey(request),
      maxRequests: config.rateLimitMaxRequests,
      windowSeconds: config.rateLimitWindowSeconds,
      nowMs: startMs,
    });
    rateLimitHeaders = {
      'X-RateLimit-Limit': String(rateCheck.limit),
      'X-RateLimit-Remaining': String(rateCheck.remaining),
    };

    if (!rateCheck.allowed) {
      return finalize(
        buildErrorResponse({
          status: 429,
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Rate limit exceeded. Retry after the indicated delay.',
          requestId,
          nowMs: nowFn(),
          details: { retryAfterSeconds: rateCheck.retryAfterSeconds },
          extraHeaders: mergeHeaders(corsHeaders, rateLimitHeaders, {
            'Retry-After': String(rateCheck.retryAfterSeconds),
          }),
        }),
        'RATE_LIMIT_EXCEEDED'
      );
    }

    // Route 1: GET /health — infrastructure health ONLY (zero secrets/account/config/user data)
    if (pathname === '/health') {
      if (request.method !== 'GET') {
        throw new GatewayHttpError(
          405,
          'METHOD_NOT_ALLOWED',
          'Only GET is allowed on /health.',
          undefined,
          { Allow: 'GET' }
        );
      }

      const body: HealthResponseBody = {
        ok: true,
        status: 'healthy',
        requestId,
        timestamp: new Date(nowFn()).toISOString(),
      };
      return finalize(
        buildJsonResponse(body, 200, requestId, mergeHeaders(corsHeaders, rateLimitHeaders))
      );
    }

    // Route 2: GET /version — non-sensitive release & backend connectivity status
    if (pathname === '/version') {
      if (request.method !== 'GET') {
        throw new GatewayHttpError(
          405,
          'METHOD_NOT_ALLOWED',
          'Only GET is allowed on /version.',
          undefined,
          { Allow: 'GET' }
        );
      }

      const body: VersionResponseBody = {
        ok: true,
        service: config.serviceName,
        version: config.serviceVersion,
        phase: config.gatewayPhase,
        environment: config.environment,
        architecture: 'stateless-gateway',
        backendConnectivity: config.telegramConnectivityStatus,
        commercialOperationsEnabled: config.commercialOperationsEnabled,
        requestId,
        timestamp: new Date(nowFn()).toISOString(),
      };
      return finalize(
        buildJsonResponse(body, 200, requestId, mergeHeaders(corsHeaders, rateLimitHeaders))
      );
    }

    // Route 3: POST /api/v1/request — authenticated stateless gateway ingress
    if (pathname === '/api/v1/request') {
      if (request.method !== 'POST') {
        throw new GatewayHttpError(
          405,
          'METHOD_NOT_ALLOWED',
          'Only POST is allowed on /api/v1/request.',
          undefined,
          { Allow: 'POST' }
        );
      }

      assertJsonContentType(request);
      const rawBody = await readBoundedBodyText(request, config.maxPayloadBytes);
      const parsedObj = parseStrictJsonObject(rawBody);
      const clientBody = validateGatewayClientRequestBody(parsedObj);

      const timestamp = validateTimestampHeader(
        request.headers.get('X-Request-Timestamp'),
        nowFn(),
        config.maxTimestampSkewSeconds
      );

      const auth = await verifyDevicePublicKeyAuth({
        request,
        pathname,
        timestamp,
        rawBody,
        bodyDeviceId: clientBody.deviceId,
      });

      const replayCheck = checkAndRecordIsolateNonce({
        pathname,
        deviceFp160: auth.deviceFp160,
        nonce: auth.nonce,
        nowMs: startMs,
        ttlSeconds: config.maxTimestampSkewSeconds * 2 + 60,
      });
      if (!replayCheck.accepted) {
        throw new GatewayHttpError(
          409,
          'REPLAY_DETECTED',
          'Duplicate or replayed request nonce detected.'
        );
      }

      const bridge = deps.backendBridge ?? createTelegramBridge(config);
      const bridgeResult = await bridge.forward({
        requestId,
        auth,
        body: clientBody,
      });

      if (!bridgeResult.connected) {
        const errorCode: GatewayErrorCode =
          bridgeResult.code === 'OK' ? 'TELEGRAM_BACKEND_UNVERIFIED' : bridgeResult.code;
        return finalize(
          buildErrorResponse({
            status: bridgeResult.statusCode,
            code: errorCode,
            message: bridgeResult.message,
            requestId,
            nowMs: nowFn(),
            details: {
              backendConnectivity: config.telegramConnectivityStatus,
              commercialOperationsEnabled: config.commercialOperationsEnabled,
              deviceSignatureVerified: auth.signatureVerified,
              deviceRegistryVerified: auth.registryVerified,
            },
            extraHeaders: mergeHeaders(corsHeaders, rateLimitHeaders),
          }),
          errorCode
        );
      }

      return finalize(
        buildJsonResponse(
          {
            ok: true,
            mode: bridgeResult.mode,
            requestId,
            timestamp: new Date(nowFn()).toISOString(),
            data: bridgeResult.data ?? {},
          },
          bridgeResult.statusCode,
          requestId,
          mergeHeaders(corsHeaders, rateLimitHeaders)
        )
      );
    }

    // Route 4: POST /api/v1/trial/handoff — stateless ECDSA P-256 PoP -> 48-byte HMAC-SHA256-128 Handoff Token
    // The Worker NEVER trusts client-supplied Telegram user IDs, NEVER fabricates Telegram initData,
    // and NEVER acts as a user/device/trial/license authority (sole authority: Telegram Serverless SQLite).
    if (pathname === '/api/v1/trial/handoff') {
      if (request.method !== 'POST') {
        throw new GatewayHttpError(
          405,
          'METHOD_NOT_ALLOWED',
          'Only POST is allowed on /api/v1/trial/handoff.',
          undefined,
          { Allow: 'POST' }
        );
      }

      assertJsonContentType(request);
      const rawBody = await readBoundedBodyText(request, config.maxPayloadBytes);
      const parsedObj = parseStrictJsonObject(rawBody);
      const handoffBody = validateTrialHandoffRequestBody(parsedObj);

      const timestamp = validateTimestampHeader(
        request.headers.get('X-Request-Timestamp'),
        nowFn(),
        config.maxTimestampSkewSeconds
      );

      const auth = await verifyDevicePublicKeyAuth({
        request,
        pathname,
        timestamp,
        rawBody,
        bodyDeviceId: handoffBody.deviceId,
      });

      const deviceBurstCheck = checkIsolateRateLimit({
        key: `handoff:fp160:${auth.deviceFp160}`,
        maxRequests: config.handoffDeviceRateLimitMax,
        windowSeconds: config.rateLimitWindowSeconds,
        nowMs: startMs,
      });
      if (!deviceBurstCheck.allowed) {
        return finalize(
          buildErrorResponse({
            status: 429,
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'Device handoff rate limit exceeded. Retry after the indicated delay.',
            requestId,
            nowMs: nowFn(),
            details: { retryAfterSeconds: deviceBurstCheck.retryAfterSeconds },
            extraHeaders: mergeHeaders(corsHeaders, rateLimitHeaders, {
              'Retry-After': String(deviceBurstCheck.retryAfterSeconds),
            }),
          }),
          'RATE_LIMIT_EXCEEDED'
        );
      }

      // Validate HMAC signing key configuration (fail-closed 503 if absent/invalid/non-256-bit)
      const signingConfig = resolveHandoffSigningConfig(env);

      // Isolate-scoped replay & duplicate-request protection strictly AFTER valid ECDSA P-256 PoP
      const replayCheck = checkAndRecordIsolateNonce({
        pathname,
        deviceFp160: auth.deviceFp160,
        nonce: auth.nonce,
        nowMs: startMs,
        ttlSeconds: config.maxTimestampSkewSeconds * 2 + 60,
      });
      if (!replayCheck.accepted) {
        throw new GatewayHttpError(
          409,
          'REPLAY_DETECTED',
          'Duplicate or replayed handoff request nonce detected.'
        );
      }

      const nowSec = Math.floor(nowFn() / 1000);
      const expSec = nowSec + signingConfig.ttlSeconds;
      const issued = await issueCompactHandoffToken({
        kid: signingConfig.activeKid,
        exp: expSec,
        fp160Hex: auth.deviceFp160,
        secretKey: signingConfig.activeSecretBytes,
      });

      const responseBody: TrialHandoffResponseBody = {
        ok: true,
        requestId,
        timestamp: new Date(nowFn()).toISOString(),
        handoff: {
          token: issued.token,
          version: issued.version,
          kid: issued.kid,
          exp: issued.exp,
          expiresAt: new Date(issued.exp * 1000).toISOString(),
          ttlSeconds: signingConfig.ttlSeconds,
          fp160: issued.fp160Hex,
        },
      };

      return finalize(
        buildJsonResponse(
          responseBody,
          200,
          requestId,
          mergeHeaders(corsHeaders, rateLimitHeaders)
        )
      );
    }

    throw new GatewayHttpError(404, 'ROUTE_NOT_FOUND', 'Requested route does not exist.');
  } catch (err) {
    if (err instanceof GatewayHttpError) {
      return finalize(
        buildErrorResponse({
          status: err.status,
          code: err.code,
          message: err.message,
          requestId,
          nowMs: nowFn(),
          details: err.details,
          extraHeaders: mergeHeaders(corsHeaders, rateLimitHeaders, err.extraHeaders),
        }),
        err.code
      );
    }

    // Fail-closed error boundary: never leak internal stack traces or runtime details
    return finalize(
      buildErrorResponse({
        status: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected gateway error occurred.',
        requestId,
        nowMs: nowFn(),
        extraHeaders: mergeHeaders(corsHeaders, rateLimitHeaders),
      }),
      'INTERNAL_SERVER_ERROR'
    );
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleGatewayRequest(request, env);
  },
};
