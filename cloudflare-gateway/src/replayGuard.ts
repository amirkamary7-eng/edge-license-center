/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.7.1 Step 1.2.9
 * Isolate-Scoped Replay & Duplicate-Request Guard (`cloudflare-gateway/src/replayGuard.ts`)
 *
 * IMPORTANT ARCHITECTURAL HONESTY:
 * - Cloudflare Worker isolates are ephemeral and distributed across global edge PoPs.
 * - Because Cloudflare D1, R2, KV, and Durable Objects are strictly prohibited on this
 *   stateless gateway, this guard provides bounded per-isolate replay & duplicate-request
 *   rejection ONLY (protecting against rapid retries/replays hitting the same isolate).
 * - MUST be invoked strictly AFTER cryptographic ECDSA P-256 signature verification succeeds
 *   so unauthenticated callers cannot poison the replay cache for legitimate devices.
 * - Globally durable, authoritative single-use replay enforcement is performed by
 *   Telegram Serverless SQLite (`request_nonces` on `attempt_id` + `trial_activations`
 *   unique constraints on `user_id`, `telegram_id`, and `device_fingerprint`).
 */

const MAX_TRACKED_NONCES = 4_096;

// Maps `<pathname>:<fp160>:<nonce>` -> expiry timestamp in ms
const seenNonces = new Map<string, number>();

export function resetIsolateReplayGuard(): void {
  seenNonces.clear();
}

export function getIsolateReplayCacheSize(): number {
  return seenNonces.size;
}

/**
 * Checks whether `(pathname, deviceFp160, nonce)` has already been seen within its
 * active replay window on this isolate. If fresh, records it with `expiresAtMs`.
 *
 * Returns `{ accepted: true }` if fresh, or `{ accepted: false }` if replayed.
 */
export function checkAndRecordIsolateNonce(params: {
  pathname: string;
  deviceFp160: string;
  nonce: string;
  nowMs: number;
  ttlSeconds: number;
}): { accepted: boolean } {
  const { pathname, deviceFp160, nonce, nowMs, ttlSeconds } = params;
  const key = `${pathname}:${deviceFp160}:${nonce}`;

  // 1. Check existing entry
  const existingExpiry = seenNonces.get(key);
  if (existingExpiry !== undefined) {
    if (existingExpiry > nowMs) {
      return { accepted: false };
    }
    seenNonces.delete(key);
  }

  // 2. Bounded capacity pruning before inserting a new entry
  if (seenNonces.size >= MAX_TRACKED_NONCES) {
    for (const [candidateKey, expiryMs] of seenNonces) {
      if (expiryMs <= nowMs) {
        seenNonces.delete(candidateKey);
      }
      if (seenNonces.size < MAX_TRACKED_NONCES) {
        break;
      }
    }
    // If still at capacity after pruning expired entries, evict oldest insertion (FIFO)
    if (seenNonces.size >= MAX_TRACKED_NONCES) {
      const oldestKey = seenNonces.keys().next().value;
      if (oldestKey !== undefined) {
        seenNonces.delete(oldestKey);
      }
    }
  }

  const safeTtlSec = Math.max(120, Math.floor(ttlSeconds));
  seenNonces.set(key, nowMs + safeTtlSec * 1000);
  return { accepted: true };
}
