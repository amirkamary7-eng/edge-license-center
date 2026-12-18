# Setup, Testing & Development Roadmap — EDGE LICENSE CENTER

## 1. Local Installation

```bash
# 1. Install dependencies deterministically from package-lock.json (canonical for Node/Docker/CI)
#    Note: bun.lock mirrors the same pinned direct versions for Bun-based sandbox environments.
npm ci

# 2. Create local environment file (never commit .env)
cp .env.example .env

# 3. Run SQLite migrations
npm run db:migrate

# 4. Run full unit & integration test suite
npm test

# 5. Typecheck & build frontend bundle
npm run lint
npm run build

# 6. Start local full-stack development server on port 3000
npm run dev
```

## 2. Generating RSA-2048 Keypair (For Phase 1+ Secrets Only)

Never commit `.pem` files into Git (blocked by `.gitignore`). Generate keys locally or in your secret manager:

```bash
openssl genpkey -algorithm RSA -out edge_rsa_private.pem -pkeyopt rsa_keygen_bits:2048
openssl rsa -pubout -in edge_rsa_private.pem -out edge_rsa_public.pem
```

Embed the public key in the EDGE Android app for offline cryptographic verification alongside the daily online Cloudflare Worker check, and store the private key exclusively in server secrets (`RSA_PRIVATE_KEY_PEM`).

## 3. Next Phases Roadmap

- **Phase 1 — Live Bot & Payment Worker Activation**:
  - Register `@EDGE_LicenceBot` webhook with Telegram Bot API using `TELEGRAM_WEBHOOK_SECRET`.
  - Wire live Polygon PoS RPC polling/verification job for `tx_submitted` orders with >=30 confirmations.
  - Enable automated subscription issuance and Telegram Bot confirmation notifications after owner sign-off.
- **Phase 2 — Production RSA Key Management & Android Gateway Deployment**:
  - Provision RSA-2048 keypair in Secret Manager and deploy the stateless `cloudflare-gateway/` Worker via `wrangler deploy --env production` (or `--env staging` for isolated Staging).
  - Configure `HANDOFF_HMAC_KEYS_JSON`, `HANDOFF_ACTIVE_KID`, and (when backend forwarding is enabled) `TELEGRAM_BACKEND_URL` and `GATEWAY_BACKEND_SHARED_SECRET` as encrypted Worker secrets via `wrangler secret put`.
  - Perform end-to-end validation test with EDGE Android staging build.
- **Phase 3 — Hardening, Backups & Go-Live**:
  - Set `NODE_ENV=production`, `ALLOW_PHASE0_PREVIEW_SESSION=false`, and enable automated encrypted SQLite WAL backups (`npm run db:backup` / `deploy/backup-to-r2.sh`).
  - Conduct rate-limiting, replay-attack, and RBAC penetration review before opening public sales.

## 4. Isolated Staging Environment Invariants

- **Two Independent Express Databases:** Staging must keep Express commercial/legacy SQLite (`SQLITE_DB_PATH`, Docker default `/data/edge_license_center.sqlite`) strictly separate from Bot Operational SQLite (`BOT_OPERATIONAL_DB_PATH`, Docker default `/data/staging_bot_operational.sqlite`). Both must be backed up independently (`npm run db:backup` and `deploy/backup-to-r2.sh`).
- **Independent Cloudflare Worker:** Staging uses its own Worker (`edge-license-gateway-staging` via `cloudflare-gateway/wrangler.toml` `[env.staging]`) with `ENVIRONMENT = "staging"`, `ALLOW_INSECURE_LOCAL_HTTP = "false"`, HTTPS-only `ALLOWED_ORIGINS`, and zero storage bindings.
- **Independent Telegram Serverless Project & Credentials:** Telegram Serverless (`tgcloud/`) in Staging requires its own isolated Staging bot, `.tgcloud/` workspace/project binding, and `TGCLOUD_TOKEN`.
- **Strict Production Credential Isolation:** Never reuse Production tokens, webhook secrets, `SESSION_SECRET`, RSA-2048 keys, Ed25519 keys, HMAC keys, or R2 prefixes in Staging. `deploy/setup-staging-bot.sh` enforces `getMe` identity matching and aborts against `@EDGE_LicenceBot`.
- **Local Hardening Only:** Completing these local isolation hardening steps does **not** mean Deployment is authorized or ready.

