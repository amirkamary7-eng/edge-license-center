import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseEnvironment, resolveGatewayConfig } from '../src/config';
import { handleGatewayRequest } from '../src/index';
import { resetIsolateRateLimiter } from '../src/rateLimit';
import { resetIsolateReplayGuard } from '../src/replayGuard';
import type { WorkerEnv } from '../src/types';

const BASE_NOW_MS = 1_765_320_000_000;

function stagingEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    SERVICE_NAME: 'edge-license-gateway-staging',
    SERVICE_VERSION: '1.7.0',
    GATEWAY_PHASE: '1.7.0',
    ENVIRONMENT: 'staging',
    ALLOWED_ORIGINS: 'https://staging.edge-license.example.com',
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

beforeEach(() => {
  resetIsolateRateLimiter();
  resetIsolateReplayGuard();
});

describe('Phase 1.8.5.1.44 P0-C — Cloudflare Gateway Staging Environment Hardening', () => {
  it('parses staging distinctly without falling back to production and preserves development/production', () => {
    expect(parseEnvironment('staging')).toBe('staging');
    expect(parseEnvironment('  STAGING  ')).toBe('staging');
    expect(parseEnvironment('development')).toBe('development');
    expect(parseEnvironment('production')).toBe('production');
    expect(parseEnvironment('test')).toBe('test');
    expect(parseEnvironment(undefined)).toBe('production');
    expect(parseEnvironment('unknown-env')).toBe('production');
  });

  it('never enables ALLOW_INSECURE_LOCAL_HTTP in staging even if misconfigured, and rejects http:// origins', () => {
    const config = resolveGatewayConfig(
      stagingEnv({
        ALLOW_INSECURE_LOCAL_HTTP: 'true',
        ALLOWED_ORIGINS:
          'http://staging.edge-license.example.com,https://staging.edge-license.example.com,*',
      })
    );

    expect(config.environment).toBe('staging');
    expect(config.allowInsecureLocalHttp).toBe(false);
    expect(config.commercialOperationsEnabled).toBe(false);
    expect(config.telegramConnectivityStatus).toBe('unverified');
    expect(config.allowedOrigins).toEqual(['https://staging.edge-license.example.com']);
  });

  it('enforces HTTPS transport and strict HTTPS CORS origins in staging', async () => {
    const httpReq = new Request('http://localhost/health', { method: 'GET' });
    const httpRes = await handleGatewayRequest(
      httpReq,
      stagingEnv({ ALLOW_INSECURE_LOCAL_HTTP: 'true' }),
      { now: () => BASE_NOW_MS, logSink: () => {} }
    );
    expect(httpRes.status).toBe(400);
    expect(((await httpRes.json()) as { error: { code: string } }).error.code).toBe(
      'HTTPS_REQUIRED'
    );

    const badOriginReq = new Request('https://edge-license-gateway-staging.example.workers.dev/version', {
      method: 'GET',
      headers: { Origin: 'http://staging.edge-license.example.com' },
    });
    const badOriginRes = await handleGatewayRequest(badOriginReq, stagingEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => {},
    });
    expect(badOriginRes.status).toBe(403);
    expect(((await badOriginRes.json()) as { error: { code: string } }).error.code).toBe(
      'CORS_ORIGIN_DENIED'
    );

    const okReq = new Request('https://edge-license-gateway-staging.example.workers.dev/version', {
      method: 'GET',
      headers: { Origin: 'https://staging.edge-license.example.com' },
    });
    const okRes = await handleGatewayRequest(okReq, stagingEnv(), {
      now: () => BASE_NOW_MS,
      logSink: () => {},
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://staging.edge-license.example.com'
    );
    const body = (await okRes.json()) as { environment: string; commercialOperationsEnabled: boolean };
    expect(body.environment).toBe('staging');
    expect(body.commercialOperationsEnabled).toBe(false);
  });

  it('defines isolated [env.staging] in wrangler.toml with zero storage bindings and intact dev/prod sections', () => {
    const wranglerPath = path.resolve(import.meta.dirname, '..', 'wrangler.toml');
    const content = fs.readFileSync(wranglerPath, 'utf8');

    expect(content).toContain('[env.staging]');
    expect(content).toContain('name = "edge-license-gateway-staging"');
    expect(content).toContain('[env.staging.vars]');
    expect(content).toContain('ENVIRONMENT = "staging"');
    expect(content).toContain('ALLOW_INSECURE_LOCAL_HTTP = "false"');
    expect(content).toContain('COMMERCIAL_OPERATIONS_ENABLED = "false"');
    expect(content).toContain('TELEGRAM_CONNECTIVITY_STATUS = "unverified"');

    // Preserve development and production sections
    expect(content).toContain('[env.development]');
    expect(content).toContain('name = "edge-license-gateway-dev"');
    expect(content).toContain('[env.production]');
    expect(content).toContain('name = "edge-license-gateway"');

    // Enforce zero storage bindings across the entire file
    expect(content).not.toMatch(/\b(d1_databases|r2_buckets|kv_namespaces|durable_objects)\b/i);
  });
});
