import type Database from 'better-sqlite3';
import { closeDatabase, openDatabase } from './database';
import { applyMigrations, getSchemaVersion, type MigrationRecord } from './migrate';
import { resolveBackupsDir, resolveDatabasePath } from './paths';

export interface AppDatabaseOptions {
  readonly dataDir: string;
  readonly migrationsDir: string;
  readonly backupDir?: string;
  readonly now?: () => Date;
}

export type IntegrityCheck = 'ok' | 'skipped';

export interface AppDatabase {
  readonly db: Database.Database;
  readonly databasePath: string;
  readonly appliedMigrations: MigrationRecord[];
  readonly backupPath: string | null;
  readonly schemaVersion: number;
  readonly integrityCheck: IntegrityCheck;
}

export function openAppDatabase(options: AppDatabaseOptions): AppDatabase {
  const databasePath = resolveDatabasePath(options.dataDir);
  const db = openDatabase(databasePath);

  try {
    const migrationOptions = {
      migrationsDir: options.migrationsDir,
      backupDir: options.backupDir ?? resolveBackupsDir(options.dataDir),
      ...(options.now ? { now: options.now } : {}),
    };
    const migrationResult = applyMigrations(db, migrationOptions);
    const schemaVersion = getSchemaVersion(db);

    const marker = db
      .prepare("SELECT value FROM app_meta WHERE key = 'clean_shutdown'")
      .get() as { value: string } | undefined;

    let integrityCheck: IntegrityCheck = 'skipped';
    if (marker?.value === '0') {
      const result = db.pragma('quick_check', { simple: true });
      if (result !== 'ok') {
        throw new Error(
          'The local database failed its integrity check. Restore the latest backup or contact support before continuing.',
        );
      }
      integrityCheck = 'ok';
    }

    db.prepare(
      "INSERT INTO app_meta (key, value) VALUES ('clean_shutdown', '0') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run();

    return {
      db,
      databasePath,
      appliedMigrations: migrationResult.applied,
      backupPath: migrationResult.backupPath,
      schemaVersion,
      integrityCheck,
    };
  } catch (error) {
    closeDatabase(db);
    throw error;
  }
}

export function closeAppDatabase(db: Database.Database): void {
  if (!db.open) {
    return;
  }
  try {
    const hasMeta = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'app_meta'")
      .get();
    if (hasMeta) {
      db.prepare(
        "INSERT INTO app_meta (key, value) VALUES ('clean_shutdown', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run();
    }
  } finally {
    closeDatabase(db);
  }
}
