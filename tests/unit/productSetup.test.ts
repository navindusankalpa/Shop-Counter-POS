import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { InventoryService } from '../../src/main/services/inventoryService';
import type { Principal } from '../../src/shared/auth';
import { createCategorySchema, createProductSchema } from '../../src/shared/inventory';
import { PERMISSION_KEYS, type Permission } from '../../src/shared/permissions';
import { createTestDatabase, expectAppError } from './testSupport';

const openDbs: Database.Database[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close();
  }
});

const ALL = new Set<Permission>(PERMISSION_KEYS);
const OWNER: Principal = { id: 1, name: 'Owner', username: 'owner', role: 'owner', permissions: ALL, discountLimitPercent: 100 };
const NO_STOCK_RECEIVE: Principal = {
  id: 3,
  name: 'User',
  username: 'user',
  role: 'user',
  permissions: new Set<Permission>(PERMISSION_KEYS.filter((key) => key !== 'stock.receive')),
  discountLimitPercent: 0,
};

function makeService(): { db: Database.Database; service: InventoryService } {
  const db = createTestDatabase();
  openDbs.push(db);
  const at = '2026-12-16T09:00:00.000Z';
  const insertUser = db.prepare(
    `INSERT INTO users
      (id, name, username, role, password_hash, pin_hash, recovery_code_hash, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'hash', 'hash', ?, 1, ?, ?)`,
  );
  insertUser.run(1, 'Owner', 'owner', 'owner', 'recovery-hash', at, at);
  insertUser.run(3, 'User', 'user', 'user', null, at, at);
  const service = new InventoryService(db, {
    now: () => new Date('2026-12-16T10:00:00.000Z'),
    generateBarcode: () => '200123456789',
  });
  return { db, service };
}

function productInput(categoryId: number, overrides: Record<string, unknown> = {}) {
  return createProductSchema.parse({
    name: 'Basmati Rice',
    categoryId,
    unit: 'Kg',
    weighed: true,
    costCents: 100_000,
    priceCents: 125_000,
    ...overrides,
  });
}

describe('units', () => {
  it('starts with Kg, g, mL, L and pcs, and lets the Owner add another unit', () => {
    const { service } = makeService();
    expect(service.listUnits().map((unit) => unit.name)).toEqual(['Kg', 'g', 'mL', 'L', 'pcs']);
    expect(service.addUnit(OWNER, 'Box').name).toBe('Box');
    expect(service.listUnits().map((unit) => unit.name)).toContain('Box');
  });

  it('refuses a unit that already exists, ignoring case, and a blank unit', async () => {
    const { service } = makeService();
    await expectAppError(() => service.addUnit(OWNER, 'kg'), 'CONFLICT');
    await expectAppError(() => service.addUnit(OWNER, '   '), 'INVALID_INPUT');
  });

  it('refuses a product whose unit is not in the list, and accepts a unit added later', async () => {
    const { service } = makeService();
    const categoryId = service.createCategory(OWNER, createCategorySchema.parse({ name: 'Groceries' })).id;
    await expectAppError(
      () => service.createProduct(OWNER, productInput(categoryId, { unit: 'Carton', weighed: false })),
      'INVALID_INPUT',
    );
    service.addUnit(OWNER, 'Carton');
    expect(service.createProduct(OWNER, productInput(categoryId, { unit: 'Carton', weighed: false })).unit).toBe('Carton');
  });
});

describe('opening stock', () => {
  it('starts a new product at zero stock and records no movement', () => {
    const { db, service } = makeService();
    const categoryId = service.createCategory(OWNER, createCategorySchema.parse({ name: 'Groceries' })).id;
    const product = service.createProduct(OWNER, productInput(categoryId));
    expect(product.stockThousandths).toBe(0);
    expect(db.prepare('SELECT COUNT(*) FROM stock_movements WHERE product_id = ?').pluck().get(product.id)).toBe(0);
  });

  it('records opening stock as the first stock movement', () => {
    const { db, service } = makeService();
    const categoryId = service.createCategory(OWNER, createCategorySchema.parse({ name: 'Groceries' })).id;
    const product = service.createProduct(
      OWNER,
      productInput(categoryId, { openingStockThousandths: 5_000 }),
    );
    expect(product.stockThousandths).toBe(5_000);
    const movement = db
      .prepare('SELECT movement_type, quantity_change_thousandths, reason FROM stock_movements WHERE product_id = ?')
      .get(product.id);
    expect(movement).toEqual({ movement_type: 'opening', quantity_change_thousandths: 5_000, reason: 'Opening stock' });
  });

  it('refuses opening stock for a user who cannot receive stock', async () => {
    const { service } = makeService();
    const categoryId = service.createCategory(OWNER, createCategorySchema.parse({ name: 'Groceries' })).id;
    await expectAppError(
      () => service.createProduct(NO_STOCK_RECEIVE, productInput(categoryId, { openingStockThousandths: 1_000 })),
      'FORBIDDEN',
    );
  });

  it('refuses a part of a unit for items sold by unit', async () => {
    const { service } = makeService();
    const categoryId = service.createCategory(OWNER, createCategorySchema.parse({ name: 'Groceries' })).id;
    await expectAppError(
      () => service.createProduct(OWNER, productInput(categoryId, { unit: 'pcs', weighed: false, openingStockThousandths: 1_500 })),
      'INVALID_INPUT',
    );
  });
});
