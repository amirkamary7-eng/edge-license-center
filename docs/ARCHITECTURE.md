# System Architecture — EDGE LICENSE CENTER by AMIRBTC

> **Phase 1.8.4.3.4 Architecture Status:**
> - **Sole Canonical Commercial & Identity Authority:** Telegram Serverless SQLite (`tgcloud/`).
> - **Active Telegram Bot Webhook:** Express Bot V2 at `POST /api/v1/bot/v2/webhook` (backed exclusively by isolated `BOT_OPERATIONAL_DB_PATH` and enforcing `@AMIR_BTC_2024` mandatory channel membership).
> - **Active Stateless Android Gateway:** `cloudflare-gateway/` (`edge-license-gateway`, zero D1/R2/KV/Durable Objects bindings).
> - **Removed Legacy Entry Points:**
>   - `POST /api/v1/bot/webhook` (legacy Express Bot V1) — permanently returns `HTTP 410 Gone`; legacy `src/server/bot/commands.ts` and `src/server/bot/webhookHandler.ts` physically removed (preserved in Git history).
>   - `cloudflare-worker/` (obsolete Path B-1 Cloudflare D1 Worker, D1 migrations, D1 tests, and Path B-1 doc) — physically removed from the active repository (preserved in Git history).

---

## 1. Current High-Level Topology

```
[Telegram User / Admin]
   ├── @EDGE_LicenceBot (Webhook ──► POST /api/v1/bot/v2/webhook)
   │      ├── Mandatory @AMIR_BTC_2024 channel membership gate (fail-closed)
   │      ├── Isolated Bot Operational SQLite (`BOT_OPERATIONAL_DB_PATH`)
   │      └── Safe Mini App deep links (zero commercial DB writes)
   │
   └── Telegram Mini App SPA (HTTPS + Single-use initData ──► Bearer HMAC Session)
          ├── Express API (`POST /api/v1/trial/attestation` -> Ed25519 membership attestation)
          └── Telegram Serverless RPC (`tgcloud/endpoints/activateTrial.js` -> RSA-2048 receipt)
                       │
                       ▼
[Telegram Serverless SQLite (`tgcloud/`) — Sole Canonical Commercial & Identity Source of Truth]
   ├── Users, Subscriptions, Payments, Devices, Trial Activations, Licenses, Revocations
   ├── Ed25519 SPKI public keys (`TRIAL_ATTESTATION_ED25519_PUBLIC_KEYS_JSON`) in KV
   └── RSA-2048 Trial receipt signing (`TRIAL_RSA_PRIVATE_KEY_PEM`)

[EDGE by AMIRBTC Android Application]
          │ (HTTPS + Device ECDSA Keystore PoP)
          ▼
[Cloudflare Gateway (`cloudflare-gateway/` — `edge-license-gateway`, Stateless Only)]
   └── Zero D1 / R2 / KV / Durable Object bindings; HMAC handoff token issuance & edge validation
```

---

## 2. Active Backend & Edge Module Boundaries

- **`tgcloud/` (Canonical Serverless Backend):**
  - Sole source of truth for commercial and identity records.
  - `tgcloud/endpoints/activateTrial.js`: Enforces numeric `ctx.initData.user.id`, strict `auth_date` freshness, verified Ed25519 membership attestation for `@AMIR_BTC_2024`, atomic single-use `jti` burn, device uniqueness, and RSA-2048 receipt signing.
  - `tgcloud/endpoints/adminProvisionSecrets.js`: Owner-only key provisioning & rotation (HMAC handoff, RSA-2048 Trial signing, Ed25519 SPKI attestation public keys).
- **`src/server/bot/runtime/` (Active Bot V2 Runtime):**
  - `webhookRuntime.ts`: Mounted at `POST /api/v1/bot/v2/webhook`. Enforces fail-closed `TELEGRAM_WEBHOOK_SECRET`, constant-time verification, payload cap, private-chat-only isolation, atomic lease-based `update_id` recovery, and bounded execution timeouts.
  - `channelGate.ts` & `router.ts`: Enforces `@AMIR_BTC_2024` mandatory channel membership before exposing any protected navigation or Mini App `web_app` buttons (including during maintenance mode, actor-mismatch replay, and malformed input).
  - `botDataStore.ts` & `operationalMigrations.ts`: Isolated `BOT_OPERATIONAL_DB_PATH` storing strictly non-commercial operational state (`bot_chat_locales`, webhook leases, membership cache, known chats, maintenance flag, bot audit trail).
- **`src/server/security/` (Express Security Primitives):**
  - `telegramAuth.ts`: Official WebApp `initData` HMAC-SHA256 verification + `auth_date` freshness + single-use exchange anti-replay.
  - `trialAttestation.ts`: Dedicated Ed25519 PKCS#8 attestation signer (`POST /api/v1/trial/attestation`) bound to live `bypassCache: true` `@AMIR_BTC_2024` verification.
  - `rsaSigner.ts`, `rbac.ts`, `sessionToken.ts`, `rateLimiter.ts`, `idempotency.ts`.
- **`cloudflare-gateway/` (Active Stateless Android Edge Gateway):**
  - Standalone Worker (`edge-license-gateway`) with zero persistent storage bindings (`d1_databases`, `r2_buckets`, `kv_namespaces`, `durable_objects` forbidden and enforced by automated tests).

---

## 3. Removed / Frozen Legacy Components

1. **Legacy Express Bot Webhook (`POST /api/v1/bot/webhook`):**
   - Permanently unmounted from `src/server/app.ts` and returns `HTTP 410 Gone` (`LEGACY_BOT_WEBHOOK_DECOMMISSIONED`).
   - Obsolete `src/server/bot/commands.ts` and `src/server/bot/webhookHandler.ts` were physically removed in Phase 1.8.4.3.4 (recoverable from Git history only).
2. **Legacy Express Commercial SQLite (`src/server/modules/*`, `src/server/db/*`):**
   - Frozen legacy infrastructure still backing Mini App REST routes and background schedulers pending commercial migration to `tgcloud/`; never accessed by Bot V2 (`src/server/bot/runtime/*`) and never expanded as a parallel commercial authority.
3. **Obsolete Path B-1 Cloudflare D1 Worker (`cloudflare-worker/`):**
   - Superseded by `tgcloud/` (canonical SQLite) + `cloudflare-gateway/` (stateless Android gateway).
   - Physically removed in Phase 1.8.4.3.4 (along with `tests/pathB1.staging.test.ts` and `docs/PATH_B1_ARCHITECTURE_AND_STAGING.md`). Git history remains the sole historical archive.

---

## 4. Isolated Staging Boundaries (Phase 1.8.5.1.44)

- Staging operates with **two distinct Express SQLite files** (`SQLITE_DB_PATH` and `BOT_OPERATIONAL_DB_PATH`, both under `/data` in Docker) backed up independently with `.sha256` + `PRAGMA integrity_check`.
- Staging uses an **independent Cloudflare Worker** (`edge-license-gateway-staging` via `[env.staging]` in `cloudflare-gateway/wrangler.toml`) enforcing HTTPS-only transport and strict CORS.
- Staging Telegram Serverless (`tgcloud/`) requires a **dedicated Staging bot project and independent `TGCLOUD_TOKEN`**, enforced on the Bot API side by `deploy/setup-staging-bot.sh` (`getMe` username/ID guard).
- **Zero Production credentials or signing keys** may ever be shared with Staging, and local isolation hardening does **not** constitute Deployment readiness.

