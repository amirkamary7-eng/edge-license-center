import type { GatewayConfig } from './types';

export interface CorsEvaluation {
  allowed: boolean;
  originPresent: boolean;
  headers: Record<string, string>;
}

const ALLOWED_METHODS = 'GET, POST, OPTIONS';
const ALLOWED_HEADERS =
  'Content-Type, X-Device-Id, X-Device-Public-Key, X-Device-Signature, X-Request-Timestamp, X-Request-Nonce, X-Request-Id';

/**
 * Evaluates CORS strictly against explicitly configured application origins.
 * - Never emits `Access-Control-Allow-Origin: *` on authenticated operations.
 * - Requests without an `Origin` header (e.g., native Android HTTP clients) are permitted
 *   without CORS response headers.
 * - Requests with an `Origin` header not in `allowedOrigins` are denied.
 */
export function evaluateCors(request: Request, config: GatewayConfig): CorsEvaluation {
  const rawOrigin = request.headers.get('Origin');
  if (!rawOrigin) {
    return {
      allowed: true,
      originPresent: false,
      headers: { Vary: 'Origin' },
    };
  }

  let normalizedOrigin: string;
  try {
    normalizedOrigin = new URL(rawOrigin).origin;
  } catch {
    return {
      allowed: false,
      originPresent: true,
      headers: { Vary: 'Origin' },
    };
  }

  if (!config.allowedOrigins.includes(normalizedOrigin)) {
    return {
      allowed: false,
      originPresent: true,
      headers: { Vary: 'Origin' },
    };
  }

  return {
    allowed: true,
    originPresent: true,
    headers: {
      'Access-Control-Allow-Origin': normalizedOrigin,
      'Access-Control-Allow-Methods': ALLOWED_METHODS,
      'Access-Control-Allow-Headers': ALLOWED_HEADERS,
      'Access-Control-Expose-Headers': 'X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    },
  };
}
