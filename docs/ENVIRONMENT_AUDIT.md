# Environment & Telegram Serverless Capabilities Audit (Phase 0)

## 1. Audited Execution Runtime

Verified directly in the local workspace prior to code bootstrap:

| Component | Verified Value |
| :--- | :--- |
| Operating System | Linux x86_64 (`4.19.0-gvisor`) |
| Node.js Runtime | `v22.23.2` |
| npm Version | `10.9.8` |
| SQLite Engine | `better-sqlite3` (SQLite 3, WAL mode, `PRAGMA foreign_keys = ON`, `BEGIN IMMEDIATE`) + native `node:sqlite` available |
| Cryptography | Node.js `node:crypto` (OpenSSL RSA-2048 SHA-256, HMAC-SHA256, `timingSafeEqual`) |
| HTTP Server | Express 4.21 on Port `3000` (with Vite 8 middleware in dev, static `dist/` in prod) |

## 2. Verified Capabilities of Telegram Bot & Mini App Platform

To avoid speculative architecture or unverified APIs, only officially documented Telegram Bot API & WebApp capabilities are used:

1. **Telegram Bot API (`@EDGE_LicenceBot`)**:
   - HTTPS Webhook delivery with `X-Telegram-Bot-Api-Secret-Token` verification.
   - Text commands (`/start`, `/plans`, `/buy`, `/tx`, `/orders`, `/profile`, `/support`, `/admin`) and Inline Keyboard callbacks (`callback_data`).
   - Direct launch of the Mini App via `web_app: { url }`.
2. **Telegram Mini App (WebApp SDK)**:
   - Runs as a responsive HTTPS Single-Page Application inside Telegram WebView (`telegram-web-app.js`).
   - Supplies cryptographically signed `window.Telegram.WebApp.initData`.
   - Server verifies authenticity via `HMAC_SHA256(HMAC_SHA256("WebAppData", BOT_TOKEN), sortedDataCheckString)` and enforces `auth_date` replay window.

## 3. Critical Technical Constraints Discovered (Transparent Report)

1. **Telegram Does Not Host Compute or SQLite Directly**:
   - Telegram provides Bot API routing and the Mini App client WebView, **not** a native serverless compute runtime or SQLite file host.
   - Therefore, the primary Backend (`server.ts` + SQLite file) must execute on a persistent-volume Node.js host or serverless container with durable disk attachment (or zero-cost/low-cost persistent host approved by the project owner before Phase 1).
2. **Ephemeral Serverless Functions vs. Local SQLite File**:
   - Standard stateless serverless functions (e.g., Vercel Functions / AWS Lambda without EFS) reset local disk between cold starts, which would wipe a local SQLite file.
   - **Recommended Production Path (Zero-Extra-Paid-DB)**: Run the single-instance Node.js + SQLite WAL container with a mounted persistent volume + automated encrypted daily SQLite `.backup` snapshots, while keeping Cloudflare Worker strictly as the stateless edge gateway for EDGE Android.
3. **Polygon PoS Public RPC Rate Limits**:
   - Free public RPC endpoints (`https://polygon-rpc.com`) may throttle under high traffic. In Phase 1, a free-tier dedicated RPC key (Alchemy/Infura/QuickNode free tier) should be placed in server secrets for deterministic receipt lookups.

## 4. Estimated Infrastructure Cost (Phase 0 & Initial Launch)

| Component | Tier | Estimated Monthly Cost |
| :--- | :--- | :--- |
| Telegram Bot & Mini App Platform | Official Telegram API | `$0 / month` |
| SQLite Database Engine | Embedded local WAL file | `$0 / month` |
| Cloudflare Worker (Android Gateway) | Cloudflare Workers Free Tier (100,000 req/day) | `$0 / month` |
| Polygon PoS RPC (Read-only receipt checks) | Public / Free RPC Tier | `$0 / month` |
| Backend Runtime (Phase 0 Dev / Preview) | Local / AI Studio container | `$0 / month` |
| **Total Phase 0 Cost** | **Zero paid services activated** | **`$0 / month`** |

---

## 5. Current Active Runtime & Removed Legacy Entry Points (Phase 1.8.4.3.4 Update)

The Phase 0 audit above is preserved for historical transparency. As of Phase 1.8.4.3.4, the active runtime topology is:

| Component | Path | Status | Authority / Role |
| :--- | :--- | :--- | :--- |
| Telegram Serverless Backend | `tgcloud/` | **ACTIVE** | Sole canonical commercial & identity SQLite database + RSA-2048 Trial signing + Ed25519 membership attestation verification |
| Express Bot V2 & Attestation API | `src/server/app.ts`, `src/server/bot/runtime/` | **ACTIVE** | `POST /api/v1/bot/v2/webhook` (`BOT_OPERATIONAL_DB_PATH` only), `POST /api/v1/trial/attestation`, `@AMIR_BTC_2024` mandatory channel gate |
| Cloudflare Gateway (`edge-license-gateway`) | `cloudflare-gateway/` | **ACTIVE** | Stateless HTTPS Android gateway (zero D1/R2/KV/DO bindings) |
| Legacy Express Bot V1 Webhook | `POST /api/v1/bot/webhook` | **DECOMMISSIONED (410 Gone) / FILES REMOVED** | Returns `410 Gone` in Express; legacy `commands.ts` & `webhookHandler.ts` physically removed (Git history only) |
| Obsolete Path B-1 D1 Worker | `cloudflare-worker/` (removed) | **REMOVED** | Physically deleted along with D1 migrations, `tests/pathB1.staging.test.ts`, and `docs/PATH_B1_ARCHITECTURE_AND_STAGING.md` (Git history only) |

---

## 6. Isolated Staging Environment Requirements (Phase 1.8.5.1.44)

- **Dual Independent SQLite Databases:** Staging runs two distinct SQLite databases (`SQLITE_DB_PATH` and `BOT_OPERATIONAL_DB_PATH`), both persisted under `/data` in Docker (`/data/edge_license_center.sqlite` and `/data/staging_bot_operational.sqlite`) and independently backed up via `npm run db:backup` and `deploy/backup-to-r2.sh`.
- **Independent Staging Worker:** `cloudflare-gateway/wrangler.toml` defines `[env.staging]` (`edge-license-gateway-staging`) with `ENVIRONMENT = "staging"`, `ALLOW_INSECURE_LOCAL_HTTP = "false"`, HTTPS-only CORS, and zero D1/R2/KV/DO bindings.
- **Independent Telegram Serverless Project & Bot:** Staging requires a dedicated Staging Telegram bot (`deploy/setup-staging-bot.sh` verifies `getMe` ID and username and blocks `@EDGE_LicenceBot`), plus an isolated `.tgcloud/` workspace and `TGCLOUD_TOKEN`.
- **Zero Production Key/Credential Sharing:** No Production tokens, secrets, or cryptographic keys may be used in Staging.
- **Readiness Boundary:** Completing local isolation hardening does **not** mark any environment ready or approved for live Deployment.

