/**
 * Phase BOT 1.4.B — Targeted Backend Policy, Wallet, Migration 005, Soft-Revoke & Gateway Auth Suite
 *
 * NOTICE: Written in Phase BOT 1.4.B. NOT EXECUTED during Phase BOT 1.4.B per owner Execution Gate.
 * Run manually only when test execution is explicitly authorized.
 */
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { createApiApp } from '../src/server/app';
import { loadEnv } from '../src/server/config/env';
import { openDatabase } from '../src/server/db/connection';
import { runMigrations } from '../src/server/db/migrator';
import { AdminOperationError, AdminService } from '../src/server/modules/admin/adminService';
import { LicenseError, LicenseService } from '../src/server/modules/license/licenseService';
import { PaymentError, PaymentService } from '../src/server/modules/payment/paymentService';
import {
  POLYGON_BRIDGED_USDCE_CONTRACT,
  verifyPolygonUsdcReceipt,
  type EvmTransactionReceipt,
} from '../src/server/modules/payment/polygonVerifier';
import { PlanRepository } from '../src/server/modules/plans/planRepository';
import { UserRepository } from '../src/server/modules/users/userRepository';
import { generateEphemeralRsaKeyPair } from '../src/server/security/rsaSigner';
import { createSignedTelegramInitData } from '../src/server/security/telegramAuth';
import {
  APPROVED_DESTINATION_WALLET_SETTING_KEY,
  FIXED_PLANS,
  PAYMENT_NETWORK,
  UNIVERSAL_MAX_DEVICES,
} from '../src/shared/constants';

const APPROVED_WALLET = '0xae723f7ef891c540fa21a3a2e297f9ac38a9b587';
const LEGACY_WALLET = '0xf5fdefb5b02be3b7e16df37859dca111526bcc05';
const SENDER_WALLET = '0x1111111111111111111111111111111111111111';
const SAMPLE_TX_HASH = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function padAddressTopic(address: string): string {
  return `0x${address.toLowerCase().replace(/^0x/, '').padStart(64, '0')}`;
}

function encodeUint256(amount: bigint): string {
  return `0x${amount.toString(16).padStart(64, '0')}`;
}

function makeReceipt(
  amountMicro: bigint,
  overrides?: {
    contract?: string;
    toWallet?: string;
    blockNumber?: string;
    txHash?: string;
    status?: string;
  }
): EvmTransactionReceipt {
  const contract = overrides?.contract ?? PAYMENT_NETWORK.usdcContractAddress;
  const toWallet = overrides?.toWallet ?? APPROVED_WALLET;
  return {
    transactionHash: overrides?.txHash ?? SAMPLE_TX_HASH,
    status: overrides?.status ?? '0x1',
    blockNumber: overrides?.blockNumber ?? '0x3b9aca0',
    from: SENDER_WALLET,
    to: contract,
    logs: [
      {
        address: contract,
        topics: [
          PAYMENT_NETWORK.erc20TransferTopic,
          padAddressTopic(SENDER_WALLET),
          padAddressTopic(toWallet),
        ],
        data: encodeUint256(amountMicro),
      },
    ],
  };
}

describe('Phase BOT 1.4.B — Wallet Alignment & Polygon Verifier Hardening', () => {
  it('aligns authoritative constants to approved wallet and universal max_devices = 1', () => {
    expect(PAYMENT_NETWORK.destinationWalletAddress.toLowerCase()).toBe(APPROVED_WALLET);
    expect(PAYMENT_NETWORK.destinationWalletAddress.toLowerCase()).not.toBe(LEGACY_WALLET);
    expect(PAYMENT_NETWORK.chainId).toBe(137);
    expect(PAYMENT_NETWORK.minConfirmations).toBe(30);
    expect(PAYMENT_NETWORK.orderExpiryMinutes).toBe(45);
    expect(APPROVED_DESTINATION_WALLET_SETTING_KEY).toBe('approved_payment_destination_wallet');
    expect(UNIVERSAL_MAX_DEVICES).toBe(1);
    for (const plan of FIXED_PLANS) {
      expect(plan.maxDevices).toBe(1);
    }
  });

  it('rejects missing chainId, wrong chainId, bridged USDC.e, missing wallet, downgraded confirmations, and amount mismatch', () => {
    const base = {
      txHash: SAMPLE_TX_HASH,
      receipt: makeReceipt(1_990_123n),
      latestBlockNumber: 62500040,
      expectedAmountUsdcMicro: 1_990_123,
      chainId: 137,
      expectedContract: PAYMENT_NETWORK.usdcContractAddress,
      expectedDestinationWallet: APPROVED_WALLET,
      minConfirmations: 30,
      requireExactAmount: true,
    };

    expect(verifyPolygonUsdcReceipt(base).valid).toBe(true);
    expect(verifyPolygonUsdcReceipt({ ...base, chainId: undefined }).reason).toBe('WRONG_CHAIN_ID');
    expect(verifyPolygonUsdcReceipt({ ...base, chainId: 1 }).reason).toBe('WRONG_CHAIN_ID');
    expect(
      verifyPolygonUsdcReceipt({ ...base, expectedContract: POLYGON_BRIDGED_USDCE_CONTRACT }).reason
    ).toBe('BRIDGED_USDC_REJECTED');
    expect(verifyPolygonUsdcReceipt({ ...base, expectedDestinationWallet: undefined }).reason).toBe(
      'INVALID_DESTINATION_WALLET'
    );
    expect(verifyPolygonUsdcReceipt({ ...base, minConfirmations: 12 }).reason).toBe(
      'INVALID_MIN_CONFIRMATIONS'
    );
    expect(
      verifyPolygonUsdcReceipt({ ...base, receipt: makeReceipt(1_990_122n) }).valid
    ).toBe(false);
    expect(
      verifyPolygonUsdcReceipt({ ...base, receipt: makeReceipt(1_990_124n) }).valid
    ).toBe(false);
    expect(
      verifyPolygonUsdcReceipt({
        ...base,
        receipt: makeReceipt(1_990_123n, { toWallet: LEGACY_WALLET }),
      }).reason
    ).toBe('NO_MATCHING_NATIVE_USDC_TRANSFER');
  });

  it('fails closed when approved_payment_destination_wallet conflicts with code constant', () => {
    // 1. After a single Migration 005 run, approved_payment_destination_wallet is locked as immutable
    const primaryDb = openDatabase(':memory:');
    try {
      runMigrations(primaryDb);
      const seeded = primaryDb
        .prepare('SELECT value, is_immutable FROM system_settings WHERE key = ?')
        .get(APPROVED_DESTINATION_WALLET_SETTING_KEY) as
        | { value: string; is_immutable: number }
        | undefined;
      expect(seeded?.value.toLowerCase()).toBe(APPROVED_WALLET);
      expect(seeded?.is_immutable).toBe(1);
      expect(() =>
        primaryDb
          .prepare('UPDATE system_settings SET value = ? WHERE key = ?')
          .run(LEGACY_WALLET, APPROVED_DESTINATION_WALLET_SETTING_KEY)
      ).toThrow(/IMMUTABLE_SYSTEM_SETTING/);
    } finally {
      primaryDb.close();
    }

    // 2. Simulate a pre-existing conflicting immutable setting without dropping/disabling any trigger
    //    or modifying any migration file (isolated :memory: DB with migrations 001-004 copied to tmpdir)
    const realMigrationsDir = path.resolve(process.cwd(), 'src/server/db/migrations');
    const tmpMigrationsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-mig001-004-'));
    const conflictDb = openDatabase(':memory:');
    try {
      for (const file of fs.readdirSync(realMigrationsDir).sort()) {
        if (file.endsWith('.sql') && !file.startsWith('005_')) {
          fs.copyFileSync(path.join(realMigrationsDir, file), path.join(tmpMigrationsDir, file));
        }
      }

      runMigrations(conflictDb, tmpMigrationsDir);
      const users = new UserRepository(conflictDb);
      const user = users.upsertFromTelegram({ telegramId: '880001', firstName: 'WalletTest' });

      conflictDb
        .prepare(
          `INSERT INTO system_settings (key, value, description, is_immutable, updated_by)
           VALUES (?, ?, 'conflict test', 1, 'test')`
        )
        .run(APPROVED_DESTINATION_WALLET_SETTING_KEY, LEGACY_WALLET);

      const payService = new PaymentService(conflictDb, { verificationMode: 'DRY_RUN' });
      let caught: unknown;
      try {
        payService.createOrder(user.id, 'EDGE_1M');
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(PaymentError);
      expect((caught as PaymentError).code).toBe('DESTINATION_WALLET_CONFLICT');

      // Migration 005 itself must also fail closed on the conflicting immutable wallet row
      expect(() => runMigrations(conflictDb)).toThrow(/CHECK constraint failed/i);
    } finally {
      conflictDb.close();
      fs.rmSync(tmpMigrationsDir, { recursive: true, force: true });
    }
  });

  it('submits TX strictly against order.destination_wallet without config fallback', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const users = new UserRepository(db);
      const user = users.upsertFromTelegram({ telegramId: '880002', firstName: 'OrderWallet' });
      const payService = new PaymentService(db, { verificationMode: 'DRY_RUN' });

      const order = payService.createOrder(user.id, 'EDGE_1M');
      expect(order.destination_wallet.toLowerCase()).toBe(APPROVED_WALLET);

      const submitted = payService.submitTransactionHash({
        userId: user.id,
        orderCode: order.order_code,
        txHash: SAMPLE_TX_HASH,
      });
      expect(submitted.payment.receiver_address.toLowerCase()).toBe(APPROVED_WALLET);

      // Duplicate TX replay rejected
      expect(() =>
        payService.submitTransactionHash({
          userId: user.id,
          orderCode: order.order_code,
          txHash: SAMPLE_TX_HASH,
        })
      ).toThrow(PaymentError);
    } finally {
      db.close();
    }
  });
});

describe('Phase BOT 1.4.B — Migration 005 Option 1 Static Integrity & tgcloud Config', () => {
  it('Migration 005 preserves 003 triggers, uses new immutable key, and enforces max_devices=1', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'src/server/db/migrations/005_wallet_and_one_device_policy.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toContain('approved_payment_destination_wallet');
    expect(sql).toContain(APPROVED_WALLET);
    expect(sql).not.toMatch(/DROP\s+TRIGGER/i);
    expect(sql).not.toMatch(/UPDATE\s+system_settings/i);
    expect(sql).not.toMatch(/DELETE\s+FROM\s+system_settings/i);
    expect(sql).not.toContain('idx_subscriptions_one_active_per_user');
    expect(sql).not.toContain('single_active_subscription_per_user');
    expect(sql).toContain('idx_devices_one_active_per_license');
    expect(sql).toContain('trg_plans_enforce_one_device_insert');
    expect(sql).toContain('trg_plans_enforce_one_device_update');
    expect(sql).toContain('trg_licenses_enforce_one_device_insert');
    expect(sql).toContain('trg_licenses_enforce_one_device_update');
    expect(sql).toContain('trg_devices_enforce_single_active_insert');
    expect(sql).toContain('trg_devices_enforce_single_active_update');
  });

  it('tgcloud commercialConfig stays non-LIVE and enforces maxDevices = 1 for all 4 plans', async () => {
    const cfg = (await import('../tgcloud/lib/commercialConfig.js')) as {
      COMMERCIAL_LIVE_PAYMENTS_ENABLED: boolean;
      CANONICAL_FIXED_PLANS: ReadonlyArray<{ code: string; maxDevices: number }>;
    };
    expect(cfg.COMMERCIAL_LIVE_PAYMENTS_ENABLED).toBe(false);
    expect(cfg.CANONICAL_FIXED_PLANS.map((p) => p.code)).toEqual([
      'EDGE_1M',
      'EDGE_3M',
      'EDGE_6M',
      'EDGE_12M',
    ]);
    for (const plan of cfg.CANONICAL_FIXED_PLANS) {
      expect(plan.maxDevices).toBe(1);
    }
  });
});

describe('Phase BOT 1.4.B — Universal One-Device Policy, Admin Lock & Soft-Revoke', () => {
  it('blocks maxDevices > 1 on issue, renewal, and admin plan updates; soft-revokes devices with ticket + reason', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const users = new UserRepository(db);
      const plans = new PlanRepository(db);
      const adminService = new AdminService(db);
      const user = users.upsertFromTelegram({ telegramId: '880003', firstName: 'OneDevice' });
      const plan1m = plans.findByCode('EDGE_1M')!;
      const { privateKeyPem, publicKeyPem } = generateEphemeralRsaKeyPair();

      const licService = new LicenseService(db, {
        issuanceMode: 'LIVE',
        rsaPrivateKeyPem: privateKeyPem,
        rsaPublicKeyPem: publicKeyPem,
        rsaKeyId: 'edge-rsa-v1',
      });

      // Admin cannot set maxDevices to 2
      expect(() =>
        adminService.updatePlanControls({
          code: 'EDGE_1M',
          maxDevices: 2,
          adminActorId: '100000001',
        })
      ).toThrow(AdminOperationError);

      // Issuance with maxDevices = 2 rejected
      expect(() =>
        licService.issueForSubscription({
          userId: user.id,
          telegramId: user.telegram_id,
          planId: plan1m.id,
          planCode: plan1m.code,
          durationDays: plan1m.duration_days,
          maxDevices: 2,
          actorId: 'test',
          requireConfirmedPayment: false,
        })
      ).toThrow(LicenseError);

      const issued = licService.issueForSubscription({
        userId: user.id,
        telegramId: user.telegram_id,
        planId: plan1m.id,
        planCode: plan1m.code,
        durationDays: plan1m.duration_days,
        maxDevices: 1,
        actorId: 'test',
        requireConfirmedPayment: false,
      });
      expect(issued.license.max_devices).toBe(1);

      // Renewal with maxDevices = 2 rejected
      expect(() =>
        licService.renewSubscription({
          subscriptionId: issued.subscription.id,
          planId: plan1m.id,
          planCode: plan1m.code,
          durationDays: plan1m.duration_days,
          maxDevices: 2,
          actorId: 'test',
          requireConfirmedPayment: false,
        })
      ).toThrow(LicenseError);

      // Bind first device -> allowed; second device -> DEVICE_LIMIT_EXCEEDED
      expect(
        licService.validateForAndroid({
          licenseKey: issued.license.license_key,
          deviceFingerprint: 'device-fp-0001',
          deviceModel: 'Pixel 8',
        }).valid
      ).toBe(true);
      expect(
        licService.validateForAndroid({
          licenseKey: issued.license.license_key,
          deviceFingerprint: 'device-fp-0002',
          deviceModel: 'Galaxy S24',
        }).reason
      ).toBe('DEVICE_LIMIT_EXCEEDED');

      // Self-service unbind blocked
      expect(() =>
        licService.unbindDevice({
          licenseKey: issued.license.license_key,
          deviceFingerprint: 'device-fp-0001',
          actorType: 'user',
          actorId: user.telegram_id,
          requesterUserId: user.id,
        })
      ).toThrow(/disabled/i);

      // Admin soft-revoke without ticketCode/reason rejected
      expect(() =>
        licService.unbindDevice({
          licenseKey: issued.license.license_key,
          deviceFingerprint: 'device-fp-0001',
          actorType: 'admin',
          actorId: '100000001',
        })
      ).toThrow(LicenseError);

      // Admin soft-revoke with ticketCode + reason preserves row as revoked
      const revoked = licService.unbindDevice({
        licenseKey: issued.license.license_key,
        deviceFingerprint: 'device-fp-0001',
        actorType: 'admin',
        actorId: '100000001',
        ticketCode: 'SUP-2026-0001',
        reason: 'Verified hardware replacement request',
      });
      expect(revoked.softRevoked).toBe(true);
      expect(revoked.status).toBe('revoked');

      const row = db
        .prepare('SELECT status FROM devices WHERE license_id = ? AND device_fingerprint = ?')
        .get(issued.license.id, 'device-fp-0001') as { status: string } | undefined;
      expect(row?.status).toBe('revoked');

      // Revoked old device stays rejected; new approved device can bind
      expect(
        licService.validateForAndroid({
          licenseKey: issued.license.license_key,
          deviceFingerprint: 'device-fp-0001',
        }).reason
      ).toBe('DEVICE_REVOKED');
      expect(
        licService.validateForAndroid({
          licenseKey: issued.license.license_key,
          deviceFingerprint: 'device-fp-0002',
        }).valid
      ).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe('Phase BOT 1.4.B — Fail-Closed Gateway HMAC + Replay & User DELETE Block', () => {
  it('enforces mandatory HMAC+timestamp+durable replay protection and returns 403 on user unbind', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const botToken = '999888777:BOT14B_TEST_TOKEN';
    const gatewaySecret = 'bot14b_gateway_secret_64_hex';
    const env = loadEnv({
      NODE_ENV: 'test',
      PAYMENT_VERIFICATION_MODE: 'DRY_RUN',
      LICENSE_ISSUANCE_MODE: 'DRY_RUN',
      TELEGRAM_BOT_TOKEN: botToken,
      TELEGRAM_WEBHOOK_SECRET: 'bot14b_webhook_secret_64_hex',
      GATEWAY_SHARED_SECRET: gatewaySecret,
      BOOTSTRAP_SUPER_ADMIN_TELEGRAM_ID: '100000001',
      ALLOW_PHASE0_PREVIEW_SESSION: 'false',
    });

    const app = createApiApp({
      db,
      env,
      botClient: {
        sendMessage: async () => ({ ok: true }),
        answerCallbackQuery: async () => ({ ok: true }),
        getChatMember: async () => ({ ok: true, status: 'member' }),
      },
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${(addr as { port: number }).port}`;

    try {
      const payload = JSON.stringify({
        licenseKey: 'EDGE-1234-5678-90AB-CDEF',
        deviceFingerprint: 'android-fp-123456',
      });

      // Missing HMAC headers -> 401
      const noHmac = await fetch(`${baseUrl}/api/v1/gateway/validate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-edge-gateway-secret': gatewaySecret,
        },
        body: payload,
      });
      expect(noHmac.status).toBe(401);

      // Expired timestamp -> 401
      const oldTs = String(Math.floor(Date.now() / 1000) - 300);
      const oldSig = crypto.createHmac('sha256', gatewaySecret).update(`${oldTs}.${payload}`).digest('hex');
      const expiredRes = await fetch(`${baseUrl}/api/v1/gateway/validate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-edge-gateway-secret': gatewaySecret,
          'x-edge-timestamp': oldTs,
          'x-edge-signature': oldSig,
        },
        body: payload,
      });
      expect(expiredRes.status).toBe(401);

      // Invalid signature -> 401
      const ts = String(Math.floor(Date.now() / 1000));
      const badSigRes = await fetch(`${baseUrl}/api/v1/gateway/validate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-edge-gateway-secret': gatewaySecret,
          'x-edge-timestamp': ts,
          'x-edge-signature': '0'.repeat(64),
        },
        body: payload,
      });
      expect(badSigRes.status).toBe(401);

      // Valid signed request -> 200 (license lookup result), replay -> 409
      const validSig = crypto.createHmac('sha256', gatewaySecret).update(`${ts}.${payload}`).digest('hex');
      const first = await fetch(`${baseUrl}/api/v1/gateway/validate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-edge-gateway-secret': gatewaySecret,
          'x-edge-timestamp': ts,
          'x-edge-signature': validSig,
        },
        body: payload,
      });
      expect(first.status).toBe(200);

      const replay = await fetch(`${baseUrl}/api/v1/gateway/validate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-edge-gateway-secret': gatewaySecret,
          'x-edge-timestamp': ts,
          'x-edge-signature': validSig,
        },
        body: payload,
      });
      expect(replay.status).toBe(409);

      // User self-service DELETE unbind -> 403
      const userInit = createSignedTelegramInitData(
        { id: 200000099, first_name: 'Buyer' },
        botToken
      );
      const userUnbind = await fetch(
        `${baseUrl}/api/v1/licenses/EDGE-1234-5678-90AB-CDEF/devices/android-fp-123456`,
        {
          method: 'DELETE',
          headers: { 'x-telegram-init-data': userInit },
        }
      );
      expect(userUnbind.status).toBe(403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    }
  });
});
