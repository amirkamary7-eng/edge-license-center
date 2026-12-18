import fs from 'fs';
import path from 'path';
import { env } from '../config/env';
import {
  assertDistinctDatabasePaths,
  createVerifiedDatabaseBackupFromPath,
  restoreDatabaseBackup,
} from './backup';

export function resolveBotBackupDir(): string {
  const override = process.env.BOT_OPERATIONAL_BACKUP_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.resolve(env.SQLITE_BACKUP_DIR, 'bot-operational');
}

function shouldIncludeBotOperationalBackup(target: string): boolean {
  if (target === 'all' || target === 'bot') return true;
  if (target === 'express') return false;
  if (process.env.BOT_OPERATIONAL_DB_PATH?.trim()) return true;
  if (process.env.REQUIRE_BOT_OPERATIONAL_BACKUP === 'true') return true;
  if (process.env.EDGE_DEPLOY_ENV?.trim().toLowerCase() === 'staging') return true;
  return (
    env.BOT_OPERATIONAL_DB_PATH !== ':memory:' &&
    path.dirname(path.resolve(env.SQLITE_DB_PATH)) ===
      path.dirname(path.resolve(env.BOT_OPERATIONAL_DB_PATH)) &&
    fs.existsSync(path.resolve(env.BOT_OPERATIONAL_DB_PATH))
  );
}

async function main() {
  const mode = process.argv[2] ?? 'backup';

  if (mode === 'backup') {
    const target = process.argv[3] ?? 'auto';
    if (!['auto', 'all', 'express', 'bot'].includes(target)) {
      console.error(`Unknown backup target: ${target}. Expected auto | all | express | bot.`);
      process.exit(1);
    }

    const includeBot = shouldIncludeBotOperationalBackup(target);
    if (target === 'bot') {
      assertDistinctDatabasePaths(env.SQLITE_DB_PATH, env.BOT_OPERATIONAL_DB_PATH);
      const botBackupDir = resolveBotBackupDir();
      if (botBackupDir === path.resolve(env.SQLITE_BACKUP_DIR)) {
        throw new Error('BACKUP_DIR_COLLISION: Bot backup dir must differ from SQLITE_BACKUP_DIR.');
      }
      const botMeta = await createVerifiedDatabaseBackupFromPath({
        sourceDbPath: env.BOT_OPERATIONAL_DB_PATH,
        backupDir: botBackupDir,
        label: 'edge_bot_operational',
      });
      console.log(JSON.stringify({ event: 'db_backup_complete', target: 'bot', ...botMeta }));
      return;
    }

    const expressMeta = await createVerifiedDatabaseBackupFromPath({
      sourceDbPath: env.SQLITE_DB_PATH,
      backupDir: env.SQLITE_BACKUP_DIR,
      label: 'edge_backup',
    });

    if (!includeBot) {
      console.log(JSON.stringify({ event: 'db_backup_complete', ...expressMeta }));
      return;
    }

    assertDistinctDatabasePaths(env.SQLITE_DB_PATH, env.BOT_OPERATIONAL_DB_PATH);
    const botBackupDir = resolveBotBackupDir();
    if (botBackupDir === path.resolve(env.SQLITE_BACKUP_DIR)) {
      throw new Error('BACKUP_DIR_COLLISION: Bot backup dir must differ from SQLITE_BACKUP_DIR.');
    }

    const botMeta = await createVerifiedDatabaseBackupFromPath({
      sourceDbPath: env.BOT_OPERATIONAL_DB_PATH,
      backupDir: botBackupDir,
      label: 'edge_bot_operational',
    });

    console.log(
      JSON.stringify({
        event: 'db_backup_complete',
        target: 'all',
        express: expressMeta,
        botOperational: botMeta,
      })
    );
    return;
  }

  if (mode === 'restore') {
    const args = process.argv.slice(3);
    let sourceFile = '';
    let target: 'express' | 'bot' = 'express';

    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i]!;
      if (arg === '--target') {
        const next = args[i + 1];
        if (next !== 'express' && next !== 'bot') {
          console.error('Invalid --target value; expected "express" or "bot".');
          process.exit(1);
        }
        target = next;
        i += 1;
      } else if (!sourceFile) {
        sourceFile = arg;
      } else {
        console.error(`Unexpected argument: ${arg}`);
        process.exit(1);
      }
    }

    if (!sourceFile) {
      console.error(
        'Usage: tsx src/server/db/backupCli.ts restore <backup_file.sqlite> [--target express|bot]'
      );
      process.exit(1);
    }

    const targetDbPath = target === 'bot' ? env.BOT_OPERATIONAL_DB_PATH : env.SQLITE_DB_PATH;
    const result = restoreDatabaseBackup(sourceFile, targetDbPath, {
      requireChecksumFile: true,
    });
    console.log(JSON.stringify({ event: 'db_restore_complete', target, ...result }));
    return;
  }

  console.error(`Unknown mode: ${mode}`);
  process.exit(1);
}

main().catch((err) => {
  console.error('Backup CLI error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
