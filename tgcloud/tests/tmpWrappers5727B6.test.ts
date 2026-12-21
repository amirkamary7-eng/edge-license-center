import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as p1Mod from '../lib/probes/probeP1CryptoDigest.js';
import * as p2Mod from '../lib/probes/probeP2CryptoRandom.js';
import * as p5Mod from '../lib/probes/probeP5AbortController.js';
import tmpNonStorageP1Digest from '../tasks/tmpNonStorageP1Digest.js';
import tmpNonStorageP2Random from '../tasks/tmpNonStorageP2Random.js';
import tmpNonStorageP5Abort from '../tasks/tmpNonStorageP5Abort.js';
import { FORBIDDEN_PRODUCTION_TABLES } from '../lib/probes/stagingGuard.js';

const WRAPPER_FILES = {
  P1: path.resolve(import.meta.dirname, '../tasks/tmpNonStorageP1Digest.js'),
  P2: path.resolve(import.meta.dirname, '../tasks/tmpNonStorageP2Random.js'),
  P5: path.resolve(import.meta.dirname, '../tasks/tmpNonStorageP5Abort.js'),
} as const;

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /Bearer\s+[A-Za-z0-9._~+/-]+=*/i,
  /\b\d{8,12}:[A-Za-z0-9_-]{20,}\b/,
  /\bapp\d+:[A-Za-z0-9._-]{8,}\b/i,
  /\bgithub_pat_[A-Za-z0-9_]+\b/,
  /\bgh[pousr]_[A-Za-z0-9]+\b/,
  /\btgc_[A-Za-z0-9_-]+\b/,
  /\b[0-9a-f]{64}\b/i,
];

function createHostileCtx() {
  let accessCount = 0;
  const ctx = new Proxy(
    {},
    {
      get() {
        accessCount += 1;
        throw new Error('CTX_MUST_NOT_BE_READ');
      },
      has() {
        accessCount += 1;
        throw new Error('CTX_MUST_NOT_BE_CHECKED');
      },
      ownKeys() {
        accessCount += 1;
        throw new Error('CTX_MUST_NOT_BE_ENUMERATED');
      },
      getOwnPropertyDescriptor() {
        accessCount += 1;
        throw new Error('CTX_MUST_NOT_BE_INSPECTED');
      },
    }
  );
  return { ctx, getAccessCount: () => accessCount };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 57.2.7B.6 — Temporary Runnable Task Wrappers (P1, P2, P5)', () => {
  it('accepts valid empty inputs (undefined, {}, null-prototype {}) and ignores hostile ctx completely', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('UNEXPECTED_FETCH');
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const hostile = createHostileCtx();
    const validInputs = [undefined, {}, Object.create(null)];

    for (const inp of validInputs) {
      const r1 = await tmpNonStorageP1Digest(inp, hostile.ctx as unknown as undefined);
      const r2 = await tmpNonStorageP2Random(inp, hostile.ctx as unknown as undefined);
      const r5 = await tmpNonStorageP5Abort(inp, hostile.ctx as unknown as undefined);

      expect(r1).toMatchObject({ probe: 'P1', passed: true, status: 'PASS', errorCode: null });
      expect(r2).toMatchObject({
        probe: 'P2',
        passed: true,
        status: 'PASS',
        errorCode: null,
        statisticalSecurityProven: false,
      });
      expect(r5).toMatchObject({
        probe: 'P5',
        passed: true,
        status: 'PASS',
        errorCode: null,
        timeoutGuaranteed: false,
      });

      for (const out of [r1, r2, r5]) {
        const json = JSON.stringify(out);
        for (const re of SECRET_PATTERNS) {
          expect(json).not.toMatch(re);
        }
      }
    }

    expect(hostile.getAccessCount()).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
  });

  it('rejects invalid inputs (incl. non-enumerable & symbol keys and module selectors) WITHOUT calling Probe', async () => {
    const p1Spy = vi.spyOn(p1Mod, 'runProbeP1CryptoDigest');
    const p2Spy = vi.spyOn(p2Mod, 'runProbeP2CryptoRandom');
    const p5Spy = vi.spyOn(p5Mod, 'runProbeP5AbortController');

    const withHiddenKey = {};
    Object.defineProperty(withHiddenKey, 'hidden', { value: 'secret_val', enumerable: false });
    const withSymbolKey = { [Symbol('probe')]: 'P5' };

    const invalidInputs: unknown[] = [
      null,
      'P1',
      42,
      true,
      [],
      new Date(),
      { probe: 'P5' },
      { module: '../schema.js' },
      { token: 'do_not_echo_999' },
      withHiddenKey,
      withSymbolKey,
    ];

    const hostile = createHostileCtx();
    for (const bad of invalidInputs) {
      const r1 = await tmpNonStorageP1Digest(bad as Record<string, unknown>, hostile.ctx as unknown as undefined);
      const r2 = await tmpNonStorageP2Random(bad as Record<string, unknown>, hostile.ctx as unknown as undefined);
      const r5 = await tmpNonStorageP5Abort(bad as Record<string, unknown>, hostile.ctx as unknown as undefined);

      expect(r1).toEqual({
        probe: 'P1',
        kind: 'non_storage_crypto_digest',
        passed: false,
        status: 'FAIL',
        errorCode: 'INVALID_WRAPPER_INPUT',
      });
      expect(r2).toEqual({
        probe: 'P2',
        kind: 'non_storage_crypto_random',
        passed: false,
        status: 'FAIL',
        errorCode: 'INVALID_WRAPPER_INPUT',
      });
      expect(r5).toEqual({
        probe: 'P5',
        kind: 'non_storage_abort_controller',
        passed: false,
        status: 'FAIL',
        errorCode: 'INVALID_WRAPPER_INPUT',
      });
    }

    expect(p1Spy).not.toHaveBeenCalled();
    expect(p2Spy).not.toHaveBeenCalled();
    expect(p5Spy).not.toHaveBeenCalled();
    expect(hostile.getAccessCount()).toBe(0);
  });

  it('converts unexpected thrown Probe errors to fixed non-sensitive WRAPPER_EXECUTION_ERROR', async () => {
    const secretErr = new Error(
      'Bearer secret_xyz 123456789:AABBCCDDEEFFGGHHIIJJKKLLMMNNOOPPQQR app99999:tok'
    );
    vi.spyOn(p1Mod, 'runProbeP1CryptoDigest').mockRejectedValueOnce(secretErr);
    vi.spyOn(p2Mod, 'runProbeP2CryptoRandom').mockRejectedValueOnce(secretErr);
    vi.spyOn(p5Mod, 'runProbeP5AbortController').mockRejectedValueOnce(secretErr);

    const r1 = await tmpNonStorageP1Digest({});
    const r2 = await tmpNonStorageP2Random({});
    const r5 = await tmpNonStorageP5Abort({});

    expect(r1).toEqual({
      probe: 'P1',
      kind: 'non_storage_crypto_digest',
      passed: false,
      status: 'FAIL',
      errorCode: 'WRAPPER_EXECUTION_ERROR',
    });
    expect(r2).toEqual({
      probe: 'P2',
      kind: 'non_storage_crypto_random',
      passed: false,
      status: 'FAIL',
      errorCode: 'WRAPPER_EXECUTION_ERROR',
    });
    expect(r5).toEqual({
      probe: 'P5',
      kind: 'non_storage_abort_controller',
      passed: false,
      status: 'FAIL',
      errorCode: 'WRAPPER_EXECUTION_ERROR',
    });

    for (const out of [r1, r2, r5]) {
      const json = JSON.stringify(out);
      expect(json).not.toContain('secret_xyz');
      expect(json).not.toContain('app99999:tok');
    }
  });

  it('static audit verifies single allowed import and zero SDK/DB/KV/Network/Tasks/Console references', () => {
    const expectedImports: Record<keyof typeof WRAPPER_FILES, string> = {
      P1: "import { runProbeP1CryptoDigest } from '../lib/probes/probeP1CryptoDigest.js';",
      P2: "import { runProbeP2CryptoRandom } from '../lib/probes/probeP2CryptoRandom.js';",
      P5: "import { runProbeP5AbortController } from '../lib/probes/probeP5AbortController.js';",
    };

    const forbiddenPatterns = [
      /\brequire\s*\(/,
      /from\s+['"]sdk/,
      /\bschema\.js\b/,
      /\bstagingGuard\b/,
      /\bownerConfig\b/,
      /\bcommercialConfig\b/,
      /\btrialCrypto\b/,
      /\bwalletOwnershipGate\b/,
      /\bkv\b/,
      /\bdb\b/,
      /\bfetch\s*\(/,
      /\bWebSocket\b/,
      /\btasks\b/,
      /\bschedules?\b/i,
      /\bsetTimeout\b/,
      /\bsetInterval\b/,
      /\bconsole\./,
      /\bprocess\.env\b/,
      /\bsecrets:/,
      /\bconfig:/,
    ];

    for (const [label, filePath] of Object.entries(WRAPPER_FILES) as Array<
      [keyof typeof WRAPPER_FILES, string]
    >) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const codeOnly = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');

      const importLines = codeOnly
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('import '));
      expect(importLines).toEqual([expectedImports[label]]);

      for (const re of forbiddenPatterns) {
        expect(codeOnly, `${label} matched forbidden pattern ${re}`).not.toMatch(re);
      }

      for (const tbl of FORBIDDEN_PRODUCTION_TABLES) {
        const re = new RegExp(`\\b${tbl}\\b`, 'i');
        expect(codeOnly, `${label} referenced forbidden table ${tbl}`).not.toMatch(re);
      }

      expect(codeOnly).not.toMatch(/\b_ctx\s*\./);
      expect(codeOnly).toMatch(/export\s+default\s+async\s+function/);
    }
  });
});
