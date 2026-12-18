import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/main/db/database';
import { applyMigrations } from '../../src/main/db/migrate';
import { createVerifiedBackup } from '../../src/main/db/backup';
import { deriveKey, newSalt } from '../../src/main/backup/backupCrypto';
import type { BackupKeyStore, StoredKey } from '../../src/main/backup/keyStore';
import { BackupService } from '../../src/main/services/backupService';
import {
  PENDING_RESTORE_FILE,
  RestoreService,
  applyPendingRestore,
  inspectBackupFile,
  latestSchemaVersion,
} from '../../src/main/services/restoreService';
import type { SecretHasher } from '../../src/main/services/hasher';
import type { Principal } from '../../src/shared/auth';
import { createTestHasher, expectAppError, realMigrationsDir } from './testSupport';

const NOW = '2026-12-16T03:00:00.000Z';
const OWNER_PASSWORD = 'owner password 123';
const PASSPHRASE = 'river stone lantern 2026';
const LATEST_SCHEMA = latestSchemaVersion(realMigrationsDir);
const tempDirs: string[] = [];
const openDbs: Database.Database[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close();
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shopcounter-restore-'));
  tempDirs.push(dir);
  return dir;
}

function principal(id: number, role: Principal['role']): Principal {
  return { id, name: role, username: role, role, permissions: new Set(), discountLimitPercent: null };
}

const OWNER = principal(1, 'owner');
const ADMIN = principal(2, 'admin');

class MemoryKeyStore implements BackupKeyStore {
  stored: StoredKey | null;

  constructor(stored: StoredKey | null) {
    this.stored = stored;
  }

  async prime(): Promise<void> {}

  load(): StoredKey | null {
    return this.stored;
  }

  async save(salt: Buffer, key: Buffer): Promise<void> {
    this.stored = { salt, key };
  }
}

function passphraseKey(): StoredKey {
  const salt = newSalt();
  return { salt, key: deriveKey(PASSPHRASE, salt) };
}

/** A real migrated database file with an Owner and a shop name, like the app's own file. */
async function writeShopFile(filePath: string, shopName: string, hasher: SecretHasher): Promise<void> {
  const db = openDatabase(filePath);
  try {
    applyMigrations(db, {
      migrationsDir: realMigrationsDir,
      backupDir: path.join(path.dirname(filePath), 'migration-backups'),
    });
    const hash = await hasher.hash(OWNER_PASSWORD);
    db.prepare(
      `INSERT INTO users
        (id, name, username, role, password_hash, pin_hash, recovery_code_hash, active, created_at, updated_at)
       VALUES (1, 'Nimal Perera', 'nimal', 'owner', ?, 'hash', 'recovery-hash', 1, ?, ?)`,
    ).run(hash, NOW, NOW);
    db.prepare(
      `INSERT INTO shop_settings
        (id, shop_name, receipt_footer, vat_enabled, vat_rate_bps, vat_price_mode, updated_at)
       VALUES (1, ?, 'Thank you', 0, 1800, 'inclusive', ?)`,
    ).run(shopName, NOW);
  } finally {
    db.close();
  }
}

function shopNameOf(filePath: string): string {
  const db = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    return db.prepare('SELECT shop_name FROM shop_settings WHERE id = 1').pluck().get() as string;
  } finally {
    db.close();
  }
}

async function setup(options: { keys?: StoredKey | null; clock?: { now: number } } = {}) {
  const dataDir = makeTempDir();
  const hasher = createTestHasher();
  const livePath = path.join(dataDir, 'shop.db');
  await writeShopFile(livePath, 'Perera Stores', hasher);
  const live = openDatabase(livePath);
  openDbs.push(live);
  const clock = options.clock ?? { now: Date.parse(NOW) };
  const now = (): Date => new Date(clock.now);
  const keys = new MemoryKeyStore(options.keys === undefined ? passphraseKey() : options.keys);
  const backupDir = path.join(dataDir, 'backups');
  const backups = new BackupService(live, {
    primaryDir: backupDir,
    now,
    keys,
    verifyOwnerPassword: async () => true,
  });
  const restore = new RestoreService(live, backups, {
    dataDir,
    hasher,
    maxSchemaVersion: LATEST_SCHEMA,
    keys,
    now,
  });
  return { dataDir, livePath, hasher, live, backupDir, backups, restore, keys, clock };
}

describe('latest schema version', () => {
  it('reads the newest migration the app ships', () => {
    expect(latestSchemaVersion(realMigrationsDir)).toBe(10);
  });
});

describe('inspecting a database file', () => {
  it('accepts a database made by this app', async () => {
    const { live, dataDir } = await setup();
    const plain = createVerifiedBackup(live, path.join(dataDir, 'plain'), 'manual', new Date(NOW));
    expect(inspectBackupFile(plain, LATEST_SCHEMA).schemaVersion).toBe(LATEST_SCHEMA);
  });

  it('refuses a missing file, a damaged file and a file that is not a shop database', async () => {
    const dir = makeTempDir();
    await expectAppError(() => inspectBackupFile(path.join(dir, 'missing.db'), LATEST_SCHEMA), 'NOT_FOUND');

    const damaged = path.join(dir, 'damaged.db');
    fs.writeFileSync(damaged, 'this is not a database at all');
    await expectAppError(() => inspectBackupFile(damaged, LATEST_SCHEMA), 'INVALID_INPUT');

    const other = path.join(dir, 'other.db');
    const db = openDatabase(other);
    db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY)');
    db.close();
    await expectAppError(() => inspectBackupFile(other, LATEST_SCHEMA), 'INVALID_INPUT');
  });

  it('refuses a database from a newer version of the app', async () => {
    const { live, dataDir } = await setup();
    const plain = createVerifiedBackup(live, path.join(dataDir, 'plain'), 'manual', new Date(NOW));
    const newer = path.join(dataDir, 'newer.db');
    fs.copyFileSync(plain, newer);
    const db = openDatabase(newer);
    db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (99, 'future', ?)").run(NOW);
    db.close();
    await expectAppError(() => inspectBackupFile(newer, LATEST_SCHEMA), 'CONFLICT');
  });
});

describe('staging a restore', () => {
  it('lets only the Owner restore, with the Owner password and the backup passphrase', async () => {
    const { restore, backups, dataDir } = await setup();
    const backupPath = backups.createBackup('manual').primaryPath;
    await expectAppError(
      () => restore.stageRestore(ADMIN, { password: OWNER_PASSWORD, passphrase: PASSPHRASE, backupPath }),
      'FORBIDDEN',
    );
    await expectAppError(
      () => restore.stageRestore(OWNER, { password: 'wrong password', passphrase: PASSPHRASE, backupPath }),
      'INVALID_CREDENTIALS',
    );
    await expectAppError(
      () => restore.stageRestore(OWNER, { password: OWNER_PASSWORD, passphrase: 'a wrong passphrase here', backupPath }),
      'INVALID_CREDENTIALS',
    );
    expect(fs.existsSync(path.join(dataDir, PENDING_RESTORE_FILE))).toBe(false);
  });

  it('refuses a plain database file, because every backup is encrypted now', async () => {
    const { restore, live, dataDir } = await setup();
    const plain = createVerifiedBackup(live, path.join(dataDir, 'plain'), 'manual', new Date(NOW));
    await expectAppError(
      () => restore.stageRestore(OWNER, { password: OWNER_PASSWORD, passphrase: PASSPHRASE, backupPath: plain }),
      'INVALID_INPUT',
    );
  });

  it('takes a safety backup first, then stages the decrypted file', async () => {
    const { restore, backups, dataDir, live } = await setup();
    const backupPath = backups.createBackup('manual').primaryPath;
    const result = await restore.stageRestore(OWNER, {
      password: OWNER_PASSWORD,
      passphrase: PASSPHRASE,
      backupPath,
    });
    expect(fs.existsSync(result.safetyBackupPath)).toBe(true);
    const kinds = live.prepare('SELECT kind FROM backup_log ORDER BY id').pluck().all();
    expect(kinds).toEqual(['manual', 'pre-restore']);
    expect(fs.existsSync(path.join(dataDir, PENDING_RESTORE_FILE))).toBe(true);
  });

  it('restores onto a PC with no backup key, and keeps the passphrase for future backups', async () => {
    const { restore, backups, keys } = await setup();
    const backupPath = backups.createBackup('manual').primaryPath;
    keys.stored = null;
    await restore.stageRestore(OWNER, { password: OWNER_PASSWORD, passphrase: PASSPHRASE, backupPath });
    expect(keys.load()).not.toBeNull();
    expect(backups.createBackup('manual').primaryPath.endsWith('.scpbk')).toBe(true);
  });

  it('stops checking after five wrong passwords or passphrases for 15 minutes, then allows again', async () => {
    const { restore, backups, clock } = await setup();
    const backupPath = backups.createBackup('manual').primaryPath;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expectAppError(
        () => restore.stageRestore(OWNER, { password: OWNER_PASSWORD, passphrase: 'wrong passphrase here', backupPath }),
        'INVALID_CREDENTIALS',
      );
    }
    await expectAppError(
      () => restore.stageRestore(OWNER, { password: OWNER_PASSWORD, passphrase: PASSPHRASE, backupPath }),
      'RATE_LIMITED',
    );
    clock.now += 15 * 60 * 1000;
    await expect(
      restore.stageRestore(OWNER, { password: OWNER_PASSWORD, passphrase: PASSPHRASE, backupPath }),
    ).resolves.toMatchObject({ backupName: path.basename(backupPath) });
  });
});

describe('applying a staged restore at startup', () => {
  it('replaces the live database with the staged backup and removes the old one', async () => {
    const { restore, backups, dataDir, livePath, live } = await setup();
    const backupPath = backups.createBackup('manual').primaryPath;
    live.prepare("UPDATE shop_settings SET shop_name = 'Changed After Backup' WHERE id = 1").run();
    await restore.stageRestore(OWNER, { password: OWNER_PASSWORD, passphrase: PASSPHRASE, backupPath });
    live.close();
    openDbs.splice(openDbs.indexOf(live), 1);

    const outcome = applyPendingRestore(dataDir, LATEST_SCHEMA);
    expect(outcome).toMatchObject({ status: 'applied', backupName: path.basename(backupPath) });
    expect(shopNameOf(livePath)).toBe('Perera Stores');
    expect(fs.existsSync(path.join(dataDir, PENDING_RESTORE_FILE))).toBe(false);
    expect(fs.readdirSync(dataDir).some((name) => name.includes('replaced'))).toBe(false);
  });

  it('does nothing when no restore is staged', async () => {
    const { dataDir } = await setup();
    expect(applyPendingRestore(dataDir, LATEST_SCHEMA)).toEqual({ status: 'none' });
  });

  it('refuses a staged file that is no longer valid and keeps the live database', async () => {
    const { restore, backups, dataDir, livePath } = await setup();
    const backupPath = backups.createBackup('manual').primaryPath;
    await restore.stageRestore(OWNER, { password: OWNER_PASSWORD, passphrase: PASSPHRASE, backupPath });
    fs.writeFileSync(path.join(dataDir, PENDING_RESTORE_FILE), 'damaged after staging');

    const outcome = applyPendingRestore(dataDir, LATEST_SCHEMA);
    expect(outcome.status).toBe('refused');
    expect(fs.existsSync(path.join(dataDir, PENDING_RESTORE_FILE))).toBe(false);
    expect(shopNameOf(livePath)).toBe('Perera Stores');
  });
});
