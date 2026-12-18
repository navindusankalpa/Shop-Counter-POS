import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { closeAppDatabase, openAppDatabase } from '../../src/main/db/appDatabase';
import { closeDatabase, openDatabase } from '../../src/main/db/database';
import { applyMigrations } from '../../src/main/db/migrate';
import { resolveDataDir, resolveDatabasePath } from '../../src/main/db/paths';

const realMigrationsDir = path.resolve(process.cwd(), 'migrations');
const tempDirs: string[] = [];
const openMemoryDbs: Array<ReturnType<typeof openDatabase>> = [];
const PHASE2_NOW = '2026-12-16T10:00:00.000Z';

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shopcounter-test-'));
  tempDirs.push(dir);
  return dir;
}

function writeMigration(dir: string, filename: string, sql: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), sql, 'utf8');
}

afterEach(() => {
  for (const db of openMemoryDbs.splice(0)) {
    if (db.open) {
      db.close();
    }
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function openPhase2Db() {
  const db = openDatabase(':memory:');
  applyMigrations(db, {
    migrationsDir: realMigrationsDir,
    backupDir: path.join(os.tmpdir(), 'shopcounter-unused-test-backups'),
  });
  openMemoryDbs.push(db);
  return db;
}

interface InsertUserOptions {
  readonly name?: string;
  readonly username?: string;
  readonly role?: 'owner' | 'admin' | 'user';
  readonly active?: number;
  readonly recovery?: string | null;
}

function insertUser(db: ReturnType<typeof openDatabase>, options: InsertUserOptions = {}): number {
  const role = options.role ?? 'owner';
  const recovery =
    options.recovery !== undefined ? options.recovery : role === 'owner' ? 'recovery-hash' : null;
  const result = db
    .prepare(
      `INSERT INTO users
        (name, username, role, password_hash, pin_hash, recovery_code_hash, active, created_at, updated_at)
       VALUES (?, ?, ?, 'password-hash', 'pin-hash', ?, ?, ?, ?)`,
    )
    .run(
      options.name ?? 'Test User',
      options.username ?? role,
      role,
      recovery,
      options.active ?? 1,
      PHASE2_NOW,
      PHASE2_NOW,
    );
  return Number(result.lastInsertRowid);
}

describe('resolveDataDir', () => {
  it('resolves the data folder under LOCALAPPDATA on Windows', () => {
    const dir = resolveDataDir(
      { LOCALAPPDATA: 'C:\\Users\\Nimal\\AppData\\Local' },
      'win32',
      'C:\\Users\\Nimal',
    );

    expect(dir).toBe(
      path.win32.join('C:\\Users\\Nimal\\AppData\\Local', 'ShopCounterPOS', 'data'),
    );
    expect(resolveDatabasePath(dir)).toBe(
      path.win32.join(dir, 'shop.db'),
    );
  });

  it('falls back to the user profile when LOCALAPPDATA is missing', () => {
    const dir = resolveDataDir({}, 'win32', 'C:\\Users\\Nimal');

    expect(dir).toBe(
      path.win32.join('C:\\Users\\Nimal', 'AppData', 'Local', 'ShopCounterPOS', 'data'),
    );
  });

  it('allows an explicit data directory override', () => {
    const dir = resolveDataDir(
      { SHOPCOUNTER_DATA_DIR: 'D:\\pos-test-data', LOCALAPPDATA: 'C:\\Users\\Nimal\\AppData\\Local' },
      'win32',
      'C:\\Users\\Nimal',
    );

    expect(dir).toBe(path.resolve('D:\\pos-test-data'));
  });
});

describe('migrations', () => {
  it('creates the database with the required pragmas and applies all migrations', () => {
    const dataDir = makeTempDir();
    const appDb = openAppDatabase({ dataDir, migrationsDir: realMigrationsDir });

    expect(appDb.db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(appDb.db.pragma('synchronous', { simple: true })).toBe(2);
    expect(appDb.db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(appDb.db.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(appDb.db.pragma('wal_autocheckpoint', { simple: true })).toBe(1000);

    const tables = appDb.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).toEqual(
      expect.arrayContaining([
        'app_meta',
        'schema_migrations',
        'users',
        'user_permissions',
        'sessions',
        'shop_settings',
        'audit_log',
        'categories',
        'suppliers',
        'products',
        'goods_receipts',
        'goods_receipt_lines',
        'stock_movements',
        'counters',
        'business_days',
        'cash_movements',
        'held_bills',
        'sales',
        'sale_lines',
        'payments',
        'printer_settings',
        'returns',
        'return_lines',
        'invoice_counters',
        'tax_invoices',
      ]),
    );

    const applied = appDb.db
      .prepare('SELECT version, name FROM schema_migrations ORDER BY version')
      .all();
    expect(applied).toEqual([
      { version: 1, name: 'init' },
      { version: 2, name: 'phase2_auth_shop' },
      { version: 3, name: 'phase3_products_stock' },
      { version: 4, name: 'phase4_billing_day' },
      { version: 5, name: 'phase5_printing' },
      { version: 6, name: 'phase6_returns_invoices' },
      { version: 7, name: 'phase8_backup' },
      { version: 8, name: 'phase9_indexes' },
      { version: 9, name: 'units' },
      { version: 10, name: 'receipt_history' },
    ]);
    expect(appDb.schemaVersion).toBe(10);
    expect(appDb.appliedMigrations).toHaveLength(10);

    closeAppDatabase(appDb.db);
  });

  it('applies each migration once across repeated opens', () => {
    const dataDir = makeTempDir();
    const migrationsDir = makeTempDir();
    writeMigration(migrationsDir, '0001_init.sql', 'CREATE TABLE a (id INTEGER PRIMARY KEY);');
    writeMigration(migrationsDir, '0002_more.sql', 'CREATE TABLE b (id INTEGER PRIMARY KEY);');

    const dbPath = path.join(dataDir, 'shop.db');
    const first = openDatabase(dbPath);
    const firstResult = applyMigrations(first, {
      migrationsDir,
      backupDir: path.join(dataDir, 'backups'),
    });
    expect(firstResult.applied.map((m) => m.version)).toEqual([1, 2]);
    closeDatabase(first);

    const second = openDatabase(dbPath);
    const secondResult = applyMigrations(second, {
      migrationsDir,
      backupDir: path.join(dataDir, 'backups'),
    });
    expect(secondResult.applied).toEqual([]);
    expect(secondResult.backupPath).toBeNull();
    const count = second
      .prepare('SELECT COUNT(*) AS count FROM schema_migrations')
      .get() as { count: number };
    expect(count.count).toBe(2);
    closeDatabase(second);
  });

  it('rejects malformed migration filenames and duplicate versions', () => {
    const dataDir = makeTempDir();
    const migrationsDir = makeTempDir();
    writeMigration(migrationsDir, '1_bad.sql', 'SELECT 1;');
    const db = openDatabase(path.join(dataDir, 'shop.db'));
    expect(() =>
      applyMigrations(db, { migrationsDir, backupDir: path.join(dataDir, 'backups') }),
    ).toThrow(/filename/i);
    closeDatabase(db);

    const duplicateDir = makeTempDir();
    writeMigration(duplicateDir, '0001_a.sql', 'SELECT 1;');
    writeMigration(duplicateDir, '0001_b.sql', 'SELECT 1;');
    const db2 = openDatabase(path.join(dataDir, 'shop2.db'));
    expect(() =>
      applyMigrations(db2, { migrationsDir: duplicateDir, backupDir: path.join(dataDir, 'backups') }),
    ).toThrow(/duplicate/i);
    closeDatabase(db2);
  });

  it('rolls back a failing migration completely', () => {
    const dataDir = makeTempDir();
    const migrationsDir = makeTempDir();
    writeMigration(migrationsDir, '0001_init.sql', 'CREATE TABLE a (id INTEGER PRIMARY KEY);');
    writeMigration(
      migrationsDir,
      '0002_broken.sql',
      'CREATE TABLE b (id INTEGER PRIMARY KEY); INSERT INTO missing_table (id) VALUES (1);',
    );

    const db = openDatabase(path.join(dataDir, 'shop.db'));
    expect(() =>
      applyMigrations(db, { migrationsDir, backupDir: path.join(dataDir, 'backups') }),
    ).toThrow(/0002_broken\.sql/);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).not.toContain('b');
    const applied = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
    expect(applied).toEqual([{ version: 1 }]);
    expect(db.inTransaction).toBe(false);
    closeDatabase(db);
  });

  it('takes an integrity-checked backup before upgrading an existing database', () => {
    const dataDir = makeTempDir();
    const migrationsDir = makeTempDir();
    const backupDir = path.join(dataDir, 'backups');
    writeMigration(migrationsDir, '0001_init.sql', 'CREATE TABLE a (id INTEGER PRIMARY KEY, value TEXT);');
    const dbPath = path.join(dataDir, 'shop.db');

    const db = openDatabase(dbPath);
    applyMigrations(db, { migrationsDir, backupDir });
    db.prepare('INSERT INTO a (value) VALUES (?)').run('before-upgrade');

    writeMigration(migrationsDir, '0002_more.sql', 'CREATE TABLE b (id INTEGER PRIMARY KEY);');
    const result = applyMigrations(db, {
      migrationsDir,
      backupDir,
      now: () => new Date('2026-12-16T10:00:00.000Z'),
    });

    expect(result.applied.map((m) => m.version)).toEqual([2]);
    expect(result.backupPath).toBeTruthy();
    expect(fs.existsSync(result.backupPath as string)).toBe(true);
    expect(path.basename(result.backupPath as string)).toContain('2026-12-16');

    const backup = new Database(result.backupPath as string, { readonly: true });
    const backupTables = backup
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(backupTables).toContain('a');
    expect(backupTables).not.toContain('b');
    const backupMigrations = backup
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get() as { version: number };
    expect(backupMigrations.version).toBe(1);
    const integrity = backup.pragma('integrity_check', { simple: true });
    expect(integrity).toBe('ok');
    backup.close();

    closeDatabase(db);
  });

  it('refuses to open a database newer than the app understands', () => {
    const dataDir = makeTempDir();
    const migrationsDir = makeTempDir();
    writeMigration(migrationsDir, '0001_init.sql', 'CREATE TABLE a (id INTEGER PRIMARY KEY);');
    writeMigration(migrationsDir, '0002_more.sql', 'CREATE TABLE b (id INTEGER PRIMARY KEY);');
    writeMigration(migrationsDir, '0003_newer.sql', 'CREATE TABLE c (id INTEGER PRIMARY KEY);');

    const db = openDatabase(path.join(dataDir, 'shop.db'));
    applyMigrations(db, { migrationsDir, backupDir: path.join(dataDir, 'backups') });
    fs.rmSync(path.join(migrationsDir, '0003_newer.sql'));

    expect(() =>
      applyMigrations(db, { migrationsDir, backupDir: path.join(dataDir, 'backups') }),
    ).toThrow(/newer/i);
    closeDatabase(db);
  });
});

describe('phase 2 auth and shop schema', () => {
  it('keeps the released migration untouched and upgrades a Phase 1 database after a backup', () => {
    const dataDir = makeTempDir();
    const migrationsDir = makeTempDir();
    const backupDir = path.join(dataDir, 'backups');
    writeMigration(
      migrationsDir,
      '0001_init.sql',
      fs.readFileSync(path.join(realMigrationsDir, '0001_init.sql'), 'utf8'),
    );

    const first = openAppDatabase({
      dataDir,
      migrationsDir,
      backupDir,
      now: () => new Date('2026-12-16T10:00:00.000Z'),
    });
    expect(first.schemaVersion).toBe(1);
    first.db.prepare("INSERT INTO app_meta (key, value) VALUES ('phase1_data', 'kept')").run();
    closeAppDatabase(first.db);

    writeMigration(
      migrationsDir,
      '0002_phase2_auth_shop.sql',
      fs.readFileSync(path.join(realMigrationsDir, '0002_phase2_auth_shop.sql'), 'utf8'),
    );
    const upgraded = openAppDatabase({
      dataDir,
      migrationsDir,
      backupDir,
      now: () => new Date('2026-12-16T11:00:00.000Z'),
    });
    expect(upgraded.schemaVersion).toBe(2);
    expect(upgraded.appliedMigrations.map((migration) => migration.version)).toEqual([2]);
    expect(upgraded.backupPath).toBeTruthy();
    expect(fs.existsSync(upgraded.backupPath as string)).toBe(true);
    const kept = upgraded.db
      .prepare("SELECT value FROM app_meta WHERE key = 'phase1_data'")
      .get() as { value: string };
    expect(kept.value).toBe('kept');

    const backup = new Database(upgraded.backupPath as string, { readonly: true });
    const backupVersion = backup
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get() as { version: number };
    expect(backupVersion.version).toBe(1);
    const backupTables = backup
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(backupTables).not.toContain('users');
    backup.close();

    closeAppDatabase(upgraded.db);
  });

  it('enforces one active Owner with a recovery hash and prevents deletion', () => {
    const db = openPhase2Db();
    expect(() => insertUser(db, { role: 'owner', active: 0 })).toThrow(/CHECK constraint/i);
    expect(() => insertUser(db, { role: 'owner', recovery: null })).toThrow(/CHECK constraint/i);

    const ownerId = insertUser(db, { role: 'owner', username: 'owner' });
    expect(() => insertUser(db, { role: 'owner', username: 'owner2' })).toThrow(/UNIQUE constraint/i);
    expect(() => db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(ownerId)).toThrow(
      /cannot be disabled/i,
    );
    expect(() => db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(ownerId)).toThrow(
      /roles cannot be changed/i,
    );
    expect(() => db.prepare('DELETE FROM users WHERE id = ?').run(ownerId)).toThrow(
      /disabled, never deleted/i,
    );
  });

  it('enforces case-insensitive usernames and non-owner recovery rules', () => {
    const db = openPhase2Db();
    insertUser(db, { role: 'admin', username: 'Kasun' });
    expect(() => insertUser(db, { role: 'user', username: 'kasun' })).toThrow(/UNIQUE constraint/i);
    expect(() =>
      insertUser(db, { role: 'admin', username: 'admin2', recovery: 'recovery-hash' }),
    ).toThrow(/CHECK constraint/i);
    expect(() =>
      db
        .prepare(
          `INSERT INTO users
            (name, username, role, password_hash, pin_hash, recovery_code_hash, created_at, updated_at)
           VALUES ('X', 'emptyhash', 'user', '', 'pin-hash', NULL, ?, ?)`,
        )
        .run(PHASE2_NOW, PHASE2_NOW),
    ).toThrow(/CHECK constraint/i);

    const userId = insertUser(db, { role: 'user', username: 'cashier' });
    expect(() => db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(userId)).not.toThrow();
  });

  it('enforces permission keys, discount limits, users.manage rules and foreign keys', () => {
    const db = openPhase2Db();
    const adminId = insertUser(db, { role: 'admin', username: 'admin' });
    const userId = insertUser(db, { role: 'user', username: 'cashier' });
    const insertPermission = db.prepare(
      'INSERT INTO user_permissions (user_id, permission_key, discount_limit_percent) VALUES (?, ?, ?)',
    );

    expect(() => insertPermission.run(adminId, 'sales.discount', null)).toThrow(/CHECK constraint/i);
    expect(() => insertPermission.run(adminId, 'sales.discount', 101)).toThrow(/CHECK constraint/i);
    expect(() => insertPermission.run(adminId, 'sales.discount', -1)).toThrow(/CHECK constraint/i);
    expect(() => insertPermission.run(adminId, 'sales.create', 5)).toThrow(/CHECK constraint/i);
    expect(() => insertPermission.run(adminId, 'made.up', null)).toThrow(/CHECK constraint/i);
    expect(() => insertPermission.run(9999, 'sales.create', null)).toThrow(/FOREIGN KEY/i);
    expect(() => insertPermission.run(userId, 'users.manage', null)).toThrow(
      /cannot be given users\.manage/i,
    );

    insertPermission.run(adminId, 'users.manage', null);
    insertPermission.run(adminId, 'sales.discount', 100);
    expect(() => insertPermission.run(adminId, 'sales.create', null)).not.toThrow();
    expect(() => insertPermission.run(adminId, 'sales.create', null)).toThrow(/UNIQUE constraint/i);

    expect(() => db.prepare('DELETE FROM users WHERE id = ?').run(adminId)).toThrow(
      /disabled, never deleted/i,
    );
    db.prepare('DELETE FROM user_permissions WHERE user_id = ?').run(adminId);
    expect(() => db.prepare('DELETE FROM users WHERE id = ?').run(adminId)).toThrow(
      /disabled, never deleted/i,
    );
  });

  it('enforces session and audit log integrity and keeps the audit log append-only', () => {
    const db = openPhase2Db();
    const userId = insertUser(db, { role: 'user', username: 'cashier' });

    expect(() =>
      db.prepare('INSERT INTO sessions (user_id, signed_in_at) VALUES (9999, ?)').run(PHASE2_NOW),
    ).toThrow(/FOREIGN KEY/i);
    expect(() =>
      db
        .prepare("INSERT INTO sessions (user_id, signed_in_at) VALUES ('not-a-number', ?)")
        .run(PHASE2_NOW),
    ).toThrow(/cannot store TEXT/i);
    const session = db
      .prepare('INSERT INTO sessions (user_id, signed_in_at) VALUES (?, ?)')
      .run(userId, PHASE2_NOW);
    expect(Number(session.lastInsertRowid)).toBeGreaterThan(0);

    expect(() =>
      db
        .prepare("INSERT INTO audit_log (at, user_id, action) VALUES (?, 9999, 'test.action')")
        .run(PHASE2_NOW),
    ).toThrow(/FOREIGN KEY/i);
    db.prepare(
      "INSERT INTO audit_log (at, user_id, action, details) VALUES (?, ?, 'test.action', '{}')",
    ).run(PHASE2_NOW, userId);
    expect(() => db.prepare("UPDATE audit_log SET action = 'changed'").run()).toThrow(/read-only/i);
    expect(() => db.prepare('DELETE FROM audit_log').run()).toThrow(/read-only/i);

    // Failed sign-ins for unknown usernames are recorded with no user row.
    expect(() =>
      db
        .prepare("INSERT INTO audit_log (at, user_id, action) VALUES (?, NULL, 'auth.sign_in_failed')")
        .run(PHASE2_NOW),
    ).not.toThrow();
  });

  it('enforces the single shop settings row, defaults and bounds', () => {
    const db = openPhase2Db();
    expect(() =>
      db
        .prepare("INSERT INTO shop_settings (id, shop_name, updated_at) VALUES (1, '   ', ?)")
        .run(PHASE2_NOW),
    ).toThrow(/CHECK constraint/i);

    db.prepare(
      "INSERT INTO shop_settings (id, shop_name, updated_at) VALUES (1, 'Perera Stores', ?)",
    ).run(PHASE2_NOW);
    const row = db.prepare('SELECT * FROM shop_settings WHERE id = 1').get() as Record<
      string,
      unknown
    >;
    expect(row).toMatchObject({
      vat_enabled: 0,
      vat_rate_bps: 1800,
      vat_price_mode: 'inclusive',
      vat_tin: '',
      vat_branch_code: '',
      auto_lock_minutes: 15,
    });

    expect(() =>
      db
        .prepare("INSERT INTO shop_settings (id, shop_name, updated_at) VALUES (2, 'Other', ?)")
        .run(PHASE2_NOW),
    ).toThrow(/CHECK constraint/i);
    expect(() => db.prepare('UPDATE shop_settings SET vat_rate_bps = 10001 WHERE id = 1').run()).toThrow(
      /CHECK constraint/i,
    );
    expect(() =>
      db.prepare("UPDATE shop_settings SET vat_price_mode = 'mixed' WHERE id = 1").run(),
    ).toThrow(/CHECK constraint/i);
    expect(() => db.prepare('UPDATE shop_settings SET vat_enabled = 2 WHERE id = 1').run()).toThrow(
      /CHECK constraint/i,
    );
    expect(() =>
      db.prepare('UPDATE shop_settings SET auto_lock_minutes = 0 WHERE id = 1').run(),
    ).toThrow(/CHECK constraint/i);
  });
});

describe('phase 3 products and stock schema', () => {
  function insertCategory(db: ReturnType<typeof openDatabase>, name = 'Groceries'): number {
    const result = db
      .prepare('INSERT INTO categories (name, created_at, updated_at) VALUES (?, ?, ?)')
      .run(name, PHASE2_NOW, PHASE2_NOW);
    return Number(result.lastInsertRowid);
  }

  function insertProduct(
    db: ReturnType<typeof openDatabase>,
    categoryId: number,
    overrides: {
      readonly name?: string;
      readonly receiptName?: string;
      readonly barcode?: string | null;
      readonly weighed?: number;
      readonly lowStock?: number;
      readonly priceCents?: number;
      readonly costCents?: number;
      readonly active?: number;
    } = {},
  ): number {
    const result = db
      .prepare(
        `INSERT INTO products
          (name, receipt_name, barcode, category_id, unit, weighed, cost_cents, price_cents,
           vat_exempt, low_stock_level_thousandths, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pcs', ?, ?, ?, 0, ?, ?, ?, ?)`,
      )
      .run(
        overrides.name ?? 'Product',
        overrides.receiptName ?? 'Product',
        overrides.barcode === undefined ? null : overrides.barcode,
        categoryId,
        overrides.weighed ?? 0,
        overrides.costCents ?? 0,
        overrides.priceCents ?? 100,
        overrides.lowStock ?? 0,
        overrides.active ?? 1,
        PHASE2_NOW,
        PHASE2_NOW,
      );
    return Number(result.lastInsertRowid);
  }

  it('keeps the released migrations untouched and upgrades a Phase 2 database after a backup', () => {
    const dataDir = makeTempDir();
    const migrationsDir = makeTempDir();
    const backupDir = path.join(dataDir, 'backups');
    for (const file of ['0001_init.sql', '0002_phase2_auth_shop.sql']) {
      writeMigration(
        migrationsDir,
        file,
        fs.readFileSync(path.join(realMigrationsDir, file), 'utf8'),
      );
    }

    const first = openAppDatabase({
      dataDir,
      migrationsDir,
      backupDir,
      now: () => new Date('2026-12-16T10:00:00.000Z'),
    });
    expect(first.schemaVersion).toBe(2);
    const ownerId = insertUser(first.db, { role: 'owner', username: 'owner' });
    first.db
      .prepare(
        "INSERT INTO shop_settings (id, shop_name, updated_at) VALUES (1, 'Perera Stores', ?)",
      )
      .run(PHASE2_NOW);
    closeAppDatabase(first.db);

    writeMigration(
      migrationsDir,
      '0003_phase3_products_stock.sql',
      fs.readFileSync(path.join(realMigrationsDir, '0003_phase3_products_stock.sql'), 'utf8'),
    );
    const upgraded = openAppDatabase({
      dataDir,
      migrationsDir,
      backupDir,
      now: () => new Date('2026-12-16T11:00:00.000Z'),
    });
    expect(upgraded.schemaVersion).toBe(3);
    expect(upgraded.appliedMigrations.map((migration) => migration.version)).toEqual([3]);
    expect(upgraded.backupPath).toBeTruthy();
    expect(fs.existsSync(upgraded.backupPath as string)).toBe(true);

    const keptUser = upgraded.db
      .prepare('SELECT username FROM users WHERE id = ?')
      .get(ownerId) as { username: string };
    expect(keptUser.username).toBe('owner');
    const keptShop = upgraded.db
      .prepare('SELECT shop_name FROM shop_settings WHERE id = 1')
      .get() as { shop_name: string };
    expect(keptShop.shop_name).toBe('Perera Stores');

    const backup = new Database(upgraded.backupPath as string, { readonly: true });
    const backupVersion = backup
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get() as { version: number };
    expect(backupVersion.version).toBe(2);
    const backupTables = backup
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(backupTables).not.toContain('products');
    backup.close();

    closeAppDatabase(upgraded.db);
  });

  it('defines all Phase 3 tables as STRICT and enforces integer storage', () => {
    const db = openPhase2Db();
    const tables = [
      'categories',
      'suppliers',
      'products',
      'goods_receipts',
      'goods_receipt_lines',
      'stock_movements',
    ];
    const rows = db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('categories','suppliers','products','goods_receipts','goods_receipt_lines','stock_movements')",
      )
      .all() as { name: string; sql: string }[];
    expect(rows.map((row) => row.name).sort()).toEqual([...tables].sort());
    for (const row of rows) {
      expect(row.sql.trim().toUpperCase().endsWith('STRICT')).toBe(true);
    }

    const categoryId = insertCategory(db);
    expect(() =>
      db
        .prepare(
          `INSERT INTO products
            (name, receipt_name, category_id, price_cents, created_at, updated_at)
           VALUES ('Tea', 'Tea', ?, 'not-a-number', ?, ?)`,
        )
        .run(categoryId, PHASE2_NOW, PHASE2_NOW),
    ).toThrow(/cannot store TEXT/i);
  });

  it('enforces category and product constraints, receipt names and barcode rules', () => {
    const db = openPhase2Db();
    const groceries = insertCategory(db, 'Groceries');
    expect(() => insertCategory(db, 'groceries')).toThrow(/UNIQUE constraint/i);
    expect(() =>
      db
        .prepare("INSERT INTO categories (name, created_at, updated_at) VALUES ('   ', ?, ?)")
        .run(PHASE2_NOW, PHASE2_NOW),
    ).toThrow(/CHECK constraint/i);
    expect(() => insertProduct(db, 9999)).toThrow(/FOREIGN KEY/i);

    // Both empty barcodes are stored as NULL and many are allowed.
    const first = insertProduct(db, groceries, { barcode: null });
    const second = insertProduct(db, groceries, { barcode: null });
    expect(first).not.toBe(second);
    const withBarcode = insertProduct(db, groceries, { barcode: '4791001234567' });
    expect(() => insertProduct(db, groceries, { barcode: '4791001234567' })).toThrow(
      /UNIQUE constraint/i,
    );
    expect(() => insertProduct(db, groceries, { barcode: '000482-7Q4K' })).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertProduct(db, groceries, { barcode: '000482-7q4k' })).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertProduct(db, groceries, { barcode: 'has space' })).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertProduct(db, groceries, { barcode: '123' })).toThrow(/CHECK constraint/i);
    expect(() => insertProduct(db, groceries, { receiptName: 'R'.repeat(33) })).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertProduct(db, groceries, { receiptName: '   ' })).toThrow(/CHECK constraint/i);
    expect(() => insertProduct(db, groceries, { name: '   ' })).toThrow(/CHECK constraint/i);
    expect(() => insertProduct(db, groceries, { priceCents: -1 })).toThrow(/CHECK constraint/i);
    expect(() => insertProduct(db, groceries, { costCents: -1 })).toThrow(/CHECK constraint/i);
    expect(() => insertProduct(db, groceries, { active: 2 })).toThrow(/CHECK constraint/i);
    expect(() => insertProduct(db, groceries, { weighed: 0, lowStock: 1500 })).toThrow(
      /CHECK constraint/i,
    );
    expect(insertProduct(db, groceries, { weighed: 1, lowStock: 1500 })).toBeGreaterThan(0);

    expect(() =>
      db.prepare('UPDATE products SET name = ? WHERE id = ?').run('Changed', withBarcode),
    ).not.toThrow();
    expect(() => db.prepare('DELETE FROM categories WHERE id = ?').run(groceries)).toThrow(
      /FOREIGN KEY/i,
    );
    expect(() => db.prepare('DELETE FROM products WHERE id = ?').run(withBarcode)).not.toThrow();
  });

  it('enforces goods receipt, line and stock movement integrity', () => {
    const db = openPhase2Db();
    const userId = insertUser(db, { role: 'owner', username: 'owner' });
    const categoryId = insertCategory(db);
    const productId = insertProduct(db, categoryId);
    const productTwo = insertProduct(db, categoryId);

    expect(() =>
      db
        .prepare(
          `INSERT INTO goods_receipts
            (supplier_id, reference, note, total_cost_cents, received_at, received_by)
           VALUES (NULL, '', '', 100, ?, 9999)`,
        )
        .run(PHASE2_NOW),
    ).toThrow(/FOREIGN KEY/i);
    const receipt = db
      .prepare(
        `INSERT INTO goods_receipts
          (supplier_id, reference, note, total_cost_cents, received_at, received_by)
         VALUES (NULL, 'GRN-1', '', 1000, ?, ?)`,
      )
      .run(PHASE2_NOW, userId);
    const receiptId = Number(receipt.lastInsertRowid);

    const insertLine = db.prepare(
      `INSERT INTO goods_receipt_lines
        (receipt_id, product_id, quantity_thousandths, unit_cost_cents, line_total_cents)
       VALUES (?, ?, ?, ?, ?)`,
    );
    expect(() => insertLine.run(receiptId, productId, 0, 100, 0)).toThrow(/CHECK constraint/i);
    expect(() => insertLine.run(receiptId, productId, 1000, -1, 0)).toThrow(/CHECK constraint/i);
    expect(() => insertLine.run(receiptId, productId, 1000, 100, -1)).toThrow(/CHECK constraint/i);
    expect(() => insertLine.run(9999, productId, 1000, 100, 1000)).toThrow(/FOREIGN KEY/i);
    const line = insertLine.run(receiptId, productId, 1000, 100, 1000);
    const lineId = Number(line.lastInsertRowid);
    expect(() => insertLine.run(receiptId, productId, 1000, 100, 1000)).toThrow(
      /UNIQUE constraint/i,
    );
    expect(() => insertLine.run(receiptId, productTwo, 1000, 100, 1000)).not.toThrow();

    const insertMovement = db.prepare(
      `INSERT INTO stock_movements
        (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
         goods_receipt_line_id, reason, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'adjustment', 0, null, null, 'why', userId)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'adjustment', 1000, null, null, '   ', userId)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'adjustment', 1000, null, null, 'Count', userId)).not.toThrow();
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'goods_received', 1000, 100, null, '', userId)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'sale', -1000, null, lineId, '', userId)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'goods_received', 1000, 100, lineId, '', userId)).not.toThrow();
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'sale', -1000, null, null, '', userId)).not.toThrow();
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'teleport', 1000, null, null, '', userId)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'adjustment', 1000, null, null, 'x', 9999)).toThrow(
      /FOREIGN KEY/i,
    );
    expect(() => insertMovement.run(9999, PHASE2_NOW, 'adjustment', 1000, null, null, 'x', userId)).toThrow(
      /FOREIGN KEY/i,
    );
    expect(() => db.prepare('DELETE FROM goods_receipt_lines WHERE id = ?').run(lineId)).toThrow(
      /FOREIGN KEY/i,
    );
    expect(() => db.prepare('DELETE FROM stock_movements').run()).not.toThrow();
  });
});

describe('phase 4 billing and day schema', () => {
  function insertCategory(db: ReturnType<typeof openDatabase>, name = 'Groceries'): number {
    const result = db
      .prepare('INSERT INTO categories (name, created_at, updated_at) VALUES (?, ?, ?)')
      .run(name, PHASE2_NOW, PHASE2_NOW);
    return Number(result.lastInsertRowid);
  }

  function insertProduct(
    db: ReturnType<typeof openDatabase>,
    categoryId: number,
    overrides: { readonly priceCents?: number; readonly costCents?: number } = {},
  ): number {
    const result = db
      .prepare(
        `INSERT INTO products
          (name, receipt_name, barcode, category_id, unit, weighed, cost_cents, price_cents,
           vat_exempt, low_stock_level_thousandths, active, created_at, updated_at)
         VALUES ('Rice 5 kg', 'Rice 5 kg', NULL, ?, 'pcs', 0, ?, ?, 0, 0, 1, ?, ?)`,
      )
      .run(
        categoryId,
        overrides.costCents ?? 100_000,
        overrides.priceCents ?? 125_000,
        PHASE2_NOW,
        PHASE2_NOW,
      );
    return Number(result.lastInsertRowid);
  }

  function insertBusinessDay(
    db: ReturnType<typeof openDatabase>,
    userId: number,
    overrides: { readonly openingCashCents?: number; readonly isOpen?: number } = {},
  ): number {
    const result = db
      .prepare(
        `INSERT INTO business_days
          (business_date, opened_at, opened_by, opening_cash_cents, is_open)
         VALUES ('2026-12-16', ?, ?, ?, ?)`,
      )
      .run(
        PHASE2_NOW,
        userId,
        overrides.openingCashCents ?? 500_000,
        overrides.isOpen ?? 1,
      );
    return Number(result.lastInsertRowid);
  }

  function closeDayRow(
    db: ReturnType<typeof openDatabase>,
    dayId: number,
    userId: number,
    overrides: Record<string, string | number> = {},
  ): void {
    const values: Record<string, string | number> = {
      is_open: 0,
      closed_at: PHASE2_NOW,
      closed_by: userId,
      expected_cash_cents: 500_000,
      counted_cash_cents: 500_000,
      difference_cents: 0,
      close_note: '',
      sales_count: 0,
      total_sales_cents: 0,
      cash_sales_cents: 0,
      card_sales_cents: 0,
      paid_in_cents: 0,
      paid_out_cents: 0,
      ...overrides,
    };
    const entries = Object.entries(values);
    db.prepare(
      `UPDATE business_days SET ${entries.map(([column]) => `${column} = ?`).join(', ')} WHERE id = ?`,
    ).run(...entries.map(([, value]) => value), dayId);
  }

  function insertSale(
    db: ReturnType<typeof openDatabase>,
    businessDayId: number,
    userId: number,
    overrides: Record<string, string | number | null> = {},
  ): number {
    const values: Record<string, string | number | null> = {
      bill_number: 'B-000001',
      check_code: '7Q4K',
      client_request_id: 'req-1',
      business_day_id: businessDayId,
      cashier_id: userId,
      cashier_name: 'Test User',
      sold_at: PHASE2_NOW,
      shop_snapshot: '{}',
      vat_enabled: 0,
      vat_rate_bps: 1800,
      vat_price_mode: 'inclusive',
      vat_tin: '',
      vat_branch_code: '',
      gross_cents: 10_000,
      item_discount_cents: 0,
      bill_discount_cents: 0,
      discount_total_cents: 0,
      net_cents: 10_000,
      taxable_net_cents: 10_000,
      vat_cents: 0,
      total_cents: 10_000,
      value_excluding_vat_cents: 10_000,
      ...overrides,
    };
    const entries = Object.entries(values);
    const result = db
      .prepare(
        `INSERT INTO sales (${entries.map(([column]) => column).join(', ')})
         VALUES (${entries.map(() => '?').join(', ')})`,
      )
      .run(...entries.map(([, value]) => value));
    return Number(result.lastInsertRowid);
  }

  it('keeps released migrations untouched and upgrades a Phase 3 database after a backup', () => {
    const dataDir = makeTempDir();
    const migrationsDir = makeTempDir();
    const backupDir = path.join(dataDir, 'backups');
    const phase3Files = [
      '0001_init.sql',
      '0002_phase2_auth_shop.sql',
      '0003_phase3_products_stock.sql',
    ];
    for (const file of phase3Files) {
      writeMigration(
        migrationsDir,
        file,
        fs.readFileSync(path.join(realMigrationsDir, file), 'utf8'),
      );
    }

    const first = openAppDatabase({
      dataDir,
      migrationsDir,
      backupDir,
      now: () => new Date('2026-12-16T10:00:00.000Z'),
    });
    expect(first.schemaVersion).toBe(3);
    const ownerId = insertUser(first.db, { role: 'owner', username: 'owner' });
    first.db
      .prepare(
        "INSERT INTO shop_settings (id, shop_name, updated_at) VALUES (1, 'Perera Stores', ?)",
      )
      .run(PHASE2_NOW);
    const categoryId = insertCategory(first.db);
    const productId = insertProduct(first.db, categoryId);
    first.db
      .prepare(
        `INSERT INTO stock_movements
          (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
           goods_receipt_line_id, reason, user_id)
         VALUES (?, ?, 'adjustment', 5000, NULL, NULL, 'Opening stock', ?)`,
      )
      .run(productId, PHASE2_NOW, ownerId);
    closeAppDatabase(first.db);

    writeMigration(
      migrationsDir,
      '0004_phase4_billing_day.sql',
      fs.readFileSync(path.join(realMigrationsDir, '0004_phase4_billing_day.sql'), 'utf8'),
    );
    const upgraded = openAppDatabase({
      dataDir,
      migrationsDir,
      backupDir,
      now: () => new Date('2026-12-16T11:00:00.000Z'),
    });
    expect(upgraded.schemaVersion).toBe(4);
    expect(upgraded.appliedMigrations.map((migration) => migration.version)).toEqual([4]);
    expect(upgraded.backupPath).toBeTruthy();
    expect(fs.existsSync(upgraded.backupPath as string)).toBe(true);

    const keptProduct = upgraded.db
      .prepare('SELECT name, price_cents FROM products WHERE id = ?')
      .get(productId) as { name: string; price_cents: number };
    expect(keptProduct).toEqual({ name: 'Rice 5 kg', price_cents: 125_000 });
    const stock = upgraded.db
      .prepare(
        'SELECT COALESCE(SUM(quantity_change_thousandths), 0) AS stock FROM stock_movements WHERE product_id = ?',
      )
      .get(productId) as { stock: number };
    expect(stock.stock).toBe(5000);
    const billCounter = upgraded.db
      .prepare("SELECT value FROM counters WHERE name = 'bill'")
      .get() as { value: number };
    expect(billCounter.value).toBe(0);

    const backup = new Database(upgraded.backupPath as string, { readonly: true });
    const backupVersion = backup
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get() as { version: number };
    expect(backupVersion.version).toBe(3);
    const backupTables = backup
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(backupTables).not.toContain('sales');
    expect(backupTables).toContain('products');
    backup.close();

    closeAppDatabase(upgraded.db);
  });

  it('defines all Phase 4 tables as STRICT and seeds the bill counter', () => {
    const db = openPhase2Db();
    const tables = [
      'counters',
      'business_days',
      'cash_movements',
      'held_bills',
      'sales',
      'sale_lines',
      'payments',
    ];
    const rows = db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('counters','business_days','cash_movements','held_bills','sales','sale_lines','payments')",
      )
      .all() as { name: string; sql: string }[];
    expect(rows.map((row) => row.name).sort()).toEqual([...tables].sort());
    for (const row of rows) {
      expect(row.sql.trim().toUpperCase().endsWith('STRICT')).toBe(true);
    }

    expect(db.prepare("SELECT value FROM counters WHERE name = 'bill'").get()).toEqual({ value: 0 });
    expect(() =>
      db.prepare("INSERT INTO counters (name, value) VALUES ('bill', 1)").run(),
    ).toThrow(/UNIQUE constraint/i);
    expect(() =>
      db.prepare("INSERT INTO counters (name, value) VALUES ('tax_invoice', -1)").run(),
    ).toThrow(/CHECK constraint/i);
    expect(() =>
      db.prepare("INSERT INTO counters (name, value) VALUES ('   ', 0)").run(),
    ).toThrow(/CHECK constraint/i);
  });

  it('keeps one open business day, validates closures and makes closed days immutable', () => {
    const db = openPhase2Db();
    const ownerId = insertUser(db, { role: 'owner', username: 'owner' });

    expect(() => insertBusinessDay(db, 9999)).toThrow(/FOREIGN KEY/i);
    expect(() =>
      db
        .prepare(
          `INSERT INTO business_days (business_date, opened_at, opened_by, opening_cash_cents)
           VALUES ('16-12-2026', ?, ?, 0)`,
        )
        .run(PHASE2_NOW, ownerId),
    ).toThrow(/CHECK constraint/i);
    expect(() => insertBusinessDay(db, ownerId, { openingCashCents: -1 })).toThrow(/CHECK constraint/i);
    expect(() => insertBusinessDay(db, ownerId, { isOpen: 0 })).toThrow(/CHECK constraint/i);

    const dayId = insertBusinessDay(db, ownerId);
    expect(() => insertBusinessDay(db, ownerId)).toThrow(/UNIQUE constraint/i);

    const insertMovement = db.prepare(
      `INSERT INTO cash_movements (business_day_id, at, direction, amount_cents, reason, user_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    expect(() => insertMovement.run(dayId, PHASE2_NOW, 'in', 0, 'Float', ownerId)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertMovement.run(dayId, PHASE2_NOW, 'in', 1000, '   ', ownerId)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertMovement.run(dayId, PHASE2_NOW, 'sideways', 1000, 'Change', ownerId)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertMovement.run(dayId, PHASE2_NOW, 'in', 1000, 'Float', 9999)).toThrow(
      /FOREIGN KEY/i,
    );
    expect(insertMovement.run(dayId, PHASE2_NOW, 'in', 1000, 'Float', ownerId)).not.toBeUndefined();

    // A non-zero difference needs a reason.
    expect(() =>
      closeDayRow(db, dayId, ownerId, {
        counted_cash_cents: 499_000,
        difference_cents: -1000,
        close_note: '',
      }),
    ).toThrow(/CHECK constraint/i);
    // Difference must equal counted minus expected.
    expect(() =>
      closeDayRow(db, dayId, ownerId, {
        counted_cash_cents: 499_000,
        difference_cents: -500,
        close_note: 'Wrong difference',
      }),
    ).toThrow(/CHECK constraint/i);
    // Closing requires every frozen field.
    expect(() =>
      db.prepare('UPDATE business_days SET is_open = 0 WHERE id = ?').run(dayId),
    ).toThrow(/CHECK constraint/i);

    closeDayRow(db, dayId, ownerId, {
      expected_cash_cents: 501_000,
      counted_cash_cents: 500_000,
      difference_cents: -1000,
      close_note: 'Short by Rs. 10',
      sales_count: 2,
      total_sales_cents: 50_000,
      cash_sales_cents: 30_000,
      card_sales_cents: 20_000,
      paid_in_cents: 1000,
      paid_out_cents: 0,
    });
    expect(() =>
      db.prepare("UPDATE business_days SET close_note = 'Changed' WHERE id = ?").run(dayId),
    ).toThrow(/closed business day cannot be changed/i);
    expect(() => db.prepare('DELETE FROM business_days WHERE id = ?').run(dayId)).toThrow(
      /never deleted/i,
    );

    // Another day can be opened once the previous one is closed.
    const nextDayId = insertBusinessDay(db, ownerId, { openingCashCents: 100_000 });
    expect(nextDayId).toBeGreaterThan(dayId);
    closeDayRow(db, nextDayId, ownerId, {
      expected_cash_cents: 100_000,
      counted_cash_cents: 100_000,
      difference_cents: 0,
      close_note: '',
    });
  });

  it('enforces held bill slots, immutable completed sales, payments and non-negative stock', () => {
    const db = openPhase2Db();
    const ownerId = insertUser(db, { role: 'owner', username: 'owner' });
    const categoryId = insertCategory(db);
    const productId = insertProduct(db, categoryId);
    const otherProductId = insertProduct(db, categoryId);
    const dayId = insertBusinessDay(db, ownerId);
    closeDayRow(db, dayId, ownerId);

    const insertHeld = db.prepare(
      `INSERT INTO held_bills
        (open_slot, label, items_json, bill_discount_cents, created_by, created_at, updated_at, held_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    expect(() => insertHeld.run(1, '', '{"not":"array"}', 0, ownerId, PHASE2_NOW, PHASE2_NOW, null)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertHeld.run(1, '', '[]', 0, ownerId, PHASE2_NOW, PHASE2_NOW, PHASE2_NOW)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertHeld.run(null, '', '[]', 0, ownerId, PHASE2_NOW, PHASE2_NOW, null)).not.toThrow();
    const openHeld = insertHeld.run(1, '', '[{"productId":1}]', 0, ownerId, PHASE2_NOW, PHASE2_NOW, null);
    expect(openHeld.changes).toBe(1);
    expect(() => insertHeld.run(1, '', '[]', 0, ownerId, PHASE2_NOW, PHASE2_NOW, null)).toThrow(
      /UNIQUE constraint/i,
    );
    expect(() =>
      insertHeld.run(null, 'L'.repeat(61), '[]', 0, ownerId, PHASE2_NOW, PHASE2_NOW, PHASE2_NOW),
    ).toThrow(/CHECK constraint/i);

    const saleId = insertSale(db, dayId, ownerId);
    expect(() => insertSale(db, dayId, ownerId)).toThrow(/UNIQUE constraint/i);
    expect(() =>
      insertSale(db, dayId, ownerId, { bill_number: 'B-000002', client_request_id: 'req-2', check_code: '0000' }),
    ).toThrow(/CHECK constraint/i);
    expect(() =>
      insertSale(db, dayId, ownerId, { bill_number: 'B-000003', client_request_id: 'req-3', check_code: 'IIII' }),
    ).toThrow(/CHECK constraint/i);
    expect(() =>
      insertSale(db, dayId, ownerId, {
        bill_number: 'B-000004',
        client_request_id: 'req-4',
        check_code: '7q4k',
      }),
    ).toThrow(/CHECK constraint/i);
    expect(() =>
      insertSale(db, dayId, ownerId, {
        bill_number: 'B-000005',
        client_request_id: 'req-5',
        vat_enabled: 0,
        vat_cents: 1800,
        total_cents: 11_800,
        value_excluding_vat_cents: 10_000,
      }),
    ).toThrow(/CHECK constraint/i);
    expect(() =>
      insertSale(db, dayId, ownerId, {
        bill_number: 'B-000006',
        client_request_id: 'req-6',
        discount_total_cents: 500,
      }),
    ).toThrow(/CHECK constraint/i);
    expect(() =>
      insertSale(db, dayId, ownerId, {
        bill_number: 'B-000007',
        client_request_id: 'req-7',
        business_day_id: 9999,
      }),
    ).toThrow(/FOREIGN KEY/i);

    expect(() => db.prepare("UPDATE sales SET cashier_name = 'Changed' WHERE id = ?").run(saleId)).toThrow(
      /never edited/i,
    );
    expect(() => db.prepare('DELETE FROM sales WHERE id = ?').run(saleId)).toThrow(/never deleted/i);

    const insertLine = db.prepare(
      `INSERT INTO sale_lines
        (sale_id, line_number, product_id, product_name, receipt_name, unit, weighed,
         quantity_thousandths, list_price_cents, paid_unit_price_cents, cost_cents,
         gross_cents, item_discount_cents, bill_discount_cents, net_cents, vat_exempt,
         vat_cents, total_cents, value_excluding_vat_cents)
       VALUES (?, ?, ?, 'Rice 5 kg', 'Rice 5 kg', 'pcs', 0, 1000, 10_000, 10_000, 8000,
               10_000, 0, 0, ?, 0, 0, ?, ?)`,
    );
    expect(() => insertLine.run(saleId, 0, productId, 10_000, 10_000, 10_000)).toThrow(/CHECK constraint/i);
    expect(() =>
      insertLine.run(saleId, 1, productId, 9000, 10_000, 10_000),
    ).toThrow(/CHECK constraint/i);
    expect(() =>
      insertLine.run(saleId, 1, productId, 10_000, 10_001, 10_000),
    ).toThrow(/CHECK constraint/i);
    expect(() => insertLine.run(saleId, 1, 9999, 10_000, 10_000, 10_000)).toThrow(/FOREIGN KEY/i);
    expect(() => insertLine.run(saleId, 1, productId, 10_000, 10_000, 10_000)).not.toThrow();
    expect(() => insertLine.run(saleId, 1, otherProductId, 10_000, 10_000, 10_000)).toThrow(
      /UNIQUE constraint/i,
    );
    expect(() => insertLine.run(saleId, 2, productId, 10_000, 10_000, 10_000)).toThrow(
      /UNIQUE constraint/i,
    );
    expect(() => db.prepare('UPDATE sale_lines SET unit = ? WHERE sale_id = ?').run('kg', saleId)).toThrow(
      /never edited/i,
    );
    expect(() => db.prepare('DELETE FROM sale_lines WHERE sale_id = ?').run(saleId)).toThrow(
      /never deleted/i,
    );

    const insertPayment = db.prepare(
      `INSERT INTO payments (sale_id, method, amount_cents, tendered_cents, change_cents, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    expect(() => insertPayment.run(saleId, 'cash', 10_000, 9_000, 0, PHASE2_NOW)).toThrow(/CHECK constraint/i);
    expect(() => insertPayment.run(saleId, 'cash', 10_000, 12_000, 1_000, PHASE2_NOW)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertPayment.run(saleId, 'card', 10_000, 10_000, 0, PHASE2_NOW)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertPayment.run(saleId, 'cheque', 10_000, null, 0, PHASE2_NOW)).toThrow(
      /CHECK constraint/i,
    );
    expect(() => insertPayment.run(saleId, 'cash', 0, 0, 0, PHASE2_NOW)).toThrow(/CHECK constraint/i);
    expect(() => insertPayment.run(saleId, 'cash', 10_000, 12_000, 2_000, PHASE2_NOW)).not.toThrow();
    expect(() => insertPayment.run(saleId, 'card', 5_000, null, 0, PHASE2_NOW)).not.toThrow();
    expect(() => insertPayment.run(saleId, 'cash', 100, 100, 0, PHASE2_NOW)).toThrow(/UNIQUE constraint/i);
    expect(() => db.prepare('UPDATE payments SET amount_cents = 1 WHERE sale_id = ?').run(saleId)).toThrow(
      /never edited/i,
    );
    expect(() => db.prepare('DELETE FROM payments WHERE sale_id = ?').run(saleId)).toThrow(
      /never deleted/i,
    );

    const insertMovement = db.prepare(
      `INSERT INTO stock_movements
        (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
         goods_receipt_line_id, reason, user_id)
       VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)`,
    );
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'sale', -1000, '', ownerId)).toThrow(
      /Stock cannot go below zero/i,
    );
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'adjustment', 5000, 'Opening', ownerId)).not.toThrow();
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'sale', -5000, '', ownerId)).not.toThrow();
    expect(() => insertMovement.run(productId, PHASE2_NOW, 'sale', -1, '', ownerId)).toThrow(
      /Stock cannot go below zero/i,
    );
  });
});

describe('unclean shutdown recovery', () => {
  it('runs quick_check after an unclean close and skips it after a clean close', () => {
    const dataDir = makeTempDir();
    const first = openAppDatabase({ dataDir, migrationsDir: realMigrationsDir });
    expect(first.integrityCheck).toBe('skipped');
    // Simulate a crash: close the handle without writing the clean marker.
    first.db.close();

    const afterCrash = openAppDatabase({ dataDir, migrationsDir: realMigrationsDir });
    expect(afterCrash.integrityCheck).toBe('ok');
    closeAppDatabase(afterCrash.db);

    const afterCleanClose = openAppDatabase({ dataDir, migrationsDir: realMigrationsDir });
    expect(afterCleanClose.integrityCheck).toBe('skipped');
    const marker = afterCleanClose.db
      .prepare("SELECT value FROM app_meta WHERE key = 'clean_shutdown'")
      .get() as { value: string };
    expect(marker.value).toBe('0');
    closeAppDatabase(afterCleanClose.db);

    const checkDb = openDatabase(path.join(dataDir, 'shop.db'));
    const finalMarker = checkDb
      .prepare("SELECT value FROM app_meta WHERE key = 'clean_shutdown'")
      .get() as { value: string };
    expect(finalMarker.value).toBe('1');
    closeDatabase(checkDb);
  });
});

describe('phase 5 printing schema', () => {
  it('upgrades a Phase 4 database after a backup and seeds printer defaults', () => {
    const dataDir = makeTempDir();
    const migrationsDir = makeTempDir();
    const backupDir = path.join(dataDir, 'backups');
    for (const file of [
      '0001_init.sql',
      '0002_phase2_auth_shop.sql',
      '0003_phase3_products_stock.sql',
      '0004_phase4_billing_day.sql',
    ]) {
      writeMigration(migrationsDir, file, fs.readFileSync(path.join(realMigrationsDir, file), 'utf8'));
    }

    const first = openAppDatabase({
      dataDir,
      migrationsDir,
      backupDir,
      now: () => new Date('2026-12-16T10:00:00.000Z'),
    });
    expect(first.schemaVersion).toBe(4);
    insertUser(first.db, { role: 'owner', username: 'owner' });
    closeAppDatabase(first.db);

    writeMigration(
      migrationsDir,
      '0005_phase5_printing.sql',
      fs.readFileSync(path.join(realMigrationsDir, '0005_phase5_printing.sql'), 'utf8'),
    );
    const upgraded = openAppDatabase({
      dataDir,
      migrationsDir,
      backupDir,
      now: () => new Date('2026-12-16T11:00:00.000Z'),
    });
    expect(upgraded.schemaVersion).toBe(5);
    expect(upgraded.appliedMigrations.map((migration) => migration.version)).toEqual([5]);
    expect(upgraded.backupPath).toBeTruthy();
    expect(fs.existsSync(upgraded.backupPath as string)).toBe(true);

    expect(upgraded.db.prepare('SELECT * FROM printer_settings WHERE id = 1').get()).toMatchObject({
      connection_type: 'none',
      windows_printer_name: '',
      network_host: '',
      network_port: 9100,
      serial_path: '',
      serial_baud_rate: 9600,
      paper_width_mm: 80,
      drawer_pin: 0,
      drawer_pulse_on: 25,
      drawer_pulse_off: 250,
      open_drawer_after_cash_sale: 0,
    });
    closeAppDatabase(upgraded.db);
  });

  it('refuses invalid printer values and never deletes the settings row', () => {
    const dataDir = makeTempDir();
    const appDb = openAppDatabase({ dataDir, migrationsDir: realMigrationsDir });
    const set = (sql: string): void => {
      appDb.db.prepare(`UPDATE printer_settings SET ${sql} WHERE id = 1`).run();
    };

    expect(() => set("paper_width_mm = 60")).toThrow(/CHECK/);
    expect(() => set("network_port = 0")).toThrow(/CHECK/);
    expect(() => set("network_port = 70000")).toThrow(/CHECK/);
    expect(() => set("drawer_pin = 2")).toThrow(/CHECK/);
    expect(() => set("drawer_pulse_on = 256")).toThrow(/CHECK/);
    expect(() => set("serial_baud_rate = 4800")).toThrow(/CHECK/);
    expect(() => set("open_drawer_after_cash_sale = 2")).toThrow(/CHECK/);
    expect(() => set("connection_type = 'network', network_host = ''")).toThrow(/CHECK/);
    expect(() => set("connection_type = 'serial', serial_path = ''")).toThrow(/CHECK/);
    expect(() => set("connection_type = 'windows', windows_printer_name = ''")).toThrow(/CHECK/);

    expect(() =>
      set("connection_type = 'network', network_host = '192.168.1.50', network_port = 9100, paper_width_mm = 58"),
    ).not.toThrow();
    expect(appDb.db.prepare('SELECT COUNT(*) AS count FROM printer_settings').get()).toEqual({
      count: 1,
    });
    expect(() => appDb.db.prepare('DELETE FROM printer_settings WHERE id = 1').run()).toThrow(
      /cannot be deleted/,
    );
    closeAppDatabase(appDb.db);
  });
});

describe('phase 6 returns and tax invoice schema', () => {
  it('upgrades a Phase 5 database after a backup, keeps old data and adds the return counter', () => {
    const dataDir = makeTempDir();
    const migrationsDir = makeTempDir();
    const backupDir = path.join(dataDir, 'backups');
    for (const file of [
      '0001_init.sql',
      '0002_phase2_auth_shop.sql',
      '0003_phase3_products_stock.sql',
      '0004_phase4_billing_day.sql',
      '0005_phase5_printing.sql',
    ]) {
      writeMigration(migrationsDir, file, fs.readFileSync(path.join(realMigrationsDir, file), 'utf8'));
    }

    const first = openAppDatabase({
      dataDir,
      migrationsDir,
      backupDir,
      now: () => new Date('2026-12-16T10:00:00.000Z'),
    });
    expect(first.schemaVersion).toBe(5);
    insertUser(first.db, { role: 'owner', username: 'owner' });
    closeAppDatabase(first.db);

    writeMigration(
      migrationsDir,
      '0006_phase6_returns_invoices.sql',
      fs.readFileSync(path.join(realMigrationsDir, '0006_phase6_returns_invoices.sql'), 'utf8'),
    );
    const upgraded = openAppDatabase({
      dataDir,
      migrationsDir,
      backupDir,
      now: () => new Date('2026-12-16T11:00:00.000Z'),
    });
    expect(upgraded.schemaVersion).toBe(6);
    expect(upgraded.appliedMigrations.map((migration) => migration.version)).toEqual([6]);
    expect(upgraded.backupPath).toBeTruthy();
    expect(upgraded.db.prepare("SELECT value FROM counters WHERE name = 'return'").get()).toEqual({
      value: 0,
    });
    const shopColumns = (
      upgraded.db.prepare('PRAGMA table_info(shop_settings)').all() as { name: string }[]
    ).map((column) => column.name);
    expect(shopColumns).toEqual(expect.arrayContaining(['tax_invoice_confirmed_at', 'tax_invoice_confirmed_by']));
    closeAppDatabase(upgraded.db);
  });

  it('keeps returns and invoices append-only', () => {
    const dataDir = makeTempDir();
    const appDb = openAppDatabase({ dataDir, migrationsDir: realMigrationsDir });
    const triggers = (
      appDb.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]
    ).map((row) => row.name);
    expect(triggers).toEqual(
      expect.arrayContaining([
        'returns_no_update',
        'returns_no_delete',
        'return_lines_no_update',
        'return_lines_no_delete',
        'return_lines_not_over_sold',
        'tax_invoices_no_update',
        'tax_invoices_no_delete',
      ]),
    );
    closeAppDatabase(appDb.db);
  });
});
