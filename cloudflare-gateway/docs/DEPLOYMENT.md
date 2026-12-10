# Deployment Guide — `edge-license-gateway` (Phase 1.7.0)

## Prerequisites

- Node.js 20+ and npm
- Cloudflare API Token with Workers Scripts Edit permissions, provided ONLY via environment variable `CLOUDFLARE_API_TOKEN` (never committed to files or logs)
- Cloudflare Account ID provided via environment variable `CLOUDFLARE_ACCOUNT_ID`

## 1. Local Validation

```bash
cd cloudflare-gateway
npm install
npm run typecheck
npm run test
npm run build
npm run validate:wrangler
```

## 2. Environments

`wrangler.toml` defines isolated environments with **zero D1/R2/KV/Durable Object bindings**:

- **Development (`--env development`):** deploys `edge-license-gateway-dev` with `ENVIRONMENT=development` and `ALLOW_INSECURE_LOCAL_HTTP=true`.
- **Production (`--env production`):** deploys `edge-license-gateway` with `ENVIRONMENT=production`, `ALLOW_INSECURE_LOCAL_HTTP=false`, `TELEGRAM_CONNECTIVITY_STATUS=unverified`, and `COMMERCIAL_OPERATIONS_ENABLED=false` (isolated from commercial traffic).

## 3. Deploying to Cloudflare (`workers.dev`)

```bash
cd cloudflare-gateway
export CLOUDFLARE_API_TOKEN="<your-token-from-secure-vault>"
export CLOUDFLARE_ACCOUNT_ID="<your-account-id>"

# Deploy isolated production foundation (commercial operations disabled)
npx wrangler deploy --env production
```

No custom domain is configured in Phase 1.7.0. Cloudflare assigns the HTTPS `workers.dev` endpoint in the form:

```text
https://edge-license-gateway.<account-subdomain>.workers.dev
```

## 4. Configuring Runtime Secrets (Future Phases Only)

Never add secrets to `wrangler.toml`. When a verified Telegram Backend connection is approved in a future phase, set secrets via Wrangler CLI:

```bash
npx wrangler secret put TELEGRAM_BACKEND_URL --env production
npx wrangler secret put GATEWAY_BACKEND_SHARED_SECRET --env production
```

## 5. Post-Deployment Smoke Checks

```bash
curl -sS https://edge-license-gateway.<account-subdomain>.workers.dev/health
curl -sS https://edge-license-gateway.<account-subdomain>.workers.dev/version
```

Verify that:
1. `/health` returns `200 OK` with `{ "ok": true, "status": "healthy", ... }` and zero internal/secret details.
2. `/version` returns `200 OK` with `"backendConnectivity": "unverified"` and `"commercialOperationsEnabled": false`.
3. `POST /api/v1/request` without auth returns `401 MISSING_AUTHENTICATION` (or `400`/`415` on malformed/non-JSON payloads).
