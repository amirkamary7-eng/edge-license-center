import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ADMIN_PROVISION_ENDPOINT,
  ServerlessProvisioningError,
  isTelegramServerlessAvailable,
  issueProvisioningChallenge,
  submitSecretProvisioning,
} from '../src/client/serverlessProvisioning';

describe('Phase 1.7.1 Step 1.2.7 — Mini App Owner Provisioning Client (serverlessProvisioning.ts)', () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
    vi.restoreAllMocks();
  });

  function installMockWindow(serverlessCall?: ReturnType<typeof vi.fn>) {
    const storageGetSpy = vi.fn();
    const storageSetSpy = vi.fn();
    const mockStorage = {
      getItem: storageGetSpy,
      setItem: storageSetSpy,
      removeItem: vi.fn(),
      clear: vi.fn(),
    };

    (globalThis as Record<string, unknown>).window = {
      localStorage: mockStorage,
      sessionStorage: mockStorage,
      Telegram: serverlessCall
        ? {
            WebApp: {
              Serverless: {
                call: serverlessCall,
              },
            },
          }
        : undefined,
    };

    return { storageGetSpy, storageSetSpy };
  }

  it('detects Telegram.WebApp.Serverless availability and fails cleanly when bridge is absent', async () => {
    installMockWindow(undefined);
    expect(isTelegramServerlessAvailable()).toBe(false);

    await expect(issueProvisioningChallenge()).rejects.toMatchObject({
      name: 'ServerlessProvisioningError',
      code: 'SERVERLESS_BRIDGE_UNAVAILABLE',
      reason: 'MISSING_TELEGRAM_WEBAPP_SERVERLESS',
    });
  });

  it('invokes adminProvisionSecrets with exact issueChallenge payload and returns non-sensitive status', async () => {
    const callSpy = vi.fn((endpoint, payload, cb) => {
      cb(null, {
        ok: true,
        action: 'issueChallenge',
        challenge: 'a'.repeat(64),
        expiresAt: '2026-12-10T21:30:00.000Z',
        ttlSeconds: 120,
        currentConfigStatus: {
          provisioned: false,
          configVersion: 0,
          activeHmacKids: [],
          trialRsaKeyId: null,
          updatedAt: null,
          updatedByTelegramId: null,
        },
      });
    });
    const { storageGetSpy, storageSetSpy } = installMockWindow(callSpy);

    expect(isTelegramServerlessAvailable()).toBe(true);
    const res = await issueProvisioningChallenge();

    expect(callSpy).toHaveBeenCalledTimes(1);
    expect(callSpy).toHaveBeenCalledWith(
      ADMIN_PROVISION_ENDPOINT,
      { action: 'issueChallenge' },
      expect.any(Function)
    );
    expect(res.ok).toBe(true);
    expect(res.challenge).toBe('a'.repeat(64));
    expect(res.currentConfigStatus.configVersion).toBe(0);
    expect(storageGetSpy).not.toHaveBeenCalled();
    expect(storageSetSpy).not.toHaveBeenCalled();
  });

  it('invokes adminProvisionSecrets with normalized provisionSecrets payload and never writes to browser storage', async () => {
    const callSpy = vi.fn((endpoint, payload, cb) => {
      cb(null, {
        ok: true,
        action: 'provisionSecrets',
        ownerTelegramId: '900000001',
        activeHmacKids: ['0', '1'],
        trialRsaKeyId: 'edge-trial-rsa-v1',
        configVersion: 1,
        updatedAt: '2026-12-10T21:31:00.000Z',
        cacheInvalidation: {
          sameIsolateCleared: true,
          crossIsolateMaxTtlMs: 60000,
          newHmacKidImmediateRefresh: true,
        },
      });
    });
    const { storageGetSpy, storageSetSpy } = installMockWindow(callSpy);

    const sampleHmac0 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const sampleHmac1 = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
    const samplePem = '-----BEGIN PRIVATE KEY-----\nTEST_ONLY_DUMMY_BODY\n-----END PRIVATE KEY-----';

    const res = await submitSecretProvisioning({
      challenge: `  ${'A'.repeat(64)}  `,
      expectedConfigVersion: 0,
      config: {
        handoffHmacKeys: { '0': sampleHmac0, '1': sampleHmac1 },
        trialRsaPrivateKeyPem: samplePem,
        trialRsaKeyId: '  edge-trial-rsa-v1  ',
      },
    });

    expect(callSpy).toHaveBeenCalledTimes(1);
    expect(callSpy).toHaveBeenCalledWith(
      'adminProvisionSecrets',
      {
        action: 'provisionSecrets',
        challenge: 'a'.repeat(64),
        expectedConfigVersion: 0,
        config: {
          handoffHmacKeys: { '0': sampleHmac0, '1': sampleHmac1 },
          trialRsaPrivateKeyPem: samplePem,
          trialRsaKeyId: 'edge-trial-rsa-v1',
        },
      },
      expect.any(Function)
    );
    expect(res.configVersion).toBe(1);
    expect(res.activeHmacKids).toEqual(['0', '1']);
    expect(storageGetSpy).not.toHaveBeenCalled();
    expect(storageSetSpy).not.toHaveBeenCalled();
  });

  it('sanitizes errors so secret-like hex strings or PEM blocks are never surfaced in thrown errors', async () => {
    const leakedHex = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const callSpy = vi
      .fn()
      .mockImplementationOnce((_endpoint, _payload, cb) => {
        cb({
          type: 'ENDPOINT_ERROR',
          message: `Invalid key ${leakedHex}`,
          parameters: {
            code: 'INVALID_HANDOFF_HMAC_CONFIG',
            reason: 'HANDOFF_KEY_MUST_BE_256_BITS',
          },
        });
      })
      .mockImplementationOnce((_endpoint, _payload, cb) => {
        cb({
          type: 'ENDPOINT_ERROR',
          message: 'Bad key -----BEGIN PRIVATE KEY----- SECRET_BODY',
          parameters: {
            code: 'INVALID_TRIAL_RSA_PRIVATE_KEY',
            reason: 'INVALID_PKCS8_PEM_HEADER',
          },
        });
      });

    installMockWindow(callSpy);

    let err1: unknown = null;
    try {
      await issueProvisioningChallenge();
    } catch (e) {
      err1 = e;
    }
    expect(err1).toBeInstanceOf(ServerlessProvisioningError);
    expect((err1 as ServerlessProvisioningError).code).toBe('INVALID_HANDOFF_HMAC_CONFIG');
    expect((err1 as ServerlessProvisioningError).reason).toBe('HANDOFF_KEY_MUST_BE_256_BITS');
    expect((err1 as ServerlessProvisioningError).message).not.toContain(leakedHex);

    let err2: unknown = null;
    try {
      await issueProvisioningChallenge();
    } catch (e) {
      err2 = e;
    }
    expect(err2).toBeInstanceOf(ServerlessProvisioningError);
    expect((err2 as ServerlessProvisioningError).code).toBe('INVALID_TRIAL_RSA_PRIVATE_KEY');
    expect((err2 as ServerlessProvisioningError).message).not.toContain('BEGIN PRIVATE KEY');
  });

  it('supports optional attestationEd25519PublicKeys in submitSecretProvisioning while leaving browser storage untouched', async () => {
    const callSpy = vi.fn((endpoint, payload, cb) => {
      cb(null, {
        ok: true,
        action: 'provisionSecrets',
        ownerTelegramId: '831704732',
        activeHmacKids: ['0'],
        trialRsaKeyId: 'edge-trial-rsa-v1',
        activeAttestationKids: ['edge-attest-ed25519-v1'],
        configVersion: 2,
        updatedAt: '2026-12-11T00:00:00.000Z',
        cacheInvalidation: {
          sameIsolateCleared: true,
          crossIsolateMaxTtlMs: 60000,
          newHmacKidImmediateRefresh: true,
        },
      });
    });
    const { storageGetSpy, storageSetSpy } = installMockWindow(callSpy);

    const sampleHmac0 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const sampleRsaPem = '-----BEGIN PRIVATE KEY-----\nTEST_ONLY_DUMMY_BODY\n-----END PRIVATE KEY-----';
    const sampleEdPub = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAAA\n-----END PUBLIC KEY-----';

    const res = await submitSecretProvisioning({
      challenge: 'b'.repeat(64),
      expectedConfigVersion: 1,
      config: {
        handoffHmacKeys: { '0': sampleHmac0 },
        trialRsaPrivateKeyPem: sampleRsaPem,
        trialRsaKeyId: 'edge-trial-rsa-v1',
        attestationEd25519PublicKeys: { ' edge-attest-ed25519-v1 ': ` ${sampleEdPub} ` },
      },
    });

    expect(callSpy).toHaveBeenCalledWith(
      'adminProvisionSecrets',
      {
        action: 'provisionSecrets',
        challenge: 'b'.repeat(64),
        expectedConfigVersion: 1,
        config: {
          handoffHmacKeys: { '0': sampleHmac0 },
          trialRsaPrivateKeyPem: sampleRsaPem,
          trialRsaKeyId: 'edge-trial-rsa-v1',
          attestationEd25519PublicKeys: { 'edge-attest-ed25519-v1': sampleEdPub },
        },
      },
      expect.any(Function)
    );
    expect(res.activeAttestationKids).toEqual(['edge-attest-ed25519-v1']);
    expect(storageGetSpy).not.toHaveBeenCalled();
    expect(storageSetSpy).not.toHaveBeenCalled();
  });
});
