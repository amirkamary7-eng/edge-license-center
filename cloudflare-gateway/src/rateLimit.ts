/**
 * Stateless isolate-scoped sliding-window rate limiter.
 *
 * IMPORTANT ARCHITECTURAL HONESTY:
 * - Cloudflare Workers isolates are ephemeral and distributed across edge locations.
 * - Because Cloudflare KV/D1/Durable Objects are prohibited by Phase 1.7.0 architecture,
 *   this limiter provides best-effort per-isolate burst protection only.
 * - Production distributed rate limiting MUST be enforced via Cloudflare WAF Rate Limiting
 *   Rules at the edge in front of this Worker.
 */

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

const MAX_TRACKED_KEYS = 2_048;
const buckets = new Map<string, number[]>();

export function resetIsolateRateLimiter(): void {
  buckets.clear();
}

export function extractClientKey(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim();
  if (cfIp) return `ip:${cfIp}`;

  const forwarded = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim();
  if (forwarded) return `xff:${forwarded}`;

  const deviceId = request.headers.get('X-Device-Id')?.trim();
  if (deviceId) return `dev:${deviceId}`;

  return 'client:unknown';
}

export function checkIsolateRateLimit(params: {
  key: string;
  maxRequests: number;
  windowSeconds: number;
  nowMs: number;
}): RateLimitResult {
  const windowMs = params.windowSeconds * 1000;
  const cutoff = params.nowMs - windowMs;

  if (!buckets.has(params.key) && buckets.size >= MAX_TRACKED_KEYS) {
    const oldestKey = buckets.keys().next().value;
    if (oldestKey !== undefined) {
      buckets.delete(oldestKey);
    }
  }

  let timestamps = buckets.get(params.key);
  if (!timestamps) {
    timestamps = [];
    buckets.set(params.key, timestamps);
  }

  while (timestamps.length > 0 && (timestamps[0] ?? 0) <= cutoff) {
    timestamps.shift();
  }

  if (timestamps.length >= params.maxRequests) {
    const oldest = timestamps[0] ?? params.nowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - params.nowMs) / 1000));
    return {
      allowed: false,
      limit: params.maxRequests,
      remaining: 0,
      retryAfterSeconds,
    };
  }

  timestamps.push(params.nowMs);
  return {
    allowed: true,
    limit: params.maxRequests,
    remaining: Math.max(0, params.maxRequests - timestamps.length),
    retryAfterSeconds: 0,
  };
}
