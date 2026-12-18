import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closeAppDatabase, openAppDatabase } from '../../src/main/db/appDatabase';
import { openDatabase } from '../../src/main/db/database';
import { applyMigrations } from '../../src/main/db/migrate';
import { createTestHasher, realMigrationsDir } from './testSupport';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shopcounter-upgrade-'));
  tempDirs.push(dir);
  return dir;
}

/** A folder holding only the migrations up to and including the given version, as an older release had them. */
function migrationsUpTo(version: number): string {
  const dir = makeTempDir();
  for (const name of fs.readdirSync(realMigrationsDir)) {
    const match = /^(\d{4})_/.exec(name);
    if (match && Number(match[1]) <= version) {
      fs.copyFileSync(path.join(realMigrationsDir, name), path.join(dir, name));
    }
  }
  return dir;
}

const NOW = '2026-12-16T03:00:00.000Z';

describe('upgrading an older database', () => {
  it('upgrades a schema 6 database directly to the current version and keeps the shop data', async () => {
    const dataDir = makeTempDir();
    const hash = await createTestHasher().hash('owner password 123');
    const dbPath = path.join(dataDir, 'shop.db');

    const old = openDatabase(dbPath);
    applyMigrations(old, { migrationsDir: migrationsUpTo(6), backupDir: path.join(dataDir, 'backups') });
    old.prepare(
      `INSERT INTO users
        (id, name, username, role, password_hash, pin_hash, recovery_code_hash, active, created_at, updated_at)
       VALUES (1, 'Nimal Perera', 'nimal', 'owner', ?, 'hash', 'recovery', 1, ?, ?)`,
    ).run(hash, NOW, NOW);
    old.prepare(
      `INSERT INTO shop_settings
        (id, shop_name, receipt_footer, vat_enabled, vat_rate_bps, vat_price_mode, updated_at)
       VALUES (1, 'Perera Stores', 'Thank you', 0, 1800, 'inclusive', ?)`,
    ).run(NOW);
    old.close();

    const appDb = openAppDatabase({ dataDir, migrationsDir: realMigrationsDir });
    try {
      expect(appDb.schemaVersion).toBe(10);
      expect(appDb.appliedMigrations.map((item) => item.version)).toEqual([7, 8, 9, 10]);
      expect(appDb.backupPath).not.toBeNull();
      expect(appDb.db.prepare('SELECT shop_name FROM shop_settings WHERE id = 1').pluck().get()).toBe(
        'Perera Stores',
      );
      expect(appDb.db.prepare('SELECT username FROM users WHERE id = 1').pluck().get()).toBe('nimal');
      expect(appDb.db.prepare("SELECT secondary_dir FROM backup_settings WHERE id = 1").pluck().get()).toBeNull();
    } finally {
      closeAppDatabase(appDb.db);
    }
  });

  it('refuses a database that was made by a newer version of the app', () => {
    const dataDir = makeTempDir();
    const appDb = openAppDatabase({ dataDir, migrationsDir: realMigrationsDir });
    appDb.db
      .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (99, 'future', ?)")
      .run(NOW);
    closeAppDatabase(appDb.db);

    expect(() => openAppDatabase({ dataDir, migrationsDir: realMigrationsDir })).toThrow(/newer than this app supports/);
  });
});
