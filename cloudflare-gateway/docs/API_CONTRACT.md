# API Contract — `edge-license-gateway` (Phase 1.7.0)

Base URL format: `https://edge-license-gateway.<account-subdomain>.workers.dev`

All responses are JSON (`application/json; charset=utf-8`), include `X-Request-Id`, and include strict security headers (`Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`).

---

## 1. `GET /health`

Reports Worker infrastructure liveness only. Never exposes secrets, account identifiers, internal URLs, configuration, or user data.

- **Allowed Methods:** `GET` (others return `405 METHOD_NOT_ALLOWED` with `Allow: GET`)
- **200 OK Response:**

```json
{
  "ok": true,
  "status": "healthy",
  "requestId": "uuid-v4",
  "timestamp": "2026-12-09T00:00:00.000Z"
}
```

---

## 2. `GET /version`

Reports gateway metadata, phase, and Telegram backend connectivity status.

- **Allowed Methods:** `GET` (others return `405 METHOD_NOT_ALLOWED` with `Allow: GET`)
- **200 OK Response:**

```json
{
  "ok": true,
  "service": "edge-license-gateway",
  "version": "1.7.0",
  "phase": "1.7.0",
  "environment": "production",
  "architecture": "stateless-gateway",
  "backendConnectivity": "unverified",
  "commercialOperationsEnabled": false,
  "requestId": "uuid-v4",
  "timestamp": "2026-12-09T00:00:00.000Z"
}
```

---

## 3. `POST /api/v1/request`

Authenticated stateless gateway request envelope for future Android client integration.

- **Allowed Methods:** `POST` (others return `405 METHOD_NOT_ALLOWED` with `Allow: POST`)
- **Required Transport:** HTTPS (`400 HTTPS_REQUIRED` otherwise)
- **Required Content-Type:** `application/json` (`415 UNSUPPORTED_MEDIA_TYPE` otherwise)
- **Payload Size Limit:** `8192` bytes (`413 PAYLOAD_TOO_LARGE` enforced on both `Content-Length` and stream)

### Required Authentication & Integrity Headers

| Header | Format | Purpose |
| :--- | :--- | :--- |
| `X-Request-Timestamp` | 10-digit Unix epoch seconds | Clock skew checked within ±60 seconds |
| `X-Request-Nonce` | 16–128 URL-safe chars | Per-request unique nonce (full replay enforcement in Telegram SQLite backend) |
| `X-Device-Id` | 8–128 chars `[a-zA-Z0-9._:-]` | Must match `body.deviceId` |
| `X-Device-Public-Key` | Base64 SPKI ECDSA P-256 public key | Device public key (generated in Android Keystore; zero shared APK secret) |
| `X-Device-Signature` | Base64 64-byte IEEE P1363 ECDSA P-256 signature | Signature over canonical request string |

#### Canonical Signing String

```text
POST\n
/api/v1/request\n
<X-Request-Timestamp>\n
<X-Request-Nonce>\n
<X-Device-Id>\n
<lowercase-hex-sha256(rawRequestBody)>
```

### Request JSON Schema

```json
{
  "action": "ping | license_status | device_heartbeat",
  "deviceId": "android-device-001",
  "clientVersion": "1.0.0",
  "payload": {}
}
```

### Phase 1.7.0 Response (`503 Service Unavailable`)

Even when transport, schema, timestamp, and ECDSA P-256 signature checks succeed, Phase 1.7.0 does **not** fake backend responses or activate subscriptions:

```json
{
  "ok": false,
  "error": {
    "code": "TELEGRAM_BACKEND_UNVERIFIED",
    "message": "Telegram Serverless backend connectivity is not yet verified. Commercial license operations are disabled in Phase 1.7.0.",
    "details": {
      "backendConnectivity": "unverified",
      "commercialOperationsEnabled": false,
      "deviceSignatureVerified": true,
      "deviceRegistryVerified": false
    }
  },
  "requestId": "uuid-v4",
  "timestamp": "2026-12-09T00:00:00.000Z"
}
```

---

## 4. Structured Error Format

All errors return a uniform JSON shape:

```json
{
  "ok": false,
  "error": {
    "code": "ERROR_CODE",
    "message": "Human-readable safe description"
  },
  "requestId": "uuid-v4",
  "timestamp": "2026-12-09T00:00:00.000Z"
}
```

### Error Codes

- `400 HTTPS_REQUIRED`
- `400 INVALID_JSON`
- `400 INVALID_TIMESTAMP`
- `400 MALFORMED_REQUEST`
- `401 MISSING_AUTHENTICATION`
- `401 INVALID_AUTHENTICATION`
- `403 CORS_ORIGIN_DENIED`
- `404 ROUTE_NOT_FOUND`
- `405 METHOD_NOT_ALLOWED`
- `413 PAYLOAD_TOO_LARGE`
- `415 UNSUPPORTED_MEDIA_TYPE`
- `429 RATE_LIMIT_EXCEEDED`
- `503 TELEGRAM_BACKEND_UNVERIFIED`
- `500 INTERNAL_SERVER_ERROR`
