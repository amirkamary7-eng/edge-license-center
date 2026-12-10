# Security Architecture — `edge-license-gateway` (Phase 1.7.0)

## 1. Zero-Persistence Invariant

Cloudflare Workers operates exclusively as a stateless HTTPS communication gateway.

- **No Cloudflare D1, R2, KV, or Durable Objects** are bound, provisioned, or referenced.
- No user accounts, orders, payments, subscriptions, device registries, or license keys are persisted in Cloudflare.
- All commercial decisions and state remain strictly inside Telegram Serverless SQLite.

## 2. Secrets Management Policy

- Runtime secrets are managed exclusively via **Cloudflare Worker Secrets** (`wrangler secret put <NAME> --env <env>`).
- Zero secrets, API tokens, private keys, or account identifiers exist in source code, `wrangler.toml`, README, documentation, tests, or build artifacts.
- Local `.env*`, `.dev.vars*`, `*.pem`, and `*.key` files are excluded via `.gitignore`.
- Future-phase secrets (not yet populated in Phase 1.7.0):
  - `TELEGRAM_BACKEND_URL` (HTTPS origin of the authoritative SQLite backend)
  - `GATEWAY_BACKEND_SHARED_SECRET` (Worker-to-Backend HMAC signing key — never shipped in Android APK)

## 3. Device Public-Key Authentication (Zero Shared APK Secret)

- **No shared secret is embedded in the Android APK.**
- Android clients generate a hardware-backed ECDSA P-256 keypair inside Android Keystore (StrongBox / TEE) and sign every `POST /api/v1/request` envelope over method, path, timestamp, nonce, device ID, and SHA-256 of the raw body.
- **Implemented and tested in Phase 1.7.0:**
  - Strict presence and format validation of `X-Device-Id`, `X-Request-Timestamp`, `X-Request-Nonce`, `X-Device-Public-Key`, and `X-Device-Signature`.
  - Real WebCrypto (`crypto.subtle`) SPKI ECDSA P-256 / SHA-256 signature verification against the canonical request payload.
  - Strict clock-skew validation (`±60s` default) on `X-Request-Timestamp`.
- **Honest Status of Remaining Auth Controls (Pending Telegram Backend Connection):**
  - **Device Public-Key Registry Pinning:** Not yet active (`deviceRegistryVerified: false`). The authoritative binding between `deviceId` and registered SPKI public key will be verified by the Telegram SQLite backend in the next phase.
  - **Cross-Request Nonce Replay Protection:** Not yet active across requests. Because Cloudflare storage is prohibited, durable nonce deduplication (`UNIQUE(nonce)`) must execute inside Telegram SQLite once connected.

## 4. Rate Limiting Scope & Production Plan

- **Implemented and tested in Phase 1.7.0:** Bounded in-memory isolate-scoped sliding-window rate limiter returning `429 RATE_LIMIT_EXCEEDED` with `Retry-After` and `X-RateLimit-*` headers.
- **Honest Limitation:** Cloudflare Workers isolates are short-lived and distributed across edge PoPs. An in-memory limiter provides best-effort per-isolate burst protection only — **not** globally consistent distributed rate limiting.
- **Required Production Control:** Configure **Cloudflare WAF Rate Limiting Rules** in front of `edge-license-gateway` before enabling commercial traffic.

## 5. Transport, CORS & Logging Hardening

- **HTTPS Enforcement:** Rejects non-HTTPS requests (`400 HTTPS_REQUIRED`) in production.
- **Strict CORS Allowlist:** Only explicitly configured `ALLOWED_ORIGINS` receive CORS headers. Wildcard `*` is explicitly stripped and forbidden. Disallowed browser `Origin` headers are rejected with `403 CORS_ORIGIN_DENIED`.
- **Streaming Payload Cap:** Enforces `MAX_PAYLOAD_BYTES` (default `8192` bytes) on both `Content-Length` and chunked request body streams to prevent memory exhaustion.
- **Security Headers:** Every response sets `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Cache-Control: no-store`, and `X-Request-Id`.
- **Safe Structured Logging:** Logs only timestamp, level, `requestId`, method, pathname (without query string), status, duration, error code, and `CF-Ray`. Never logs secrets, signatures, public keys, raw bodies, or PII.
