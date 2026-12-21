import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import probeP1CryptoDigest, {
  runProbeP1CryptoDigest,
} from '../lib/probes/probeP1CryptoDigest.js';
import probeP2CryptoRandom, {
  runProbeP2CryptoRandom,
} from '../lib/probes/probeP2CryptoRandom.js';
import probeP5AbortController, {
  runProbeP5AbortController,
} from '../lib/probes/probeP5AbortController.js';
import { FORBIDDEN_PRODUCTION_TABLES } from '../lib/probes/stagingGuard.js';

const PROBE_FILES = {
  P1: path.resolve(import.meta.dirname, '../lib/probes/probeP1CryptoDigest.js'),
  P2: path.resolve(import.meta.dirname, '../lib/probes/probeP2CryptoRandom.js'),
  P5: path.resolve(import.meta.dirname, '../lib/probes/probeP5AbortController.js'),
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 57.2.7B.4 — Pure Non-Storage Cloud Runtime Probes (P1, P2, P5)', () => {
  it('1 & 2. P1 runs in Node WebCrypto and matches NIST FIPS 180-4 SHA-256("abc")', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('UNEXPECTED_FETCH');
    });

    const resultNamed = await runProbeP1CryptoDigest({});
    const resultDefault = await probeP1CryptoDigest();

    expect(resultNamed).toEqual(resultDefault);
    expect(resultNamed).toMatchObject({
      probe: 'P1',
      kind: 'non_storage_crypto_digest',
      algorithm: 'SHA-256',
      inputVector: 'abc',
      inputByteLength: 3,
      digestAvailable: true,
      outputByteLength: 32,
      expectedByteLength: 32,
      digestMatchesReference: true,
      passed: true,
      status: 'PASS',
      errorCode: null,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('1 & 3. P2 verifies getRandomValues length/type without exposing any random bytes or claiming statistical proof', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('UNEXPECTED_FETCH');
    });
    const capturedSamples: Uint8Array[] = [];
    const origGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
    const randomSpy = vi
      .spyOn(globalThis.crypto, 'getRandomValues')
      .mockImplementation((arr) => {
        const out = origGetRandomValues(arr);
        if (out instanceof Uint8Array) {
          capturedSamples.push(new Uint8Array(out));
        }
        return out;
      });

    const resultNamed = await runProbeP2CryptoRandom({});
    const resultDefault = await probeP2CryptoRandom();

    expect(randomSpy).toHaveBeenCalledTimes(4);
    expect(resultNamed).toMatchObject({
      probe: 'P2',
      kind: 'non_storage_crypto_random',
      apiAvailable: true,
      sampleByteLength: 32,
      sampleCount: 2,
      returnsUint8Array: true,
      sampleALengthValid: true,
      sampleBLengthValid: true,
      anySampleAllZero: false,
      samplesDiffer: true,
      statisticalSecurityProven: false,
      passed: true,
      status: 'PASS',
      errorCode: null,
    });
    expect(resultDefault.passed).toBe(true);

    // Confirm zero captured random bytes (hex or base64 prefix) appear in returned output
    const serialized = JSON.stringify(resultNamed);
    for (const sample of capturedSamples) {
      const hex = Array.from(sample, (b) => b.toString(16).padStart(2, '0')).join('');
      const b64 = Buffer.from(sample).toString('base64');
      expect(serialized).not.toContain(hex);
      expect(serialized).not.toContain(hex.slice(0, 16));
      expect(serialized).not.toContain(b64.slice(0, 16));
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('1 & 4. P5 verifies local AbortController/AbortSignal lifecycle with zero timers or network calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('UNEXPECTED_FETCH');
    });
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');

    const resultNamed = await runProbeP5AbortController({});
    const resultDefault = await probeP5AbortController();

    expect(resultNamed).toEqual(resultDefault);
    expect(resultNamed).toMatchObject({
      probe: 'P5',
      kind: 'non_storage_abort_controller',
      controllerAvailable: true,
      signalAvailable: true,
      signalInstanceValid: true,
      initialAbortedFalse: true,
      listenerApisAvailable: true,
      listenerInvokedOnce: true,
      eventTypeMatched: true,
      eventTargetMatched: true,
      abortedInsideListener: true,
      abortedAfterAbort: true,
      reasonSupported: true,
      reasonMatched: true,
      secondAbortIgnored: true,
      timeoutGuaranteed: false,
      passed: true,
      status: 'PASS',
      errorCode: null,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
  });

  it('5 & 6. Static audit proves zero imports and zero DB/KV/Network/Tasks/Timer/Schema references in all 3 files', () => {
    const forbiddenPatterns = [
      /\bimport\b/,
      /\brequire\s*\(/,
      /\bfrom\s+['"]sdk/,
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
      /\bsecrets:/,
      /\bconfig:/,
      /\bprocess\.env\b/,
      /\bAbortSignal\.timeout\s*\(/,
    ];

    for (const [label, filePath] of Object.entries(PROBE_FILES)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const codeOnly = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');

      for (const pattern of forbiddenPatterns) {
        expect(codeOnly, `${label} matched forbidden pattern ${pattern}`).not.toMatch(pattern);
      }

      for (const tableName of FORBIDDEN_PRODUCTION_TABLES) {
        const re = new RegExp(`\\b${tableName}\\b`, 'i');
        expect(codeOnly, `${label} referenced forbidden table ${tableName}`).not.toMatch(re);
      }

      // Must expose default export for entrypoint compatibility
      expect(codeOnly).toMatch(/export\s+default\s+async\s+function/);
    }
  });

  it('7. Invalid or unexpected inputs fail closed with zero side effects', async () => {
    const digestSpy = vi.spyOn(globalThis.crypto.subtle, 'digest');
    const randomSpy = vi.spyOn(globalThis.crypto, 'getRandomValues');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const badInputs: unknown[] = [
      null,
      'abc',
      123,
      [],
      { byteLength: 999999 },
      { secret: 'do_not_echo_token_123' },
      { action: 'drop_table' },
    ];

    for (const bad of badInputs) {
      const r1 = await runProbeP1CryptoDigest(bad as Record<string, unknown>);
      const r2 = await runProbeP2CryptoRandom(bad as Record<string, unknown>);
      const r5 = await runProbeP5AbortController(bad as Record<string, unknown>);

      expect(r1.passed).toBe(false);
      expect(r1.status).toBe('FAIL');
      expect(r1.errorCode).toBe('INVALID_INPUT');
      expect(JSON.stringify(r1)).not.toContain('do_not_echo_token_123');

      expect(r2.passed).toBe(false);
      expect(r2.status).toBe('FAIL');
      expect(r2.errorCode).toBe('INVALID_INPUT');
      expect(JSON.stringify(r2)).not.toContain('do_not_echo_token_123');

      expect(r5.passed).toBe(false);
      expect(r5.status).toBe('FAIL');
      expect(r5.errorCode).toBe('INVALID_INPUT');
      expect(JSON.stringify(r5)).not.toContain('do_not_echo_token_123');
    }

    expect(digestSpy).not.toHaveBeenCalled();
    expect(randomSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('8. Probe outputs contain zero secrets, tokens, or raw error stacks even on runtime failure', async () => {
    const secretMsg =
      'Bearer topsecret_123456 123456789:AABBCCDDEEFFGGHHIIJJKKLLMMNNOOPPQQR app12345:secret_val';
    const normalOutputs = [
      await runProbeP1CryptoDigest({}),
      await runProbeP2CryptoRandom({}),
      await runProbeP5AbortController({}),
    ];

    for (const out of normalOutputs) {
      const json = JSON.stringify(out);
      for (const re of SECRET_PATTERNS) {
        expect(json, `Output matched secret pattern ${re}`).not.toMatch(re);
      }
    }

    // Failure path must sanitize error message completely (never emit err.message)
    vi.spyOn(globalThis.crypto.subtle, 'digest').mockRejectedValueOnce(new Error(secretMsg));
    const p1Fail = await runProbeP1CryptoDigest({});
    expect(p1Fail.passed).toBe(false);
    expect(p1Fail.errorCode).toBe('CRYPTO_SUBTLE_DIGEST_ERROR');
    expect(JSON.stringify(p1Fail)).not.toContain('topsecret_123456');
    expect(JSON.stringify(p1Fail)).not.toContain('app12345:secret_val');

    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementationOnce(() => {
      throw new Error(secretMsg);
    });
    const p2Fail = await runProbeP2CryptoRandom({});
    expect(p2Fail.passed).toBe(false);
    expect(p2Fail.errorCode).toBe('CRYPTO_GET_RANDOM_VALUES_ERROR');
    expect(JSON.stringify(p2Fail)).not.toContain('topsecret_123456');
    expect(JSON.stringify(p2Fail)).not.toContain('app12345:secret_val');
  });

  it('handles P1 digest mismatch and P2 zero/equal buffer failures cleanly without leaking bytes', async () => {
    vi.spyOn(globalThis.crypto.subtle, 'digest').mockResolvedValueOnce(new Uint8Array(32).buffer);
    const mismatch = await runProbeP1CryptoDigest({});
    expect(mismatch.passed).toBe(false);
    expect(mismatch.errorCode).toBe('DIGEST_MISMATCH');

    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((arr) => {
      if (arr instanceof Uint8Array) arr.fill(0x55);
      return arr;
    });
    const equalSamples = await runProbeP2CryptoRandom({});
    expect(equalSamples.passed).toBe(false);
    expect(equalSamples.samplesDiffer).toBe(false);
    expect(JSON.stringify(equalSamples)).not.toContain('55555555');
  });
});
