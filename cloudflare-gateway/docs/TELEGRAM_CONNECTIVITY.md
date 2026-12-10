# Telegram Serverless Connectivity Analysis — Phase 1.7.0

## 1. Current Connectivity Status

**Status:** `UNVERIFIED` (`backendConnectivity: "unverified"`)

Phase 1.7.0 establishes the stateless Cloudflare Gateway foundation only. The Worker does **not** fake Telegram connectivity, does **not** forge `initData`, does **not** call undocumented/private endpoints, and does **not** activate commercial subscriptions.

## 2. Findings from Direct Inspection of Existing Repository & Official Interfaces

Direct inspection of `server.ts`, `src/server/app.ts`, `src/server/bot/telegramClient.ts`, `src/server/bot/webhookHandler.ts`, and `docs/ENVIRONMENT_AUDIT.md` confirms:

1. **Official Telegram Bot API Is Messaging/Webhook-Only:**
   - The official Telegram Bot API (`https://api.telegram.org/bot<token>/*`) provides messaging, inline keyboards, webhook delivery (`X-Telegram-Bot-Api-Secret-Token`), and Mini App launch (`web_app.url`).
   - Telegram does **not** offer a supported direct Worker-to-Serverless RPC endpoint, nor does Telegram natively host compute or SQLite files.
2. **Authoritative Backend & Gateway Endpoint Already Exist in Repository:**
   - The repository's Node.js + Express + SQLite WAL backend (`server.ts` + `src/server/app.ts`) is the authoritative source of truth for `@EDGE_LicenceBot`, the Mini App API, and SQLite.
   - `src/server/app.ts` already implements a fail-closed HTTPS gateway endpoint:
     - Route: `POST /api/v1/gateway/validate`
     - Authentication: constant-time `X-Edge-Gateway-Secret` plus timestamped HMAC-SHA256 (`X-Edge-Timestamp` within ±60s + `X-Edge-Signature` over `${timestamp}.${rawBody}`).
   - However, no verified live HTTPS URL for this Telegram Backend + SQLite host is currently deployed or configured for `edge-license-gateway`.

## 3. Verified Connectivity Alternatives (Preserving Approved Architecture)

Both options below preserve the exact mandatory architecture (`Android → Cloudflare Worker → Telegram Backend → SQLite`) without introducing Cloudflare D1, R2, KV, or Durable Objects:

### Option A — Direct HTTPS Origin with Worker-to-Backend HMAC (Recommended)
1. Deploy the existing `server.ts` (Express + SQLite WAL + `@EDGE_LicenceBot` webhook) on a persistent-volume Linux container/VPS behind TLS (e.g., Caddy or Nginx reverse proxy).
2. Store the backend HTTPS URL and high-entropy shared HMAC key exclusively as Cloudflare Worker Secrets (`TELEGRAM_BACKEND_URL`, `GATEWAY_BACKEND_SHARED_SECRET`).
3. In Phase 1.7.1, `edge-license-gateway` forwards verified device requests over HTTPS with `X-Edge-Gateway-Secret`, `X-Edge-Timestamp`, and `X-Edge-Signature` to the Telegram Backend, which performs authoritative device public-key pinning, nonce replay deduplication, and license queries against SQLite.

### Option B — Private Backend via Cloudflare Tunnel (`cloudflared`) + Zero Trust Service Token
1. Run the Telegram Backend + SQLite host without any public inbound port open.
2. Expose only the internal HTTPS ingress through an authenticated Cloudflare Tunnel protected by Cloudflare Access Service Token headers (`CF-Access-Client-Id`, `CF-Access-Client-Secret` stored as Worker Secrets) in addition to the Worker-to-Backend HMAC signature.
3. This eliminates direct internet exposure of the SQLite backend while keeping Cloudflare strictly stateless.

## 4. Separation of Mock vs. Real Connectivity Tests

- **Unit/Integration Tests (`cloudflare-gateway/tests/gateway.test.ts`):**
  - Default test assertions verify the **real production behavior**: `POST /api/v1/request` with a valid ECDSA P-256 signature returns `503 TELEGRAM_BACKEND_UNVERIFIED` because no real Telegram backend is connected.
  - A clearly labeled **Mock Bridge Test** injects a test-only `TelegramBackendBridge` (`mode: 'mock'`) solely to verify the Worker's response serialization pipeline once a future phase enables forwarding. This mock test is explicitly distinguished from live Telegram connectivity.
