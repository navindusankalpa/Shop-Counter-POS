import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createVerifiedBackup, verifyBackupFile } from '../../src/main/db/backup';
import {
  MIN_PASSPHRASE_LENGTH,
  backupSalt,
  deriveKey,
  newSalt,
  openBackup,
  sealBackup,
} from '../../src/main/backup/backupCrypto';
import type { BackupKeyStore, StoredKey } from '../../src/main/backup/keyStore';
import { BackupService } from '../../src/main/services/backupService';
import type { Principal } from '../../src/shared/auth';
import { AppError } from '../../src/main/errors';
import { createTestDatabase, expectAppError } from './testSupport';

const openDbs: Database.Database[] = [];
const tempDirs: string[] = [];
const NOW = '2026-12-16T03:00:00.000Z';
const OWNER_PASSWORD = 'owner password 123';
const PASSPHRASE = 'river stone lantern 2026';
const SQLITE_HEADER = Buffer.from('SQLite format 3\0');

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close();
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `shopcounter-enc-${name}-`));
  tempDirs.push(dir);
  return dir;
}

class MemoryKeyStore implements BackupKeyStore {
  stored: StoredKey | null = null;

  async prime(): Promise<void> {}

  load(): StoredKey | null {
    return this.stored;
  }

  async save(salt: Buffer, key: Buffer): Promise<void> {
    this.stored = { salt, key };
  }
}

function principal(id: number, role: Principal['role']): Principal {
  return { id, name: role, username: role, role, permissions: new Set(), discountLimitPercent: null };
}

const OWNER = principal(1, 'owner');
const ADMIN = principal(2, 'admin');

function seedOwner(db: Database.Database): void {
  db.prepare(
    `INSERT INTO users
      (id, name, username, role, password_hash, pin_hash, recovery_code_hash, active, created_at, updated_at)
     VALUES (1, 'Nimal Perera', 'nimal', 'owner', 'hash', 'hash', 'recovery-hash', 1, ?, ?)`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT INTO users
      (id, name, username, role, password_hash, pin_hash, recovery_code_hash, active, created_at, updated_at)
     VALUES (2, 'Kamala Silva', 'kamala', 'admin', 'hash', 'hash', NULL, 1, ?, ?)`,
  ).run(NOW, NOW);
}

function createWorld(keys: MemoryKeyStore = new MemoryKeyStore()) {
  const db = createTestDatabase();
  openDbs.push(db);
  seedOwner(db);
  const primaryDir = makeTempDir('primary');
  let current = Date.parse(NOW);
  const service = new BackupService(db, {
    primaryDir,
    now: () => new Date(current),
    keys,
    verifyOwnerPassword: async (_actorId, password) => password === OWNER_PASSWORD,
  });
  return { db, primaryDir, keys, service, advanceMs: (ms: number) => (current += ms) };
}

function encryptedFiles(dir: string): string[] {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.scpbk')).sort();
}

describe('backup encryption primitives', () => {
  it('seals a backup so the text cannot be read, and opens it only with the right key', () => {
    const salt = newSalt();
    const key = deriveKey(PASSPHRASE, salt);
    const plain = Buffer.concat([SQLITE_HEADER, Buffer.from('secret customer name Nimal')]);
    const sealed = sealBackup(plain, key, salt);
    expect(sealed.includes(Buffer.from('secret customer name'))).toBe(false);
    expect(sealed.includes(SQLITE_HEADER)).toBe(false);
    expect(openBackup(sealed, key).equals(plain)).toBe(true);
    expect(backupSalt(sealed).equals(salt)).toBe(true);
  });

  it('refuses a wrong passphrase, a changed byte in the data, and a changed header', async () => {
    const salt = newSalt();
    const key = deriveKey(PASSPHRASE, salt);
    const sealed = sealBackup(Buffer.from('plain database bytes'), key, salt);
    await expectAppError(() => openBackup(sealed, deriveKey('another passphrase here', salt)), 'INVALID_CREDENTIALS');

    const changedData = Buffer.from(sealed);
    changedData.writeUInt8(changedData.readUInt8(changedData.length - 1) ^ 0x01, changedData.length - 1);
    await expectAppError(() => openBackup(changedData, key), 'INVALID_CREDENTIALS');

    const changedHeader = Buffer.from(sealed);
    changedHeader.writeUInt8(changedHeader.readUInt8(10) ^ 0x01, 10);
    await expectAppError(() => openBackup(changedHeader, key), 'INVALID_CREDENTIALS');
  });

  it('refuses a file that is not a Shop Counter backup', async () => {
    await expectAppError(() => backupSalt(SQLITE_HEADER), 'INVALID_INPUT');
  });

  it('derives the same key only from the same passphrase and salt', () => {
    const salt = newSalt();
    expect(deriveKey(PASSPHRASE, salt).equals(deriveKey(PASSPHRASE, salt))).toBe(true);
    expect(deriveKey(PASSPHRASE, salt).equals(deriveKey(PASSPHRASE, newSalt()))).toBe(false);
    expect(MIN_PASSPHRASE_LENGTH).toBeGreaterThanOrEqual(12);
  });
});

describe('encrypted backups', () => {
  it('refuses to make a backup until a passphrase is set, and says so in the status', async () => {
    const { service } = createWorld();
    await expectAppError(() => service.createBackup('manual'), 'NOT_ALLOWED');
    const status = service.status();
    expect(status.encryption).toBe('none');
    expect(status.warnings).toContain(
      'Set a backup passphrase in Shop settings. Backups are not made until you do.',
    );
  });

  it('writes encrypted backups to both folders, with no plaintext copy left behind', async () => {
    const { service, primaryDir, keys } = createWorld();
    const usb = makeTempDir('usb');
    await service.setPassphrase(OWNER, { ownerPassword: OWNER_PASSWORD, passphrase: PASSPHRASE });
    service.setSecondaryFolder(OWNER, usb);

    const run = service.createBackup('day-close');
    expect(run.primaryPath.endsWith('.scpbk')).toBe(true);
    expect(run.secondaryPath).not.toBeNull();
    expect(fs.readdirSync(primaryDir).every((name) => name.endsWith('.scpbk'))).toBe(true);
    expect(encryptedFiles(usb)).toEqual([path.basename(run.primaryPath)]);

    const sealed = fs.readFileSync(run.primaryPath);
    expect(sealed.includes(SQLITE_HEADER)).toBe(false);
    const stored = keys.load();
    expect(stored).not.toBeNull();
    const plain = openBackup(sealed, deriveKey(PASSPHRASE, backupSalt(sealed)));
    const check = path.join(makeTempDir('check'), 'check.db');
    fs.writeFileSync(check, plain);
    expect(() => verifyBackupFile(check)).not.toThrow();
  });

  it('refuses a wrong Owner password, a non-Owner, and a passphrase that is too short', async () => {
    const { service, keys } = createWorld();
    await expectAppError(
      () => service.setPassphrase(OWNER, { ownerPassword: 'wrong password', passphrase: PASSPHRASE }),
      'INVALID_CREDENTIALS',
    );
    await expectAppError(
      () => service.setPassphrase(ADMIN, { ownerPassword: OWNER_PASSWORD, passphrase: PASSPHRASE }),
      'FORBIDDEN',
    );
    await expectAppError(
      () => service.setPassphrase(OWNER, { ownerPassword: OWNER_PASSWORD, passphrase: 'short' }),
      'INVALID_INPUT',
    );
    expect(keys.load()).toBeNull();
  });

  it('keeps older backups readable with the passphrase they were made with, after a change', async () => {
    const { service, advanceMs } = createWorld();
    await service.setPassphrase(OWNER, { ownerPassword: OWNER_PASSWORD, passphrase: PASSPHRASE });
    const older = service.createBackup('manual').primaryPath;
    advanceMs(60_000);
    const newPassphrase = 'new passphrase for the shop 2027';
    await service.setPassphrase(OWNER, { ownerPassword: OWNER_PASSWORD, passphrase: newPassphrase });
    const newer = service.createBackup('manual').primaryPath;

    const olderBytes = fs.readFileSync(older);
    expect(() => openBackup(olderBytes, deriveKey(PASSPHRASE, backupSalt(olderBytes)))).not.toThrow();
    const newerBytes = fs.readFileSync(newer);
    expect(() => openBackup(newerBytes, deriveKey(PASSPHRASE, backupSalt(newerBytes)))).toThrow(AppError);
    expect(() => openBackup(newerBytes, deriveKey(newPassphrase, backupSalt(newerBytes)))).not.toThrow();
  });

  it('is locked on a PC whose key file is missing, and unlocks only with the right passphrase', async () => {
    const first = createWorld();
    await first.service.setPassphrase(OWNER, { ownerPassword: OWNER_PASSWORD, passphrase: PASSPHRASE });
    first.service.createBackup('manual');

    const keysGone = new MemoryKeyStore();
    const second = new BackupService(first.db, {
      primaryDir: first.primaryDir,
      now: () => new Date(NOW),
      keys: keysGone,
      verifyOwnerPassword: async () => true,
    });
    expect(second.status().encryption).toBe('locked');
    expect(second.status().warnings).toContain(
      'Backups are locked on this PC. Enter the backup passphrase in Shop settings to unlock them.',
    );
    await expectAppError(() => second.unlock(OWNER, 'a wrong passphrase entirely'), 'INVALID_CREDENTIALS');
    await expectAppError(() => second.unlock(ADMIN, PASSPHRASE), 'FORBIDDEN');
    await expectAppError(
      () => second.setPassphrase(OWNER, { ownerPassword: OWNER_PASSWORD, passphrase: 'a new passphrase here' }),
      'CONFLICT',
    );

    const unlocked = await second.unlock(OWNER, PASSPHRASE);
    expect(unlocked.encryption).toBe('ready');
    expect(keysGone.load()).not.toBeNull();
    expect(second.createBackup('manual').primaryPath.endsWith('.scpbk')).toBe(true);
  });

  it('seals plaintext backups left by an upgrade, once a passphrase exists, and removes the plaintext', async () => {
    const { db, primaryDir, service } = createWorld();
    createVerifiedBackup(db, primaryDir, 'pre-migration', new Date(NOW));
    expect(fs.readdirSync(primaryDir).some((name) => name.startsWith('pre-migration-') && name.endsWith('.db'))).toBe(
      true,
    );

    await service.setPassphrase(OWNER, { ownerPassword: OWNER_PASSWORD, passphrase: PASSPHRASE });
    const names = fs.readdirSync(primaryDir);
    expect(names.some((name) => name.endsWith('.db'))).toBe(false);
    expect(names.filter((name) => name.startsWith('pre-migration-') && name.endsWith('.scpbk'))).toHaveLength(1);
  });
});
