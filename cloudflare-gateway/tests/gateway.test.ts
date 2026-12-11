import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildCanonicalSigningPayload, sha256Hex } from '../src/auth';
import { handleGatewayRequest } from '../src/index';
import { resetIsolateRateLimiter } from '../src/rateLimit';
import { resetIsolateReplayGuard } from '../src/replayGuard';
import type { SafeLogEntry, TelegramBackendBridge, WorkerEnv } from '../src/types';

const BASE_NOW_MS = 1_765_320_000_000; // Fixed deterministic timestamp for tests
const BASE_NOW_SEC = Math.floor(BASE_NOW_MS / 1000);

function baseEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    SERVICE_NAME: 'edge-license-gateway',
    SERVICE_VERSION: '1.7.0',
    GATEWAY_PHASE: '1.7.0',
    ENVIRONMENT: 'production',
    ALLOWED_ORIGINS: 'https://app.edge-license.example',
    MAX_PAYLOAD_BYTES: '8192',
    MAX_TIMESTAMP_SKEW_SECONDS: '60',
    RATE_LIMIT_MAX_REQUESTS: '60',
    RATE_LIMIT_WINDOW_SECONDS: '60',
    TELEGRAM_CONNECTIVITY_STATUS: 'unverified',
    COMMERCIAL_OPERATIONS_ENABLED: 'false',
    ALLOW_INSECURE_LOCAL_HTTP: 'false',
    ...overrides,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

async function generateDeviceKeyPair(): Promise<{
  privateKey: CryptoKey;
  publicKeySpkiB64: string;
}> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const spki = await crypto.subtle.exportKey('spki', keyPair.publicKey);
  return {
    privateKey: keyPair.privateKey,
    publicKeySpkiB64: bytesToBase64(new Uint8Array(spki)),
  };
}

async function createSignedGatewayRequest(params: {
  bodyObj: Record<string, unknown>;
  deviceId?: string;
  timestamp?: number;
  nonce?: string;
  origin?: string;
  ip?: string;
  keyPair?: { privateKey: CryptoKey; publicKeySpkiB64: string };
}): Promise<{ request: Request; signatureB64: string; publicKeySpkiB64: string }> {
  const keyPair = params.keyPair ?? (await generateDeviceKeyPair());
  const rawBody = JSON.stringify(params.bodyObj);
  const deviceId = params.deviceId ?? String(params.bodyObj.deviceId ?? 'android-dev-0001');
  const timestamp = params.timestamp ?? BASE_NOW_SEC;
  const nonce = params.nonce ?? 'nonce_abcdef1234567890';
  const bodyHash = await sha256Hex(rawBody);
  const canonical = buildCanonicalSigningPayload({
    method: 'POST',
    pathname: '/api/v1/request',
    timestamp,
    nonce,
    deviceId,
    bodySha256Hex: bodyHash,
  });

  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    keyPair.privateKey,
    new TextEncoder().encode(canonical)
  );
  const signatureB64 = bytesToBase64(new Uint8Array(sigBuf));

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Device-Id': deviceId,
    'X-Request-Timestamp': String(timestamp),
    'X-Request-Nonce': nonce,
    'X-Device-Public-Key': keyPair.publicKeySpkiB64,
    'X-Device-Signature': signatureB64,
    'CF-Connecting-IP': params.ip ?? '203.0.113.10',
  };
  if (params.origin) {
    headers.Origin = params.origin;
  }

  const request = new Request('https://edge-license-gateway.example.workers.dev/api/v1/request', {
    method: 'POST',
    headers,
    body: rawBody,
  });

  return { request, signatureB64, publicKeySpkiB64: keyPair.publicKeySpkiB64 };
}

beforeEach(() => {
  resetIsolateRateLimiter();
  resetIsolateReplayGuard();
});

describe('Phase 1.7.0 Cloudflare Gateway — Core Endpoints', () => {
  it('GET /health returns minimal infrastructure health without exposing secrets or config', async () => {
    const logs: SafeLogEntry[] = [];
    const req = new Request('https://edge-license-gateway.example.workers.dev/health', {
      method: 'GET',
      headers: { 'CF-Connecting-IP': '203.0.113.1' },
    });

    const res = await handleGatewayRequest(
      req,
      baseEnv({
        TELEGRAM_BACKEND_URL: 'https://internal-secret-backend.example.com',
        GATEWAY_BACKEND_SHARED_SECRET: 'super-secret-value-never-exposed',
      }),
      { now: () => BASE_NOW_MS, logSink: (entry) => logs.push(entry) }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Request-Id')).toBeTruthy();
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Strict-Transport-Security')).toContain('max-age=31536000');

    const text = await res.text();
    expect(text).not.toContain('internal-secret-backend');
    expect(text).not.toContain('super-secret-value');
    expect(text).not.toContain('ALLOWED_ORIGINS');

    const data = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(data).sort()).toEqual(['ok', 'requestId', 'status', 'timestamp']);
    expect(data.ok).toBe(true);
    expect(data.status).toBe('healthy');
    expect(logs).toHaveLength(1);
    expect(logs[0]?.status).toBe(200);
  });

  it('GET /version reports Phase 1.7.0, stateless architecture, and unverified Telegram connectivity', async () => {
    const req = new Request('https://edge-license-gateway.example.workers.dev/version', {
      method: 'GET',
      headers: { 'CF-Connecting-IP': '203.0.113.2' },
    });

    const res = await handleGatewayRequest(req, baseEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => {},
    });

    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.ok).toBe(true);
    expect(data.service).toBe('edge-license-gateway');
    expect(data.version).toBe('1.7.0');
    expect(data.phase).toBe('1.7.0');
    expect(data.architecture).toBe('stateless-gateway');
    expect(data.backendConnectivity).toBe('unverified');
    expect(data.commercialOperationsEnabled).toBe(false);
  });

  it('rejects non-HTTPS transport in production and returns 404 on unknown routes', async () => {
    const insecureReq = new Request('http://edge-license-gateway.example.workers.dev/health', {
      method: 'GET',
    });
    const insecureRes = await handleGatewayRequest(insecureReq, baseEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => {},
    });
    expect(insecureRes.status).toBe(400);
    const insecureBody = (await insecureRes.json()) as { error: { code: string } };
    expect(insecureBody.error.code).toBe('HTTPS_REQUIRED');

    const unknownReq = new Request('https://edge-license-gateway.example.workers.dev/api/v1/unknown', {
      method: 'GET',
    });
    const unknownRes = await handleGatewayRequest(unknownReq, baseEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => {},
    });
    expect(unknownRes.status).toBe(404);
    const unknownBody = (await unknownRes.json()) as { error: { code: string } };
    expect(unknownBody.error.code).toBe('ROUTE_NOT_FOUND');
  });
});

describe('Phase 1.7.0 Cloudflare Gateway — Method, CORS, Content-Type, JSON & Payload Validation', () => {
  it('enforces strict HTTP methods on /health, /version, and /api/v1/request', async () => {
    const resHealth = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/health', { method: 'POST' }),
      baseEnv(),
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(resHealth.status).toBe(405);
    expect(resHealth.headers.get('Allow')).toBe('GET');

    const resVersion = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/version', { method: 'DELETE' }),
      baseEnv(),
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(resVersion.status).toBe(405);
    expect(resVersion.headers.get('Allow')).toBe('GET');

    const resRequest = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/api/v1/request', { method: 'GET' }),
      baseEnv(),
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(resRequest.status).toBe(405);
    expect(resRequest.headers.get('Allow')).toBe('POST');
  });

  it('enforces explicit CORS allowlist and forbids wildcard origins', async () => {
    // Disallowed origin is rejected with 403
    const denied = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/health', {
        method: 'GET',
        headers: { Origin: 'https://evil.example.com' },
      }),
      baseEnv({ ALLOWED_ORIGINS: '*,https://app.edge-license.example' }),
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(denied.status).toBe(403);
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // Allowed origin receives exact origin echo (never "*") on OPTIONS preflight
    const allowedPreflight = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/api/v1/request', {
        method: 'OPTIONS',
        headers: { Origin: 'https://app.edge-license.example' },
      }),
      baseEnv({ ALLOWED_ORIGINS: '*,https://app.edge-license.example' }),
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://app.edge-license.example'
    );
  });

  it('rejects non-JSON Content-Type and invalid JSON bodies', async () => {
    const wrongCt = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/api/v1/request', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: 'hello',
      }),
      baseEnv(),
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(wrongCt.status).toBe(415);
    const wrongCtBody = (await wrongCt.json()) as { error: { code: string } };
    expect(wrongCtBody.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');

    const badJson = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/api/v1/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"action": "ping",',
      }),
      baseEnv(),
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(badJson.status).toBe(400);
    const badJsonBody = (await badJson.json()) as { error: { code: string } };
    expect(badJsonBody.error.code).toBe('INVALID_JSON');

    const arrayJson = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/api/v1/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '["not-an-object"]',
      }),
      baseEnv(),
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(arrayJson.status).toBe(400);
    const arrayJsonBody = (await arrayJson.json()) as { error: { code: string } };
    expect(arrayJsonBody.error.code).toBe('INVALID_JSON');
  });

  it('rejects oversized payloads via both Content-Length and streaming body enforcement', async () => {
    const env = baseEnv({ MAX_PAYLOAD_BYTES: '1024' });
    const hugeBody = JSON.stringify({
      action: 'ping',
      deviceId: 'android-dev-0001',
      clientVersion: '1.0.0',
      payload: { pad: 'x'.repeat(2048) },
    });

    // 1. Explicit Content-Length header
    const resHeaderCap = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/api/v1/request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(hugeBody.length),
        },
        body: hugeBody,
      }),
      env,
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(resHeaderCap.status).toBe(413);
    expect(((await resHeaderCap.json()) as { error: { code: string } }).error.code).toBe(
      'PAYLOAD_TOO_LARGE'
    );

    // 2. Chunked stream without Content-Length header
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder();
        controller.enqueue(enc.encode(hugeBody.slice(0, 600)));
        controller.enqueue(enc.encode(hugeBody.slice(600)));
        controller.close();
      },
    });
    const resStreamCap = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/api/v1/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: stream,
        // @ts-expect-error Node fetch requires duplex for ReadableStream bodies
        duplex: 'half',
      }),
      env,
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(resStreamCap.status).toBe(413);
    expect(((await resStreamCap.json()) as { error: { code: string } }).error.code).toBe(
      'PAYLOAD_TOO_LARGE'
    );
  });

  it('rejects malformed request bodies and out-of-window timestamps', async () => {
    const badSchema = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/api/v1/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'activate_free_lifetime',
          deviceId: 'android-dev-0001',
          clientVersion: '1.0.0',
        }),
      }),
      baseEnv(),
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(badSchema.status).toBe(400);
    expect(((await badSchema.json()) as { error: { code: string } }).error.code).toBe(
      'MALFORMED_REQUEST'
    );

    const staleTimestamp = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/api/v1/request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Request-Timestamp': String(BASE_NOW_SEC - 300),
        },
        body: JSON.stringify({
          action: 'ping',
          deviceId: 'android-dev-0001',
          clientVersion: '1.0.0',
        }),
      }),
      baseEnv(),
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(staleTimestamp.status).toBe(400);
    expect(((await staleTimestamp.json()) as { error: { code: string } }).error.code).toBe(
      'INVALID_TIMESTAMP'
    );
  });
});

describe('Phase 1.7.0 Cloudflare Gateway — Authentication, Rate Limiting, Logging & Error Handling', () => {
  it('rejects requests missing device public-key authentication headers', async () => {
    const req = new Request('https://edge-license-gateway.example.workers.dev/api/v1/request', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Request-Timestamp': String(BASE_NOW_SEC),
      },
      body: JSON.stringify({
        action: 'ping',
        deviceId: 'android-dev-0001',
        clientVersion: '1.0.0',
      }),
    });

    const res = await handleGatewayRequest(req, baseEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => {},
    });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'MISSING_AUTHENTICATION'
    );
  });

  it('rejects tampered payloads / invalid ECDSA P-256 signatures', async () => {
    const signed = await createSignedGatewayRequest({
      bodyObj: {
        action: 'license_status',
        deviceId: 'android-dev-0001',
        clientVersion: '1.0.0',
      },
    });

    // Tamper with body after signing
    const tampered = new Request(signed.request.url, {
      method: 'POST',
      headers: signed.request.headers,
      body: JSON.stringify({
        action: 'ping',
        deviceId: 'android-dev-0001',
        clientVersion: '1.0.0',
      }),
    });

    const res = await handleGatewayRequest(tampered, baseEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => {},
    });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'INVALID_AUTHENTICATION'
    );
  });

  it('[REAL CONNECTIVITY STATUS] valid ECDSA P-256 request returns 503 TELEGRAM_BACKEND_UNVERIFIED and never fakes activation', async () => {
    const logs: SafeLogEntry[] = [];
    const { request, signatureB64, publicKeySpkiB64 } = await createSignedGatewayRequest({
      bodyObj: {
        action: 'license_status',
        deviceId: 'android-dev-0001',
        clientVersion: '1.0.0',
      },
    });

    const res = await handleGatewayRequest(request, baseEnv(), {
      now: () => BASE_NOW_MS,
      logSink: (entry) => logs.push(entry),
    });

    expect(res.status).toBe(503);
    const body = (await res.json()) as {
      ok: boolean;
      error: { code: string; details: Record<string, unknown> };
    };
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('TELEGRAM_BACKEND_UNVERIFIED');
    expect(body.error.details.backendConnectivity).toBe('unverified');
    expect(body.error.details.commercialOperationsEnabled).toBe(false);
    expect(body.error.details.deviceSignatureVerified).toBe(true);
    expect(body.error.details.deviceRegistryVerified).toBe(false);

    // Safe logging check: ensure signatures and keys never appear in structured logs
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain(signatureB64);
    expect(serializedLogs).not.toContain(publicKeySpkiB64);
    expect(serializedLogs).not.toContain('android-dev-0001');
  });

  it('[MOCK CONNECTIVITY ONLY] explicitly mocked Telegram bridge verifies gateway forwarding envelope separately from real Telegram connectivity', async () => {
    const mockBridge: TelegramBackendBridge = {
      mode: 'mock',
      async forward({ auth, body }) {
        return {
          connected: true,
          mode: 'mock',
          statusCode: 200,
          code: 'OK',
          message: 'Mock transport echo only (not real Telegram connectivity).',
          data: {
            mockOnly: true,
            echoedAction: body.action,
            verifiedDeviceId: auth.deviceId,
          },
        };
      },
    };

    const { request } = await createSignedGatewayRequest({
      bodyObj: {
        action: 'ping',
        deviceId: 'android-dev-mock1',
        clientVersion: '1.0.0',
      },
    });

    const res = await handleGatewayRequest(request, baseEnv(), {
      now: () => BASE_NOW_MS,
      backendBridge: mockBridge,
      logSink: () => {},
    });

    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; mode: string; data: Record<string, unknown> };
    expect(data.ok).toBe(true);
    expect(data.mode).toBe('mock');
    expect(data.data.mockOnly).toBe(true);
    expect(data.data.echoedAction).toBe('ping');
  });

  it('enforces isolate-scoped rate limiting with 429 and Retry-After', async () => {
    const env = baseEnv({ RATE_LIMIT_MAX_REQUESTS: '2', RATE_LIMIT_WINDOW_SECONDS: '60' });

    const r1 = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/health', {
        headers: { 'CF-Connecting-IP': '198.51.100.77' },
      }),
      env,
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    const r2 = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/health', {
        headers: { 'CF-Connecting-IP': '198.51.100.77' },
      }),
      env,
      { now: () => BASE_NOW_MS + 100, logSink: () => {} }
    );
    const r3 = await handleGatewayRequest(
      new Request('https://edge-license-gateway.example.workers.dev/health', {
        headers: { 'CF-Connecting-IP': '198.51.100.77' },
      }),
      env,
      { now: () => BASE_NOW_MS + 200, logSink: () => {} }
    );

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(Number(r3.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect(((await r3.json()) as { error: { code: string } }).error.code).toBe(
      'RATE_LIMIT_EXCEEDED'
    );
  });

  it('catches unexpected internal errors and returns structured 500 without stack traces', async () => {
    const throwingBridge: TelegramBackendBridge = {
      mode: 'mock',
      async forward() {
        throw new Error('SENSITIVE_INTERNAL_STACK_DETAIL_DO_NOT_LEAK');
      },
    };

    const { request } = await createSignedGatewayRequest({
      bodyObj: {
        action: 'ping',
        deviceId: 'android-dev-err01',
        clientVersion: '1.0.0',
      },
    });

    const res = await handleGatewayRequest(request, baseEnv(), {
      now: () => BASE_NOW_MS,
      backendBridge: throwingBridge,
      logSink: () => {},
    });

    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('SENSITIVE_INTERNAL_STACK_DETAIL');
    const parsed = JSON.parse(text) as { ok: boolean; error: { code: string }; requestId: string };
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(parsed.requestId).toBeTruthy();
  });
});

describe('Phase 1.7.0 Architectural Compliance & Secret Leakage Scan', () => {
  const gatewayRoot = path.resolve(import.meta.dirname, '..');

  function collectFiles(dir: string): string[] {
    const results: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.wrangler') {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...collectFiles(fullPath));
      } else {
        results.push(fullPath);
      }
    }
    return results;
  }

  it('contains ZERO Cloudflare D1, R2, KV, or Durable Objects bindings in wrangler.toml', () => {
    const wranglerContent = fs.readFileSync(path.join(gatewayRoot, 'wrangler.toml'), 'utf8');
    expect(wranglerContent).not.toMatch(/\bd1_databases\b/i);
    expect(wranglerContent).not.toMatch(/\br2_buckets\b/i);
    expect(wranglerContent).not.toMatch(/\bkv_namespaces\b/i);
    expect(wranglerContent).not.toMatch(/\bdurable_objects\b/i);
    expect(wranglerContent).not.toMatch(/\baccount_id\s*=/i);
  });

  it('contains ZERO leaked Cloudflare API tokens, private keys, or credentials across cloudflare-gateway/', () => {
    const files = collectFiles(gatewayRoot);
    const secretPatterns = [
      /cfut_[A-Za-z0-9_-]{20,}/,
      /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
      /ghp_[A-Za-z0-9]{20,}/,
      /github_pat_[A-Za-z0-9_]{20,}/,
      /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/,
      /account_id\s*=\s*["'][a-f0-9]{32}["']/i,
    ];

    for (const file of files) {
      if (file.endsWith('gateway.test.ts')) continue;
      const content = fs.readFileSync(file, 'utf8');
      for (const pattern of secretPatterns) {
        expect(content, `Secret pattern ${pattern} matched in ${file}`).not.toMatch(pattern);
      }
    }
  });
});
