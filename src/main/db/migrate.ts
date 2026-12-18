import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { createVerifiedBackup } from './backup';

export interface MigrationRecord {
  readonly version: number;
  readonly name: string;
  readonly appliedAt: string;
}

export interface MigrationOptions {
  readonly migrationsDir: string;
  readonly backupDir: string;
  readonly now?: () => Date;
}

export interface MigrationResult {
  readonly applied: MigrationRecord[];
  readonly backupPath: string | null;
}

interface MigrationFile {
  readonly version: number;
  readonly name: string;
  readonly filename: string;
  readonly sql: string;
}

const MIGRATION_FILENAME = /^(\d{4})_([a-z0-9_]+)\.sql$/;

function loadMigrations(migrationsDir: string): MigrationFile[] {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations folder not found: ${migrationsDir}`);
  }

  const files: MigrationFile[] = [];
  const versions = new Set<number>();

  for (const filename of fs.readdirSync(migrationsDir).sort()) {
    if (!filename.endsWith('.sql')) {
      continue;
    }
    const match = MIGRATION_FILENAME.exec(filename);
    if (!match) {
      throw new Error(
        `Invalid migration filename "${filename}". Expected NNNN_name.sql with lowercase letters, digits or underscores.`,
      );
    }
    const version = Number.parseInt(match[1] as string, 10);
    const name = match[2] as string;
    if (versions.has(version)) {
      throw new Error(`Duplicate migration version ${version} in "${filename}"`);
    }
    versions.add(version);
    files.push({
      version,
      name,
      filename,
      sql: fs.readFileSync(path.join(migrationsDir, filename), 'utf8'),
    });
  }

  files.sort((a, b) => a.version - b.version);
  return files;
}

function ensureSchemaMigrationsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);
}

export function applyMigrations(
  db: Database.Database,
  options: MigrationOptions,
): MigrationResult {
  const now = options.now ?? (() => new Date());
  const files = loadMigrations(options.migrationsDir);
  ensureSchemaMigrationsTable(db);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations ORDER BY version')
    .all() as { version: number }[];
  const appliedVersions = new Set(appliedRows.map((row) => row.version));

  const maxCodeVersion = files.reduce((max, file) => Math.max(max, file.version), 0);
  const maxDbVersion = appliedRows.reduce((max, row) => Math.max(max, row.version), 0);
  if (maxDbVersion > maxCodeVersion) {
    throw new Error(
      `Database schema version ${maxDbVersion} is newer than this app supports (${maxCodeVersion}). Install the newer version of the app.`,
    );
  }

  const knownVersions = new Set(files.map((file) => file.version));
  for (const version of appliedVersions) {
    if (!knownVersions.has(version)) {
      throw new Error(
        `Database schema version ${version} has no matching migration file. Install the correct version of the app.`,
      );
    }
  }

  const pending = files.filter((file) => !appliedVersions.has(file.version));
  if (pending.length === 0) {
    return { applied: [], backupPath: null };
  }

  let backupPath: string | null = null;
  if (appliedVersions.size > 0) {
    backupPath = createVerifiedBackup(db, options.backupDir, 'pre-migration', now());
  }

  const applied: MigrationRecord[] = [];
  const insert = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
  );

  for (const migration of pending) {
    const appliedAt = now().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(migration.sql);
      insert.run(migration.version, migration.name, appliedAt);
      db.exec('COMMIT');
      applied.push({ version: migration.version, name: migration.name, appliedAt });
    } catch (error) {
      if (db.inTransaction) {
        db.exec('ROLLBACK');
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Migration ${migration.filename} failed: ${reason}`, { cause: error });
    }
  }

  return { applied, backupPath };
}

export function getSchemaVersion(db: Database.Database): number {
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (!table) {
    return 0;
  }
  const applied = db
    .prepare('SELECT MAX(version) AS version FROM schema_migrations')
    .get() as { version: number | null };
  return applied.version ?? 0;
}
