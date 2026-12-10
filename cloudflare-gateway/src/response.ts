import type { GatewayErrorBody, GatewayErrorCode } from './types';

export const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Pragma': 'no-cache',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
});

export function generateRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildJsonResponse(
  body: unknown,
  status: number,
  requestId: string,
  extraHeaders: Record<string, string> = {}
): Response {
  const headers = new Headers(BASE_SECURITY_HEADERS);
  headers.set('X-Request-Id', requestId);
  for (const [key, value] of Object.entries(extraHeaders)) {
    headers.set(key, value);
  }
  return new Response(JSON.stringify(body), {
    status,
    headers,
  });
}

export function buildErrorResponse(params: {
  status: number;
  code: GatewayErrorCode;
  message: string;
  requestId: string;
  nowMs: number;
  details?: Record<string, string | number | boolean>;
  extraHeaders?: Record<string, string>;
}): Response {
  const payload: GatewayErrorBody = {
    ok: false,
    error: {
      code: params.code,
      message: params.message,
      ...(params.details ? { details: params.details } : {}),
    },
    requestId: params.requestId,
    timestamp: new Date(params.nowMs).toISOString(),
  };

  return buildJsonResponse(payload, params.status, params.requestId, params.extraHeaders);
}
