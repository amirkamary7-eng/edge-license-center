import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runBotOperationalMigrations } from '../src/server/bot/runtime/operationalMigrations';
import { loadEnv } from '../src/server/config/env';
import {
  assertDistinctDatabasePaths,
  createVerifiedDatabaseBackupFromPath,
  restoreDatabaseBackup,
} from '../src/server/db/backup';
import { openDatabase } from '../src/server/db/connection';
import { runMigrations } from '../src/server/db/migrator';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

describe('Phase 1.8.5.1.44 — Staging Isolation Hardening (P0-A, P0-B, P0-D)', () => {
  describe('P0-A — Docker & Express/Bot Operational DB Path Isolation', () => {
    it('defines distinct persistent /data defaults for Express and Bot Operational SQLite in deploy/Dockerfile', () => {
      const dockerfile = fs.readFileSync(path.resolve(process.cwd(), 'deploy/Dockerfile'), 'utf8');

      expect(dockerfile).toContain('VOLUME ["/data"]');
      expect(dockerfile).toMatch(/^ENV\s+SQLITE_DB_PATH=\/data\/edge_license_center\.sqlite/m);
      expect(dockerfile).toMatch(
        /^ENV\s+BOT_OPERATIONAL_DB_PATH=\/data\/staging_bot_operational\.sqlite/m
      );
      expect(dockerfile).toMatch(/^ENV\s+SQLITE_BACKUP_DIR=\/data\/backups/m);

      const expressMatch = dockerfile.match(/^ENV\s+SQLITE_DB_PATH=(.+)$/m);
      const botMatch = dockerfile.match(/^ENV\s+BOT_OPERATIONAL_DB_PATH=(.+)$/m);
      expect(expressMatch?.[1]?.trim()).toMatch(/^\/data\//);
      expect(botMatch?.[1]?.trim()).toMatch(/^\/data\//);
      expect(expressMatch?.[1]?.trim()).not.toBe(botMatch?.[1]?.trim());
    });

    it('supports runtime env overrides while rejecting colliding Express and Bot Operational DB paths', () => {
      const overridden = loadEnv({
        NODE_ENV: 'production',
        SESSION_SECRET: '0123456789abcdeffedcba98765432100123456789abcdeffedcba9876543210',
        SQLITE_DB_PATH: '/data/custom_staging_express.sqlite',
        BOT_OPERATIONAL_DB_PATH: '/data/custom_staging_bot.sqlite',
      });
      expect(overridden.SQLITE_DB_PATH).toBe('/data/custom_staging_express.sqlite');
      expect(overridden.BOT_OPERATIONAL_DB_PATH).toBe('/data/custom_staging_bot.sqlite');

      expect(() =>
        loadEnv({
          NODE_ENV: 'test',
          SQLITE_DB_PATH: '/data/shared.sqlite',
          BOT_OPERATIONAL_DB_PATH: '/data/./shared.sqlite',
        })
      ).toThrow(/DB_PATH_COLLISION/);
    });
  });

  describe('P0-B — Strict Telegram Bot Identity Guard (deploy/setup-staging-bot.sh with HTTP Mock)', () => {
    interface MockTgRequest {
      method: string;
      path: string;
      body: string;
    }

    async function startMockTelegramServer(
      getMeResponder: () => { status: number; body: string }
    ): Promise<{ baseUrl: string; requests: MockTgRequest[] }> {
      const requests: MockTgRequest[] = [];
      const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(Buffer.from(c)));
        req.on('end', () => {
          const urlPath = req.url ?? '/';
          const body = Buffer.concat(chunks).toString('utf8');
          requests.push({ method: req.method ?? 'GET', path: urlPath, body });

          if (urlPath.endsWith('/getMe')) {
            const reply = getMeResponder();
            res.writeHead(reply.status, { 'Content-Type': 'application/json' });
            res.end(reply.body);
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, result: true }));
        });
      });

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind mock Telegram API server');
      }

      cleanups.push(
        () =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
          })
      );

      return { baseUrl: `http://127.0.0.1:${addr.port}`, requests };
    }

    function runSetupScript(envOverrides: Record<string, string | undefined>) {
      const env: NodeJS.ProcessEnv = { ...process.env };
      for (const [k, v] of Object.entries(envOverrides)) {
        if (v === undefined) {
          delete env[k];
        } else {
          env[k] = v;
        }
      }

      return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
        const child = spawn('bash', ['deploy/setup-staging-bot.sh'], {
          cwd: process.cwd(),
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => {
          stdout += String(d);
        });
        child.stderr.on('data', (d) => {
          stderr += String(d);
        });
        child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
      });
    }

    const MOCK_TOKEN = '999999999:MOCK_STAGING_TOKEN_NEVER_PRINT_ME';
    const MOCK_SECRET = 'mock_staging_webhook_secret_never_print_me';

    it('permits verified Staging bot identity, calls getMe first, prints actual Staging username, and leaks zero secrets', async () => {
      const mock = await startMockTelegramServer(() => ({
        status: 200,
        body: JSON.stringify({
          ok: true,
          result: { id: 9876543210, is_bot: true, username: 'EdgeStagingTestBot' },
        }),
      }));

      const res = await runSetupScript({
        TELEGRAM_API_BASE_URL: mock.baseUrl,
        TELEGRAM_BOT_TOKEN: MOCK_TOKEN,
        EXPECTED_STAGING_BOT_USERNAME: 'EdgeStagingTestBot',
        EXPECTED_STAGING_BOT_ID: '9876543210',
        TELEGRAM_WEBHOOK_SECRET: MOCK_SECRET,
        STAGING_APP_URL: 'https://staging.edge-license.example.com',
      });

      expect(res.code).toBe(0);
      expect(mock.requests.map((r) => path.posix.basename(r.path))).toEqual([
        'getMe',
        'setWebhook',
        'setMyCommands',
        'setChatMenuButton',
      ]);
      expect(mock.requests[1]?.body).toContain('/api/v1/bot/v2/webhook');
      expect(res.stdout).toContain('@EdgeStagingTestBot');
      expect(res.stdout).toContain('9876543210');
      expect(res.stdout).not.toContain('@EDGE_LicenceBot');
      expect(res.stdout + res.stderr).not.toContain(MOCK_TOKEN);
      expect(res.stdout + res.stderr).not.toContain(MOCK_SECRET);
    });

    it('aborts BEFORE any mutating call if getMe returns Production bot username EDGE_LicenceBot', async () => {
      const mock = await startMockTelegramServer(() => ({
        status: 200,
        body: JSON.stringify({
          ok: true,
          result: { id: 9876543210, is_bot: true, username: 'EDGE_LicenceBot' },
        }),
      }));

      const res = await runSetupScript({
        TELEGRAM_API_BASE_URL: mock.baseUrl,
        TELEGRAM_BOT_TOKEN: MOCK_TOKEN,
        EXPECTED_STAGING_BOT_USERNAME: 'EdgeStagingTestBot',
        EXPECTED_STAGING_BOT_ID: '9876543210',
        TELEGRAM_WEBHOOK_SECRET: MOCK_SECRET,
        STAGING_APP_URL: 'https://staging.edge-license.example.com',
      });

      expect(res.code).not.toBe(0);
      expect(mock.requests.map((r) => path.posix.basename(r.path))).toEqual(['getMe']);
      expect(res.stdout + res.stderr).not.toContain(MOCK_TOKEN);
      expect(res.stdout + res.stderr).not.toContain(MOCK_SECRET);
    });

    it('aborts BEFORE getMe if EXPECTED_STAGING_BOT_USERNAME equals EDGE_LicenceBot', async () => {
      const mock = await startMockTelegramServer(() => ({
        status: 200,
        body: JSON.stringify({
          ok: true,
          result: { id: 9876543210, is_bot: true, username: 'EDGE_LicenceBot' },
        }),
      }));

      const res = await runSetupScript({
        TELEGRAM_API_BASE_URL: mock.baseUrl,
        TELEGRAM_BOT_TOKEN: MOCK_TOKEN,
        EXPECTED_STAGING_BOT_USERNAME: '@EDGE_LicenceBot',
        EXPECTED_STAGING_BOT_ID: '9876543210',
        TELEGRAM_WEBHOOK_SECRET: MOCK_SECRET,
        STAGING_APP_URL: 'https://staging.edge-license.example.com',
      });

      expect(res.code).not.toBe(0);
      expect(mock.requests).toHaveLength(0);
    });

    it('aborts BEFORE any mutating call on bot numeric ID mismatch or username mismatch', async () => {
      const mockBadId = await startMockTelegramServer(() => ({
        status: 200,
        body: JSON.stringify({
          ok: true,
          result: { id: 1111111111, is_bot: true, username: 'EdgeStagingTestBot' },
        }),
      }));

      const badIdRes = await runSetupScript({
        TELEGRAM_API_BASE_URL: mockBadId.baseUrl,
        TELEGRAM_BOT_TOKEN: MOCK_TOKEN,
        EXPECTED_STAGING_BOT_USERNAME: 'EdgeStagingTestBot',
        EXPECTED_STAGING_BOT_ID: '9876543210',
        TELEGRAM_WEBHOOK_SECRET: MOCK_SECRET,
        STAGING_APP_URL: 'https://staging.edge-license.example.com',
      });
      expect(badIdRes.code).not.toBe(0);
      expect(mockBadId.requests.map((r) => path.posix.basename(r.path))).toEqual(['getMe']);

      const mockBadName = await startMockTelegramServer(() => ({
        status: 200,
        body: JSON.stringify({
          ok: true,
          result: { id: 9876543210, is_bot: true, username: 'DifferentBot' },
        }),
      }));

      const badNameRes = await runSetupScript({
        TELEGRAM_API_BASE_URL: mockBadName.baseUrl,
        TELEGRAM_BOT_TOKEN: MOCK_TOKEN,
        EXPECTED_STAGING_BOT_USERNAME: 'EdgeStagingTestBot',
        EXPECTED_STAGING_BOT_ID: '9876543210',
        TELEGRAM_WEBHOOK_SECRET: MOCK_SECRET,
        STAGING_APP_URL: 'https://staging.edge-license.example.com',
      });
      expect(badNameRes.code).not.toBe(0);
      expect(mockBadName.requests.map((r) => path.posix.basename(r.path))).toEqual(['getMe']);
    });

    it('aborts BEFORE any mutating call on invalid JSON or getMe HTTP error', async () => {
      const mockInvalidJson = await startMockTelegramServer(() => ({
        status: 200,
        body: 'NOT_VALID_JSON',
      }));

      const invalidRes = await runSetupScript({
        TELEGRAM_API_BASE_URL: mockInvalidJson.baseUrl,
        TELEGRAM_BOT_TOKEN: MOCK_TOKEN,
        EXPECTED_STAGING_BOT_USERNAME: 'EdgeStagingTestBot',
        EXPECTED_STAGING_BOT_ID: '9876543210',
        TELEGRAM_WEBHOOK_SECRET: MOCK_SECRET,
        STAGING_APP_URL: 'https://staging.edge-license.example.com',
      });
      expect(invalidRes.code).not.toBe(0);
      expect(mockInvalidJson.requests.map((r) => path.posix.basename(r.path))).toEqual(['getMe']);

      const mockHttpErr = await startMockTelegramServer(() => ({
        status: 500,
        body: JSON.stringify({ ok: false, description: 'Internal error' }),
      }));

      const httpErrRes = await runSetupScript({
        TELEGRAM_API_BASE_URL: mockHttpErr.baseUrl,
        TELEGRAM_BOT_TOKEN: MOCK_TOKEN,
        EXPECTED_STAGING_BOT_USERNAME: 'EdgeStagingTestBot',
        EXPECTED_STAGING_BOT_ID: '9876543210',
        TELEGRAM_WEBHOOK_SECRET: MOCK_SECRET,
        STAGING_APP_URL: 'https://staging.edge-license.example.com',
      });
      expect(httpErrRes.code).not.toBe(0);
      expect(mockHttpErr.requests.map((r) => path.posix.basename(r.path))).toEqual(['getMe']);
    });

    it('aborts immediately when any required input is missing or STAGING_APP_URL is non-HTTPS', async () => {
      const mock = await startMockTelegramServer(() => ({
        status: 200,
        body: JSON.stringify({
          ok: true,
          result: { id: 9876543210, is_bot: true, username: 'EdgeStagingTestBot' },
        }),
      }));

      const base = {
        TELEGRAM_API_BASE_URL: mock.baseUrl,
        TELEGRAM_BOT_TOKEN: MOCK_TOKEN,
        EXPECTED_STAGING_BOT_USERNAME: 'EdgeStagingTestBot',
        EXPECTED_STAGING_BOT_ID: '9876543210',
        TELEGRAM_WEBHOOK_SECRET: MOCK_SECRET,
        STAGING_APP_URL: 'https://staging.edge-license.example.com',
      };

      for (const requiredKey of [
        'TELEGRAM_BOT_TOKEN',
        'EXPECTED_STAGING_BOT_USERNAME',
        'EXPECTED_STAGING_BOT_ID',
        'TELEGRAM_WEBHOOK_SECRET',
        'STAGING_APP_URL',
      ]) {
        const res = await runSetupScript({ ...base, [requiredKey]: '' });
        expect(res.code, `Expected failure when ${requiredKey} is empty`).not.toBe(0);
      }

      const httpUrlRes = await runSetupScript({
        ...base,
        STAGING_APP_URL: 'http://staging.edge-license.example.com',
      });
      expect(httpUrlRes.code).not.toBe(0);
      expect(mock.requests).toHaveLength(0);
    });
  });

  describe('P0-D — Independent Dual-Database Online Backup & Restore Verification', () => {
    it('backs up both Express and Bot Operational SQLite databases independently with SHA-256, integrity check, and distinct R2 sync', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-p44-dualbackup-'));
      cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

      const expressDbPath = path.join(tmpDir, 'staging_express.sqlite');
      const botDbPath = path.join(tmpDir, 'staging_bot_operational.sqlite');
      const expressBackupDir = path.join(tmpDir, 'backups');
      const botBackupDir = path.join(expressBackupDir, 'bot-operational');
      const stubBin = path.join(tmpDir, 'bin');
      const rcloneLog = path.join(tmpDir, 'rclone.log');
      fs.mkdirSync(stubBin, { recursive: true });

      const expressDb = openDatabase(expressDbPath);
      runMigrations(expressDb);
      expressDb
        .prepare(`INSERT INTO users (telegram_id, first_name) VALUES ('77001122', 'StageExpress')`)
        .run();
      expressDb.close();

      const botDb = openDatabase(botDbPath);
      runBotOperationalMigrations(botDb);
      botDb
        .prepare(
          `INSERT INTO bot_chat_locales (telegram_id, locale, updated_at) VALUES ('77001122', 'fa', '2026-12-18T00:00:00.000Z')`
        )
        .run();
      botDb.close();

      const rcloneStub = path.join(stubBin, 'rclone');
      fs.writeFileSync(
        rcloneStub,
        `#!/usr/bin/env bash
echo "$*" >> "${rcloneLog}"
exit 0
`,
        { mode: 0o755 }
      );

      const runBackup = (extraEnv: Record<string, string>) =>
        new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
          const child = spawn('bash', ['deploy/backup-to-r2.sh'], {
            cwd: process.cwd(),
            env: {
              ...process.env,
              PATH: `${stubBin}:${process.env.PATH ?? ''}`,
              APP_DIR: process.cwd(),
              SQLITE_DB_PATH: expressDbPath,
              BOT_OPERATIONAL_DB_PATH: botDbPath,
              SQLITE_BACKUP_DIR: expressBackupDir,
              BOT_OPERATIONAL_BACKUP_DIR: botBackupDir,
              EDGE_DEPLOY_ENV: 'staging',
              R2_REMOTE: 'r2:edge-license-backups/staging',
              ...extraEnv,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (d) => {
            stdout += String(d);
          });
          child.stderr.on('data', (d) => {
            stderr += String(d);
          });
          child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
        });

      const ok = await runBackup({});
      expect(ok.code).toBe(0);
      expect(ok.stdout).toContain('Off-site Cloudflare R2 verified upload complete.');

      const expressFiles = fs.readdirSync(expressBackupDir).filter((f) => f.endsWith('.sqlite'));
      const botFiles = fs.readdirSync(botBackupDir).filter((f) => f.endsWith('.sqlite'));
      expect(expressFiles.length).toBe(1);
      expect(botFiles.length).toBe(1);
      expect(expressFiles[0]).toMatch(/^edge_backup_.*\.sqlite$/);
      expect(botFiles[0]).toMatch(/^edge_bot_operational_.*\.sqlite$/);

      expect(fs.existsSync(path.join(expressBackupDir, `${expressFiles[0]}.sha256`))).toBe(true);
      expect(fs.existsSync(path.join(botBackupDir, `${botFiles[0]}.sha256`))).toBe(true);

      const rcloneCalls = fs.readFileSync(rcloneLog, 'utf8').trim().split('\n');
      expect(rcloneCalls).toHaveLength(4);
      expect(rcloneCalls[0]).toContain(`r2:edge-license-backups/staging/${expressFiles[0]}`);
      expect(rcloneCalls[1]).toContain(`r2:edge-license-backups/staging/${expressFiles[0]}.sha256`);
      expect(rcloneCalls[2]).toContain(
        `r2:edge-license-backups/staging/bot-operational/${botFiles[0]}`
      );
      expect(rcloneCalls[3]).toContain(
        `r2:edge-license-backups/staging/bot-operational/${botFiles[0]}.sha256`
      );

      // Non-destructive isolated restore check for BOTH databases into temporary targets
      const restoredExpressTarget = path.join(tmpDir, 'restore_test_express.sqlite');
      const restoredBotTarget = path.join(tmpDir, 'restore_test_bot.sqlite');

      const expRestore = restoreDatabaseBackup(
        path.join(expressBackupDir, expressFiles[0]!),
        restoredExpressTarget,
        { requireChecksumFile: true }
      );
      const botRestore = restoreDatabaseBackup(
        path.join(botBackupDir, botFiles[0]!),
        restoredBotTarget,
        { requireChecksumFile: true }
      );
      expect(expRestore.integrityOk).toBe(true);
      expect(botRestore.integrityOk).toBe(true);

      const verifyExp = openDatabase(restoredExpressTarget);
      const expRow = verifyExp
        .prepare(`SELECT first_name FROM users WHERE telegram_id = '77001122'`)
        .get() as { first_name: string };
      verifyExp.close();
      expect(expRow.first_name).toBe('StageExpress');

      const verifyBot = openDatabase(restoredBotTarget);
      const botRow = verifyBot
        .prepare(`SELECT locale FROM bot_chat_locales WHERE telegram_id = '77001122'`)
        .get() as { locale: string };
      verifyBot.close();
      expect(botRow.locale).toBe('fa');

      // Refuses Staging upload to Production R2 prefix
      const badR2 = await runBackup({ R2_REMOTE: 'r2:edge-license-backups/production' });
      expect(badR2.code).not.toBe(0);
      expect(badR2.stdout).not.toContain('Off-site Cloudflare R2 verified upload complete.');

      // Fails closed if BOT_OPERATIONAL_DB_PATH is missing, without reporting success
      const missingBot = await runBackup({
        BOT_OPERATIONAL_DB_PATH: path.join(tmpDir, 'missing_bot.sqlite'),
      });
      expect(missingBot.code).not.toBe(0);
      expect(missingBot.stdout).not.toContain('Off-site Cloudflare R2 verified upload complete.');

      // Fails closed if SQLITE_DB_PATH and BOT_OPERATIONAL_DB_PATH collide
      expect(() => assertDistinctDatabasePaths(expressDbPath, expressDbPath)).toThrow(
        /BACKUP_PATH_COLLISION/
      );
      await expect(
        createVerifiedDatabaseBackupFromPath({
          sourceDbPath: path.join(tmpDir, 'nonexistent.sqlite'),
          backupDir: expressBackupDir,
          label: 'missing_test',
        })
      ).rejects.toThrow(/SOURCE_DB_NOT_FOUND/);
    });
  });
});
