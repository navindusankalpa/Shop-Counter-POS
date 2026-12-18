import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { BackupService, BACKUP_RETENTION } from '../../src/main/services/backupService';
import { DayService } from '../../src/main/services/dayService';
import { deriveKey, newSalt } from '../../src/main/backup/backupCrypto';
import { closeDaySchema, openDaySchema } from '../../src/shared/day';
import type { Principal } from '../../src/shared/auth';
import type { Permission } from '../../src/shared/permissions';
import { createTestDatabase, expectAppError } from './testSupport';

const openDbs: Database.Database[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close();
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `shopcounter-${name}-`));
  tempDirs.push(dir);
  return dir;
}

const NOW = '2026-12-16T03:00:00.000Z';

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

function principal(id: number, role: Principal['role'], permissions: Permission[] = []): Principal {
  return {
    id,
    name: role,
    username: role,
    role,
    permissions: new Set(permissions),
    discountLimitPercent: null,
  };
}

const OWNER = principal(1, 'owner');
const ADMIN = principal(2, 'admin', ['users.manage']);

function createWorld(startIso = NOW) {
  const db = createTestDatabase();
  openDbs.push(db);
  seedOwner(db);
  const primaryDir = makeTempDir('backups');
  let current = Date.parse(startIso);
  const now = (): Date => new Date(current);
  const service = new BackupService(db, { primaryDir, now, keys: presetKeys(), verifyOwnerPassword: ownerCheck });
  return {
    db,
    primaryDir,
    service,
    advanceMs(ms: number): void {
      current += ms;
    },
  };
}

function backupFiles(dir: string): string[] {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.scpbk')).sort();
}

function presetKeys() {
  const salt = newSalt();
  const stored = { salt, key: deriveKey('test passphrase for backups', salt) };
  return { prime: async () => undefined, load: () => stored, save: async () => undefined };
}

const ownerCheck = async () => true;

describe('backups', () => {
  it('writes a verified backup to the main folder and records it', () => {
    const { db, primaryDir, service } = createWorld();
    const run = service.createBackup('manual');
    expect(run.primaryPath.startsWith(primaryDir)).toBe(true);
    expect(fs.existsSync(run.primaryPath)).toBe(true);
    expect(run.secondaryPath).toBeNull();
    expect(run.warning).toBeNull();

    const rows = db.prepare('SELECT kind, folder, verified FROM backup_log').all();
    expect(rows).toEqual([{ kind: 'manual', folder: 'primary', verified: 1 }]);
    expect(service.status().lastGoodBackupAt).toBe(NOW);
  });

  it('copies every backup to the second folder and verifies the copy', () => {
    const { db, service } = createWorld();
    const usb = makeTempDir('usb');
    service.setSecondaryFolder(OWNER, usb);

    const run = service.createBackup('day-close');
    expect(run.secondaryPath).not.toBeNull();
    expect(path.dirname(run.secondaryPath ?? '')).toBe(usb);
    expect(backupFiles(usb)).toEqual([path.basename(run.primaryPath)]);

    const rows = db
      .prepare('SELECT folder, verified FROM backup_log ORDER BY folder')
      .all();
    expect(rows).toEqual([
      { folder: 'primary', verified: 1 },
      { folder: 'secondary', verified: 1 },
    ]);
  });

  it('keeps the main backup and warns when the second folder is missing, without failing the shop', () => {
    const { service, primaryDir } = createWorld();
    const usb = makeTempDir('usb');
    service.setSecondaryFolder(OWNER, usb);
    fs.rmSync(usb, { recursive: true, force: true });

    const run = service.createBackup('day-close');
    expect(fs.existsSync(run.primaryPath)).toBe(true);
    expect(path.dirname(run.primaryPath)).toBe(primaryDir);
    expect(run.secondaryPath).toBeNull();
    expect(run.warning).toContain('second backup folder is not available');

    const status = service.status();
    expect(status.secondaryAvailable).toBe(false);
    expect(status.warnings.some((message) => message.includes('second backup folder is not available'))).toBe(true);
  });

  it('refuses a second folder that is the main folder or does not exist', async () => {
    const { service, primaryDir } = createWorld();
    await expectAppError(() => service.setSecondaryFolder(OWNER, primaryDir), 'CONFLICT');
    await expectAppError(
      () => service.setSecondaryFolder(OWNER, path.join(primaryDir, 'no-such-folder')),
      'NOT_FOUND',
    );
  });

  it('lets only the Owner choose the second folder', async () => {
    const { service } = createWorld();
    const usb = makeTempDir('usb');
    await expectAppError(() => service.setSecondaryFolder(ADMIN, usb), 'FORBIDDEN');
    expect(service.status().secondaryDir).toBeNull();
  });

  it('keeps the newest backups and deletes older ones, but never touches other files', () => {
    const { service, primaryDir, advanceMs } = createWorld();
    fs.writeFileSync(path.join(primaryDir, 'notes.txt'), 'keep me');
    fs.writeFileSync(path.join(primaryDir, 'shop-user-copy.db'), 'not ours');

    const created: string[] = [];
    for (let index = 0; index < BACKUP_RETENTION + 2; index += 1) {
      created.push(path.basename(service.createBackup('manual').primaryPath));
      advanceMs(60_000);
    }

    const kept = backupFiles(primaryDir).filter((name) => name !== 'shop-user-copy.db');
    expect(kept).toHaveLength(BACKUP_RETENTION);
    expect(kept).toEqual(created.slice(-BACKUP_RETENTION).sort());
    expect(fs.existsSync(path.join(primaryDir, 'notes.txt'))).toBe(true);
    expect(fs.existsSync(path.join(primaryDir, 'shop-user-copy.db'))).toBe(true);
  });

  it('makes one daily backup per Sri Lanka business day', () => {
    const { service, advanceMs } = createWorld('2026-12-16T03:00:00.000Z');
    expect(service.ensureDailyBackup()).not.toBeNull();
    advanceMs(3 * 60 * 60 * 1000);
    expect(service.ensureDailyBackup()).toBeNull();
    advanceMs(24 * 60 * 60 * 1000);
    expect(service.ensureDailyBackup()).not.toBeNull();
  });

  it('warns when there is no backup yet or the last good backup is more than two days old', () => {
    const { service, advanceMs } = createWorld();
    expect(service.status().warnings).toContain('No backup has been made yet.');

    service.createBackup('manual');
    expect(service.status().backupOld).toBe(false);

    advanceMs(3 * 24 * 60 * 60 * 1000);
    const status = service.status();
    expect(status.backupOld).toBe(true);
    expect(status.warnings).toContain('The last good backup is more than 2 days old.');
  });

  it('records the day-close backup in the log when the day is closed through the backup service', () => {
    const { db, service, primaryDir } = createWorld();
    const day = new DayService(db, { now: () => new Date(NOW), backups: service });
    day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 500_000 }));
    const closed = day.closeDay(
      OWNER,
      closeDaySchema.parse({ counts: [{ denominationCents: 500_000, count: 1 }], closeNote: '' }),
    );
    expect(closed.backupPath).not.toBeNull();
    expect(path.dirname(closed.backupPath ?? '')).toBe(primaryDir);
    const kinds = db.prepare('SELECT kind FROM backup_log').pluck().all();
    expect(kinds).toEqual(['day-close']);
  });
  it('reports a clear error and records nothing when the main folder cannot be written', async () => {
    const { db, service, primaryDir } = createWorld();
    const blocked = path.join(primaryDir, 'blocked');
    fs.writeFileSync(blocked, 'a file, not a folder');
    const blockedService = new BackupService(db, {
      primaryDir: blocked,
      now: () => new Date(NOW),
      keys: presetKeys(),
    });
    await expectAppError(() => blockedService.createBackup('manual'), 'INTERNAL_ERROR');
    const count = db.prepare('SELECT COUNT(*) AS count FROM backup_log').get() as { count: number };
    expect(count.count).toBe(0);
    expect(service.status().lastGoodBackupAt).toBeNull();
  });
});
