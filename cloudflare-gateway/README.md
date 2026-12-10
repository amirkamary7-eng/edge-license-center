# EDGE LICENSE GATEWAY — Phase 1.7.0

Stateless Cloudflare Workers HTTPS Communication Gateway for **EDGE LICENSE CENTER by AMIRBTC** (`@EDGE_LicenceBot`).

## Mandatory Architectural Boundary

```text
Android Application ──► Cloudflare Worker (edge-license-gateway) ──► Telegram Backend ──► Telegram Serverless SQLite
Android Application ◄── Cloudflare Worker (edge-license-gateway) ◄── Telegram Backend ◄── Telegram Serverless SQLite
```

- **Stateless Only:** Cloudflare Workers acts strictly as a secure HTTPS edge gateway.
- **Single Source of Truth:** Telegram Serverless SQLite remains the sole authoritative database for users, orders, payments, subscriptions, devices, and licenses.
- **Strictly Prohibited in Cloudflare:** No D1, no R2, no KV, no Durable Objects, no local state persistence, and no license issuance or subscription decision logic inside the Worker.
- **Commercial Status (Phase 1.7.0):** Commercial license operations are **disabled** (`COMMERCIAL_OPERATIONS_ENABLED = "false"`) and Telegram backend connectivity is explicitly reported as **`unverified`**.

## Endpoints

| Method | Path | Purpose | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Infrastructure health probe only (no secrets, account IDs, or config) | Public |
| `GET` | `/version` | Gateway release, phase, and backend connectivity status | Public |
| `POST` | `/api/v1/request` | Authenticated stateless gateway ingress (returns `503 TELEGRAM_BACKEND_UNVERIFIED` until Phase 1.7.1+ backend link is verified) | Device ECDSA P-256 |

## Local Development & Verification

```bash
cd cloudflare-gateway
npm install
npm run typecheck
npm run test
npm run build
npm run validate:wrangler
```

## Documentation

- [API Contract](./docs/API_CONTRACT.md)
- [Security Architecture](./docs/SECURITY.md)
- [Deployment Guide](./docs/DEPLOYMENT.md)
- [Telegram Connectivity Analysis](./docs/TELEGRAM_CONNECTIVITY.md)
