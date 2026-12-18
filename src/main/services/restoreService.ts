import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Principal } from '../../shared/auth';
import { BACKUP_EXTENSION, backupSalt, deriveKey, openBackup } from '../backup/backupCrypto';
import type { BackupKeyStore } from '../backup/keyStore';
import { verifyBackupFile } from '../db/backup';
import { resolveDatabasePath } from '../db/paths';
import { AppError } from '../errors';
import type { SecretHasher } from './hasher';
import { writeAudit } from './audit';
import type { BackupService } from './backupService';

export const PENDING_RESTORE_FILE = 'pending-restore.db';
const PENDING_MARKER_FILE = 'pending-restore.json';

export interface BackupFileInfo {
  readonly schemaVersion: number;
}

export interface StagedRestore {
  readonly backupName: string;
  readonly safetyBackupPath: string;
}

export type RestoreOutcome =
  | { readonly status: 'none' }
  | { readonly status: 'applied'; readonly backupName: string; readonly safetyName: string }
  | { readonly status: 'refused'; readonly reason: string };

interface PendingMarker {
  readonly backupName: string;
  readonly safetyName: string;
}

const KEY_FAILED_ATTEMPTS = 'restore.failed_attempts';
const KEY_LOCKED_UNTIL = 'restore.locked_until';
const MAX_WRONG_SECRETS = 5;
const LOCK_MINUTES = 15;

/** The highest migration number the app ships, so it never opens a newer database. */
export function latestSchemaVersion(migrationsDir: string): number {
  const versions = fs
    .readdirSync(migrationsDir)
    .map((name) => /^(\d{4})_.*\.sql$/.exec(name))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => Number(match[1]));
  return Math.max(...versions);
}

/** Checks that a plaintext database file is a readable, undamaged Shop Counter database this app can restore. */
export function inspectBackupFile(filePath: string, maxSchemaVersion: number): BackupFileInfo {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new AppError('NOT_FOUND', 'That backup file does not exist.');
  }
  const damaged = 'That backup is damaged and cannot be restored.';
  let db: Database.Database;
  try {
    db = new Database(filePath, { readonly: true, fileMustExist: true });
  } catch {
    throw new AppError('INVALID_INPUT', damaged);
  }
  try {
    if (db.pragma('integrity_check', { simple: true }) !== 'ok') {
      throw new AppError('INVALID_INPUT', damaged);
    }
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[],
    );
    const version = tables.has('schema_migrations')
      ? (db.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get() as number | null)
      : null;
    if (!tables.has('users') || !tables.has('shop_settings') || version === null) {
      throw new AppError('INVALID_INPUT', 'That file is not a Shop Counter backup.');
    }
    if (version > maxSchemaVersion) {
      throw new AppError(
        'CONFLICT',
        'This backup was made by a newer version of Shop Counter POS. Update the app before restoring it.',
      );
    }
    return { schemaVersion: version };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError('INVALID_INPUT', damaged);
  } finally {
    db.close();
  }
}

export interface RestoreServiceOptions {
  readonly dataDir: string;
  readonly hasher: SecretHasher;
  readonly maxSchemaVersion: number;
  readonly keys: BackupKeyStore;
  readonly now?: () => Date;
}

/**
 * Restore is staged, not done in place. The Owner's password and the backup passphrase are checked, the
 * backup is decrypted into a pending file, a safety backup of the current data is taken, and the app restarts.
 * applyPendingRestore then swaps the files before the database is opened.
 */
export class RestoreService {
  private readonly db: Database.Database;
  private readonly backups: BackupService;
  private readonly options: RestoreServiceOptions;
  private readonly now: () => Date;

  constructor(db: Database.Database, backups: BackupService, options: RestoreServiceOptions) {
    this.db = db;
    this.backups = backups;
    this.options = options;
    this.now = options.now ?? (() => new Date());
  }

  async stageRestore(
    actor: Principal,
    input: { readonly password: string; readonly passphrase: string; readonly backupPath: string },
  ): Promise<StagedRestore> {
    if (actor.role !== 'owner') {
      throw new AppError('FORBIDDEN', 'Only the Owner can restore a backup.');
    }
    const lockedUntil = this.stored(KEY_LOCKED_UNTIL);
    if (lockedUntil !== null && this.now().getTime() < Date.parse(lockedUntil)) {
      throw new AppError(
        'RATE_LIMITED',
        'Too many wrong passwords or passphrases. Wait 15 minutes before trying to restore again.',
      );
    }
    const owner = this.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(actor.id) as
      | { password_hash: string }
      | undefined;
    if (!owner || !(await this.options.hasher.verify(owner.password_hash, input.password))) {
      this.recordWrongSecret(actor.id);
      throw new AppError('INVALID_CREDENTIALS', 'The Owner password is not correct.');
    }
    if (path.extname(input.backupPath).toLowerCase() !== BACKUP_EXTENSION) {
      throw new AppError('INVALID_INPUT', `Choose a Shop Counter backup file (${BACKUP_EXTENSION}).`);
    }
    if (!fs.existsSync(input.backupPath)) {
      throw new AppError('NOT_FOUND', 'That backup file does not exist.');
    }

    const sealed = fs.readFileSync(input.backupPath);
    const salt = backupSalt(sealed);
    const key = deriveKey(input.passphrase, salt);
    let plain: Buffer;
    try {
      plain = openBackup(sealed, key);
    } catch {
      this.recordWrongSecret(actor.id);
      throw new AppError(
        'INVALID_CREDENTIALS',
        'The backup passphrase is not correct, or the backup file is damaged.',
      );
    }
    this.remove(KEY_FAILED_ATTEMPTS);
    this.remove(KEY_LOCKED_UNTIL);

    const pending = path.join(this.options.dataDir, PENDING_RESTORE_FILE);
    try {
      fs.writeFileSync(pending, plain);
      verifyBackupFile(pending);
      inspectBackupFile(pending, this.options.maxSchemaVersion);
    } catch (error) {
      fs.rmSync(pending, { force: true });
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError('INVALID_INPUT', 'That backup is damaged and cannot be restored.');
    }

    try {
      await this.options.keys.save(salt, key);
    } catch {
      fs.rmSync(pending, { force: true });
      throw new AppError('INTERNAL_ERROR', 'Backups cannot be protected on this PC. Nothing was changed.');
    }

    let safety: { readonly primaryPath: string };
    try {
      safety = this.backups.createBackup('pre-restore');
    } catch (error) {
      fs.rmSync(pending, { force: true });
      throw error;
    }

    const backupName = path.basename(input.backupPath);
    const safetyName = path.basename(safety.primaryPath);
    const marker: PendingMarker = { backupName, safetyName };
    fs.writeFileSync(path.join(this.options.dataDir, PENDING_MARKER_FILE), JSON.stringify(marker));
    writeAudit(this.db, this.now().toISOString(), actor.id, 'backup.restore_staged', {
      backup: backupName,
      safetyBackup: safetyName,
    });
    return { backupName, safetyBackupPath: safety.primaryPath };
  }

  private recordWrongSecret(actorId: number): void {
    const now = this.now();
    writeAudit(this.db, now.toISOString(), actorId, 'backup.restore_password_failed', {});
    const failures = Number(this.stored(KEY_FAILED_ATTEMPTS) ?? '0') + 1;
    if (failures >= MAX_WRONG_SECRETS) {
      this.remove(KEY_FAILED_ATTEMPTS);
      this.store(KEY_LOCKED_UNTIL, new Date(now.getTime() + LOCK_MINUTES * 60 * 1000).toISOString());
    } else {
      this.store(KEY_FAILED_ATTEMPTS, String(failures));
    }
  }

  private stored(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  private store(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  private remove(key: string): void {
    this.db.prepare('DELETE FROM app_meta WHERE key = ?').run(key);
  }
}

function removeIfExists(filePath: string): void {
  fs.rmSync(filePath, { force: true });
}

/**
 * Called at startup, before the database is opened. Swaps in a staged restore if there is one.
 * A staged file that fails its check is removed and the live database is kept.
 */
export function applyPendingRestore(dataDir: string, maxSchemaVersion: number): RestoreOutcome {
  const pending = path.join(dataDir, PENDING_RESTORE_FILE);
  const markerPath = path.join(dataDir, PENDING_MARKER_FILE);
  if (!fs.existsSync(pending)) {
    return { status: 'none' };
  }

  const marker: PendingMarker = fs.existsSync(markerPath)
    ? (JSON.parse(fs.readFileSync(markerPath, 'utf8')) as PendingMarker)
    : { backupName: 'unknown', safetyName: 'unknown' };

  try {
    inspectBackupFile(pending, maxSchemaVersion);
  } catch (error) {
    removeIfExists(pending);
    removeIfExists(markerPath);
    const reason = error instanceof AppError ? error.message : 'The staged backup could not be checked.';
    return { status: 'refused', reason };
  }

  const live = resolveDatabasePath(dataDir);
  const replaced = `${live}.replaced`;
  if (fs.existsSync(live)) {
    fs.renameSync(live, replaced);
  }
  for (const suffix of ['-wal', '-shm']) {
    removeIfExists(`${live}${suffix}`);
  }
  try {
    fs.renameSync(pending, live);
  } catch (error) {
    if (fs.existsSync(replaced)) {
      fs.renameSync(replaced, live);
    }
    throw error;
  }
  removeIfExists(replaced);
  removeIfExists(markerPath);
  return { status: 'applied', backupName: marker.backupName, safetyName: marker.safetyName };
}
