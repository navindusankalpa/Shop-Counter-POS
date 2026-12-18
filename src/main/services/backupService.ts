import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { Principal } from '../../shared/auth';
import type { BackupRun, BackupStatus, BackupEncryption } from '../../shared/backup';
import { colomboDate } from '../../shared/reports';
import {
  BACKUP_EXTENSION,
  MIN_PASSPHRASE_LENGTH,
  backupSalt,
  deriveKey,
  newSalt,
  openBackup,
  sealBackup,
} from '../backup/backupCrypto';
import type { BackupKeyStore } from '../backup/keyStore';
import { verifyBackupFile } from '../db/backup';
import { AppError } from '../errors';
import { writeAudit } from './audit';

export const BACKUP_KINDS = ['daily', 'manual', 'day-close', 'pre-update', 'pre-restore'] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];

/** How many backups are kept in each folder. Older backups created by the app are deleted. */
export const BACKUP_RETENTION = 30;

const OLD_AFTER_MS = 2 * 24 * 60 * 60 * 1000;
const SECONDARY_UNAVAILABLE =
  'The second backup folder is not available. Connect the drive or choose another folder.';
const SET_PASSPHRASE = 'Set a backup passphrase in Shop settings. Backups are not made until you do.';
const LOCKED = 'Backups are locked on this PC. Enter the backup passphrase in Shop settings to unlock them.';
const PLAINTEXT_LEFT = 'Backups from an upgrade are not encrypted yet. Set a backup passphrase to encrypt them.';

/** Encrypted files the app writes, for example day-close-2026-12-16T03-00-00-000Z.scpbk. */
const BACKUP_FILE = new RegExp(
  `^(daily|manual|day-close|pre-update|pre-restore|pre-migration)-(\\d{4}-\\d{2}-\\d{2}T[\\d-]+Z)(?:-\\d+)?\\${BACKUP_EXTENSION}$`,
);
/** Plaintext copies left by an upgrade before a passphrase existed. They are sealed once one is set. */
const PLAIN_BACKUP_FILE = /^(pre-migration|daily|manual|day-close|pre-update|pre-restore)-(\d{4}-\d{2}-\d{2}T[\d-]+Z)(?:-\d+)?\.db$/;
const WORK_FILE = /^\.work-[0-9a-f]+\.db$/;

export interface BackupServiceOptions {
  readonly primaryDir: string;
  readonly now?: () => Date;
  /** Holds the current key on this PC. Without one, no backup can be made. */
  readonly keys?: BackupKeyStore;
  /** Checks the Owner's account password. Used before the passphrase is changed. */
  readonly verifyOwnerPassword?: (actorId: number, password: string) => Promise<boolean>;
}

const NO_KEYS: BackupKeyStore = { prime: async () => undefined, load: () => null, save: async () => undefined };

function isFolder(folder: string): boolean {
  try {
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

function sameFolder(left: string, right: string): boolean {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
}

function stampOf(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

function uniquePath(folder: string, prefix: string, stamp: string, extension: string): string {
  let candidate = path.join(folder, `${prefix}-${stamp}${extension}`);
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(folder, `${prefix}-${stamp}-${suffix}${extension}`);
    suffix += 1;
  }
  return candidate;
}

/** Deletes the oldest backups the app wrote in this folder, keeping the newest BACKUP_RETENTION. */
function pruneBackups(folder: string): void {
  const ours = fs
    .readdirSync(folder)
    .map((name) => ({ name, match: BACKUP_FILE.exec(name) }))
    .filter((item): item is { name: string; match: RegExpExecArray } => item.match !== null)
    .sort((left, right) => {
      const byStamp = right.match[2]!.localeCompare(left.match[2]!);
      return byStamp !== 0 ? byStamp : right.name.localeCompare(left.name);
    });
  for (const old of ours.slice(BACKUP_RETENTION)) {
    fs.rmSync(path.join(folder, old.name), { force: true });
  }
}

export class BackupService {
  private readonly db: Database.Database;
  private readonly primaryDir: string;
  private readonly now: () => Date;
  private readonly keys: BackupKeyStore;
  private readonly verifyOwnerPassword: (actorId: number, password: string) => Promise<boolean>;

  constructor(db: Database.Database, options: BackupServiceOptions) {
    this.db = db;
    this.primaryDir = options.primaryDir;
    this.now = options.now ?? (() => new Date());
    this.keys = options.keys ?? NO_KEYS;
    this.verifyOwnerPassword = options.verifyOwnerPassword ?? (async () => false);
    this.removeWorkFiles();
  }

  /**
   * Makes an encrypted backup in the main folder, then copies it to the second folder if one is set.
   * A failed main backup is an error. A missing or failed second folder only adds a warning,
   * so the shop never stops for it.
   */
  createBackup(kind: BackupKind): BackupRun {
    const key = this.requireKey();
    const now = this.now();
    const primaryPath = this.sealSnapshot(kind, key, now);
    this.record(kind, 'primary', primaryPath, now);
    pruneBackups(this.primaryDir);

    let secondaryPath: string | null = null;
    let warning: string | null = null;
    const secondaryDir = this.secondaryDir();
    if (secondaryDir !== null) {
      if (!isFolder(secondaryDir)) {
        warning = SECONDARY_UNAVAILABLE;
      } else {
        const copyPath = path.join(secondaryDir, path.basename(primaryPath));
        try {
          fs.copyFileSync(primaryPath, copyPath);
          openBackup(fs.readFileSync(copyPath), key.key);
          secondaryPath = copyPath;
          this.record(kind, 'secondary', copyPath, now);
          pruneBackups(secondaryDir);
        } catch {
          fs.rmSync(copyPath, { force: true });
          warning = 'The copy to the second backup folder failed. The main backup is safe.';
        }
      }
    }
    return { primaryPath, secondaryPath, warning };
  }

  /** One backup per Sri Lanka business day. Returns null when today's backup already exists or no passphrase is set. */
  ensureDailyBackup(): BackupRun | null {
    if (this.keys.load() === null) {
      return null;
    }
    this.sealPlaintextBackups();
    const today = colomboDate(this.now().toISOString());
    const last = this.db
      .prepare("SELECT MAX(created_at) AS at FROM backup_log WHERE kind = 'daily' AND folder = 'primary'")
      .get() as { at: string | null };
    if (last.at !== null && colomboDate(last.at) === today) {
      return null;
    }
    return this.createBackup('daily');
  }

  /**
   * Owner only. Sets the passphrase for new backups. Older backups keep the passphrase they were made with.
   * Changing a passphrase while backups are locked is refused, so an old passphrase cannot be lost by accident.
   */
  async setPassphrase(
    actor: Principal,
    input: { readonly ownerPassword: string; readonly passphrase: string },
  ): Promise<BackupStatus> {
    if (actor.role !== 'owner') {
      throw new AppError('FORBIDDEN', 'Only the Owner can set the backup passphrase.');
    }
    if (input.passphrase.trim().length < MIN_PASSPHRASE_LENGTH) {
      throw new AppError(
        'INVALID_INPUT',
        `The backup passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`,
      );
    }
    if (!(await this.verifyOwnerPassword(actor.id, input.ownerPassword))) {
      throw new AppError('INVALID_CREDENTIALS', 'The Owner password is not correct.');
    }
    if (this.keyState() === 'locked') {
      throw new AppError(
        'CONFLICT',
        'Unlock the backups with the current passphrase before setting a new one.',
      );
    }
    const now = this.now();
    const salt = newSalt();
    try {
      await this.keys.save(salt, deriveKey(input.passphrase, salt));
    } catch {
      throw new AppError('INTERNAL_ERROR', 'Backups cannot be protected on this PC. Check Windows security settings.');
    }
    writeAudit(this.db, now.toISOString(), actor.id, 'backup.passphrase_set', {});
    this.sealPlaintextBackups();
    return this.status();
  }

  /** Owner only. Opens the latest encrypted backup with the passphrase, then keeps the key on this PC. */
  async unlock(actor: Principal, passphrase: string): Promise<BackupStatus> {
    if (actor.role !== 'owner') {
      throw new AppError('FORBIDDEN', 'Only the Owner can unlock the backups.');
    }
    const latest = this.latestEncryptedBackup();
    if (latest === null) {
      throw new AppError('NOT_FOUND', 'No encrypted backup was found to check the passphrase against.');
    }
    const sealed = fs.readFileSync(latest);
    const salt = backupSalt(sealed);
    const key = deriveKey(passphrase, salt);
    openBackup(sealed, key);
    await this.keys.save(salt, key);
    writeAudit(this.db, this.now().toISOString(), actor.id, 'backup.unlocked', {});
    return this.status();
  }

  /** Seals any plaintext copies left by an upgrade, and removes the plaintext. Returns how many were sealed. */
  sealPlaintextBackups(): number {
    const key = this.keys.load();
    if (key === null || !isFolder(this.primaryDir)) {
      return 0;
    }
    let sealed = 0;
    for (const name of fs.readdirSync(this.primaryDir)) {
      const match = PLAIN_BACKUP_FILE.exec(name);
      if (!match) {
        continue;
      }
      const plainPath = path.join(this.primaryDir, name);
      try {
        verifyBackupFile(plainPath);
        const plain = fs.readFileSync(plainPath);
        const target = uniquePath(this.primaryDir, match[1]!, match[2]!, BACKUP_EXTENSION);
        fs.writeFileSync(target, sealBackup(plain, key.key, key.salt), { mode: 0o600 });
        openBackup(fs.readFileSync(target), key.key);
        fs.rmSync(plainPath, { force: true });
        sealed += 1;
      } catch {
        // A copy that cannot be read is left alone and reported in the status.
      }
    }
    return sealed;
  }

  status(): BackupStatus {
    const secondaryDir = this.secondaryDir();
    const secondaryAvailable = secondaryDir !== null && isFolder(secondaryDir);
    const last = (
      this.db
        .prepare("SELECT MAX(created_at) AS at FROM backup_log WHERE folder = 'primary'")
        .get() as { at: string | null }
    ).at;
    const backupOld = last === null || this.now().getTime() - Date.parse(last) > OLD_AFTER_MS;
    const encryption = this.keyState();

    const warnings: string[] = [];
    if (secondaryDir !== null && !secondaryAvailable) {
      warnings.push(SECONDARY_UNAVAILABLE);
    }
    if (encryption === 'none') {
      warnings.push(SET_PASSPHRASE);
      if (this.plaintextExists()) {
        warnings.push(PLAINTEXT_LEFT);
      }
    } else if (encryption === 'locked') {
      warnings.push(LOCKED);
    }
    if (last === null) {
      warnings.push('No backup has been made yet.');
    } else if (backupOld) {
      warnings.push('The last good backup is more than 2 days old.');
    }
    return {
      primaryDir: this.primaryDir,
      secondaryDir,
      secondaryAvailable,
      lastGoodBackupAt: last,
      backupOld,
      encryption,
      warnings,
    };
  }

  /** Owner only. Pass null to stop using a second folder. */
  setSecondaryFolder(actor: Principal, folder: string | null): BackupStatus {
    if (actor.role !== 'owner') {
      throw new AppError('FORBIDDEN', 'Only the Owner can choose the second backup folder.');
    }
    const now = this.now();
    const resolved = folder === null ? null : path.resolve(folder);
    if (resolved !== null) {
      if (!isFolder(resolved)) {
        throw new AppError(
          'NOT_FOUND',
          'That folder does not exist. Connect the drive or choose another folder.',
        );
      }
      if (sameFolder(resolved, this.primaryDir)) {
        throw new AppError(
          'CONFLICT',
          'The second backup folder must be different from the main backup folder.',
        );
      }
      try {
        fs.accessSync(resolved, fs.constants.W_OK);
      } catch {
        throw new AppError('NOT_ALLOWED', 'That folder cannot be written to. Choose another folder.');
      }
    }
    this.db
      .prepare('UPDATE backup_settings SET secondary_dir = ?, updated_at = ?, updated_by = ? WHERE id = 1')
      .run(resolved, now.toISOString(), actor.id);
    writeAudit(this.db, now.toISOString(), actor.id, 'backup.secondary_folder_changed', {
      folder: resolved,
    });
    return this.status();
  }

  private requireKey(): { readonly key: Buffer; readonly salt: Buffer } {
    const key = this.keys.load();
    if (key !== null) {
      return key;
    }
    throw new AppError('NOT_ALLOWED', this.keyState() === 'locked' ? LOCKED : SET_PASSPHRASE);
  }

  private keyState(): BackupEncryption {
    if (this.keys.load() !== null) {
      return 'ready';
    }
    return this.latestEncryptedBackup() !== null ? 'locked' : 'none';
  }

  private encryptedFiles(folder: string): string[] {
    if (!isFolder(folder)) {
      return [];
    }
    return fs
      .readdirSync(folder)
      .filter((name) => BACKUP_FILE.test(name))
      .map((name) => path.join(folder, name));
  }

  /** The newest encrypted backup in either folder, by the time in its name. */
  private latestEncryptedBackup(): string | null {
    const folders = [this.primaryDir, this.secondaryDir()].filter((item): item is string => item !== null);
    const files = folders.flatMap((folder) => this.encryptedFiles(folder));
    const stamped = files
      .map((file) => ({ file, stamp: BACKUP_FILE.exec(path.basename(file))?.[2] ?? '' }))
      .sort((left, right) => right.stamp.localeCompare(left.stamp));
    return stamped[0]?.file ?? null;
  }

  private plaintextExists(): boolean {
    return isFolder(this.primaryDir) && fs.readdirSync(this.primaryDir).some((name) => PLAIN_BACKUP_FILE.test(name));
  }

  /** Writes a verified, encrypted copy of the live database. The plaintext working copy is deleted. */
  private sealSnapshot(kind: BackupKind, key: { readonly key: Buffer; readonly salt: Buffer }, now: Date): string {
    const work = path.join(this.primaryDir, `.work-${crypto.randomBytes(6).toString('hex')}.db`);
    try {
      fs.mkdirSync(this.primaryDir, { recursive: true, mode: 0o700 });
      this.db.exec(`VACUUM INTO '${work.replace(/'/g, "''")}'`);
      verifyBackupFile(work);
      const plain = fs.readFileSync(work);
      const target = uniquePath(this.primaryDir, kind, stampOf(now), BACKUP_EXTENSION);
      fs.writeFileSync(target, sealBackup(plain, key.key, key.salt), { mode: 0o600 });
      if (!openBackup(fs.readFileSync(target), key.key).equals(plain)) {
        fs.rmSync(target, { force: true });
        throw new Error('The encrypted backup did not match the database.');
      }
      return target;
    } catch {
      throw new AppError(
        'INTERNAL_ERROR',
        'The backup could not be made. Check the backup folder and free disk space, then try again.',
      );
    } finally {
      fs.rmSync(work, { force: true });
    }
  }

  private removeWorkFiles(): void {
    if (!isFolder(this.primaryDir)) {
      return;
    }
    for (const name of fs.readdirSync(this.primaryDir)) {
      if (WORK_FILE.test(name)) {
        fs.rmSync(path.join(this.primaryDir, name), { force: true });
      }
    }
  }

  private secondaryDir(): string | null {
    const row = this.db.prepare('SELECT secondary_dir AS dir FROM backup_settings WHERE id = 1').get() as {
      dir: string | null;
    };
    return row.dir;
  }

  private record(kind: BackupKind, folder: 'primary' | 'secondary', filePath: string, now: Date): void {
    this.db
      .prepare(
        `INSERT INTO backup_log (created_at, kind, folder, file_path, size_bytes, verified)
         VALUES (?, ?, ?, ?, ?, 1)`,
      )
      .run(now.toISOString(), kind, folder, filePath, fs.statSync(filePath).size);
  }
}
