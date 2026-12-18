import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

function formatBackupStamp(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

function uniqueBackupPath(backupDir: string, prefix: string, now: Date): string {
  const stamp = formatBackupStamp(now);
  let candidate = path.join(backupDir, `${prefix}-${stamp}.db`);
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(backupDir, `${prefix}-${stamp}-${suffix}.db`);
    suffix += 1;
  }
  return candidate;
}

/**
 * Writes a consistent snapshot with VACUUM INTO and verifies it with an
 * integrity check before returning the path.
 */
export function createVerifiedBackup(
  db: Database.Database,
  backupDir: string,
  prefix: string,
  now: Date,
): string {
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const backupPath = uniqueBackupPath(backupDir, prefix, now);
  const escaped = backupPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);
  verifyBackupFile(backupPath);
  return backupPath;
}

/** Throws unless the file opens and passes SQLite's integrity check. */
export function verifyBackupFile(filePath: string): void {
  const backup = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    const result = backup.pragma('integrity_check', { simple: true });
    if (result !== 'ok') {
      throw new Error(`Backup integrity check failed for ${path.basename(filePath)}`);
    }
  } finally {
    backup.close();
  }
}
