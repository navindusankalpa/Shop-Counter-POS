import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '../../src/main/errors';
import { InventoryService } from '../../src/main/services/inventoryService';
import { listAuditLog } from '../../src/main/services/audit';
import type { Principal } from '../../src/shared/auth';
import {
  createCategorySchema,
  createProductSchema,
  createSupplierSchema,
  shortenReceiptName,
  updateProductSchema,
  type CreateProductInput,
} from '../../src/shared/inventory';
import { PERMISSION_KEYS, type Permission } from '../../src/shared/permissions';
import { createTestDatabase, expectAppError } from './testSupport';

const openDbs: Database.Database[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close();
  }
});

const ALL_PERMISSIONS = new Set<Permission>(PERMISSION_KEYS);

function principal(
  role: Principal['role'] = 'owner',
  permissions: ReadonlySet<Permission> = ALL_PERMISSIONS,
): Principal {
  return {
    id: role === 'owner' ? 1 : role === 'admin' ? 2 : 3,
    name: role === 'owner' ? 'Owner' : role === 'admin' ? 'Admin' : 'User',
    username: role,
    role,
    permissions,
    discountLimitPercent: 100,
  };
}

const OWNER = principal('owner');
const WITHOUT_COST_VIEW = principal('admin', new Set<Permission>(
  PERMISSION_KEYS.filter((key) => key !== 'cost.view'),
));

let clock = Date.parse('2026-12-16T10:00:00.000Z');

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
  insertUser.run(2, 'Admin', 'admin', 'admin', null, at, at);
  insertUser.run(3, 'User', 'user', 'user', null, at, at);
  clock = Date.parse('2026-12-16T10:00:00.000Z');
  const service = new InventoryService(db, {
    now: () => new Date(clock),
    generateBarcode: () => '200123456789',
  });
  return { db, service };
}

function addCategory(service: InventoryService, name = 'Groceries'): number {
  return service.createCategory(OWNER, createCategorySchema.parse({ name })).id;
}

function productInput(categoryId: number, overrides: Record<string, unknown> = {}) {
  return createProductSchema.parse({
    name: 'Basmati Rice 1kg',
    categoryId,
    unit: 'kg',
    weighed: true,
    costCents: 100_000,
    priceCents: 125_000,
    lowStockLevelThousandths: 2500,
    ...overrides,
  });
}

describe('product validation schemas', () => {
  it('shortens receipt names to 32 characters by default', () => {
    expect(shortenReceiptName('  Fresh Milk  ')).toBe('Fresh Milk');
    expect(shortenReceiptName('A'.repeat(32))).toBe('A'.repeat(32));
    expect(shortenReceiptName('A'.repeat(33))).toBe('A'.repeat(32));
    expect(shortenReceiptName(`${'B'.repeat(31)}   more`)).toBe('B'.repeat(31));
  });

  it('rejects receipt-code-like barcodes and spaces in create and update schemas', () => {
    const base = {
      name: 'Sugar 1kg',
      barcode: '000482-7Q4K',
      categoryId: 1,
      priceCents: 25_000,
    };
    expect(createProductSchema.safeParse(base).success).toBe(false);
    expect(createProductSchema.safeParse({ ...base, barcode: '000482-7q4k' }).success).toBe(false);
    expect(createProductSchema.safeParse({ ...base, barcode: 'has space' }).success).toBe(false);
    expect(createProductSchema.safeParse({ ...base, barcode: '4791001234567' }).success).toBe(true);
    expect(createProductSchema.safeParse({ ...base, barcode: '' }).success).toBe(true);
    expect(
      updateProductSchema.safeParse({ productId: 1, barcode: '000482-7Q4K' }).success,
    ).toBe(false);
    expect(updateProductSchema.safeParse({ productId: 1, barcode: 'ABC-123' }).success).toBe(true);
  });

  it('rejects long receipt names, negative money and fractional unit low-stock levels', () => {
    expect(
      createProductSchema.safeParse({
        name: 'Tea',
        receiptName: 'T'.repeat(33),
        categoryId: 1,
        priceCents: 100,
      }).success,
    ).toBe(false);
    expect(
      createProductSchema.safeParse({
        name: 'Tea',
        categoryId: 1,
        priceCents: -1,
      }).success,
    ).toBe(false);
    expect(
      createProductSchema.safeParse({
        name: 'Tea',
        categoryId: 1,
        priceCents: 100,
        weighed: false,
        lowStockLevelThousandths: 1500,
      }).success,
    ).toBe(false);
    expect(
      createProductSchema.safeParse({
        name: 'Tea',
        categoryId: 1,
        priceCents: 100,
        weighed: true,
        lowStockLevelThousandths: 1500,
      }).success,
    ).toBe(true);
    expect(updateProductSchema.safeParse({ productId: 1 }).success).toBe(false);
    expect(
      updateProductSchema.safeParse({ productId: 1, priceCents: 1.5 }).success,
    ).toBe(false);
  });
});

describe('categories, suppliers and products', () => {
  it('creates categories with case-insensitive unique names and audits them', async () => {
    const { db, service } = makeService();
    const category = service.createCategory(OWNER, createCategorySchema.parse({ name: ' Groceries ' }));
    expect(category.name).toBe('Groceries');
    await expectAppError(
      () => service.createCategory(OWNER, createCategorySchema.parse({ name: 'groceries' })),
      'CONFLICT',
    );
    expect(service.listCategories()).toEqual([category]);
    const audit = listAuditLog(db, 10);
    expect(audit.some((entry) => entry.action === 'category.created')).toBe(true);
  });

  it('creates suppliers and refuses duplicate names', async () => {
    const { service } = makeService();
    const supplier = service.createSupplier(
      OWNER,
      createSupplierSchema.parse({ name: 'Lanka Distributors', phone: '011 234 5678' }),
    );
    expect(supplier).toMatchObject({ name: 'Lanka Distributors', phone: '011 234 5678' });
    await expectAppError(
      () =>
        service.createSupplier(
          OWNER,
          createSupplierSchema.parse({ name: 'lanka distributors', phone: '' }),
        ),
      'CONFLICT',
    );
    expect(service.listSuppliers()).toHaveLength(1);
  });

  it('creates products with shortened receipt names, empty barcodes and stock zero', async () => {
    const { service } = makeService();
    const categoryId = addCategory(service);
    const created = service.createProduct(
      OWNER,
      productInput(categoryId, {
        name: 'Perera Family Premium Basmati Rice 5kg Pack',
      }),
    );
    expect(created).toMatchObject({
      receiptName: 'Perera Family Premium Basmati Ri',
      barcode: '',
      categoryName: 'Groceries',
      unit: 'kg',
      weighed: true,
      costCents: 100_000,
      priceCents: 125_000,
      vatExempt: false,
      lowStockLevelThousandths: 2500,
      active: true,
      stockThousandths: 0,
    });
    expect(created.receiptName).toHaveLength(32);
  });

  it('allows many products without barcodes but keeps barcodes unique', async () => {
    const { service } = makeService();
    const categoryId = addCategory(service);
    service.createProduct(OWNER, productInput(categoryId, { name: 'Rice 1' }));
    service.createProduct(OWNER, productInput(categoryId, { name: 'Rice 2' }));

    const first = service.createProduct(
      OWNER,
      productInput(categoryId, { name: 'Rice 3', barcode: '4791001234567' }),
    );
    expect(first.barcode).toBe('4791001234567');
    await expectAppError(
      () =>
        service.createProduct(
          OWNER,
          productInput(categoryId, { name: 'Rice 4', barcode: '4791001234567' }),
        ),
      'CONFLICT',
    );
  });

  it('generates a barcode when asked and never matches the receipt code pattern', async () => {
    const { service } = makeService();
    const categoryId = addCategory(service);
    const created = service.createProduct(
      OWNER,
      productInput(categoryId, { barcode: '', generateBarcode: true }),
    );
    expect(created.barcode).toBe('200123456789');
    expect(created.barcode).not.toMatch(/^\d{6}-[0-9A-Za-z]{4}$/);
  });

  it('refuses unknown categories, receipt-pattern barcodes and missing products', async () => {
    const { service } = makeService();
    await expectAppError(
      () => service.createProduct(OWNER, productInput(9999)),
      'NOT_FOUND',
    );
    const categoryId = addCategory(service);
    // The schema already refuses this too; the service must not rely on the channel check.
    await expectAppError(
      () =>
        service.createProduct(OWNER, {
          ...productInput(categoryId),
          barcode: '000482-7Q4K',
        }),
      'INVALID_INPUT',
    );
    await expectAppError(
      () => service.updateProduct(OWNER, updateProductSchema.parse({ productId: 404, name: 'X' })),
      'NOT_FOUND',
    );
  });

  it('hides cost prices from users without cost.view in list, create and update results', async () => {
    const { service } = makeService();
    const categoryId = addCategory(service);
    const created = service.createProduct(
      WITHOUT_COST_VIEW,
      productInput(categoryId, { costCents: 100_000 }),
    );
    expect(created.costCents).toBeNull();
    expect(created.priceCents).toBe(125_000);
    const listed = service.listProducts(WITHOUT_COST_VIEW, { search: '', includeInactive: true });
    expect(listed.items[0]?.costCents).toBeNull();
    const ownerView = service.listProducts(OWNER, { search: '', includeInactive: true });
    expect(ownerView.items[0]?.costCents).toBe(100_000);
    const updated = service.updateProduct(
      WITHOUT_COST_VIEW,
      updateProductSchema.parse({ productId: created.id, priceCents: 130_000 }),
    );
    expect(updated.costCents).toBeNull();
  });

  it('updates products, clears or changes barcodes and keeps stock intact', async () => {
    const { db, service } = makeService();
    const categoryId = addCategory(service);
    const bakeryId = addCategory(service, 'Bakery');
    const created = service.createProduct(
      OWNER,
      productInput(categoryId, { weighed: false, lowStockLevelThousandths: 5000, barcode: 'ABC-1' }),
    );
    expect(created.barcode).toBe('ABC-1');

    const renamed = service.updateProduct(
      OWNER,
      updateProductSchema.parse({
        productId: created.id,
        name: 'Basmati Rice 1kg New',
        receiptName: 'Rice 1kg',
        categoryId: bakeryId,
        unit: 'pcs',
        weighed: false,
        priceCents: 130_000,
        lowStockLevelThousandths: 6000,
        vatExempt: true,
        barcode: '',
      }),
    );
    expect(renamed).toMatchObject({
      name: 'Basmati Rice 1kg New',
      receiptName: 'Rice 1kg',
      categoryId: bakeryId,
      categoryName: 'Bakery',
      unit: 'pcs',
      weighed: false,
      priceCents: 130_000,
      lowStockLevelThousandths: 6000,
      vatExempt: true,
      barcode: '',
      stockThousandths: 0,
    });

    const other = service.createProduct(
      OWNER,
      productInput(categoryId, { name: 'Other', barcode: 'XYZ-2' }),
    );
    const cleared = service.updateProduct(
      OWNER,
      updateProductSchema.parse({ productId: other.id, barcode: '' }),
    );
    expect(cleared.barcode).toBe('');
    const deactivated = service.updateProduct(
      OWNER,
      updateProductSchema.parse({ productId: other.id, active: false }),
    );
    expect(deactivated.active).toBe(false);

    const third = service.createProduct(
      OWNER,
      productInput(categoryId, { name: 'Third', barcode: 'NEW-3' }),
    );
    await expectAppError(
      () => service.updateProduct(OWNER, updateProductSchema.parse({ productId: other.id, barcode: 'NEW-3' })),
      'CONFLICT',
    );
    expect(third.barcode).toBe('NEW-3');

    const audit = listAuditLog(db, 20);
    expect(audit.filter((entry) => entry.action === 'product.updated').length).toBeGreaterThanOrEqual(2);
  });

  it('rejects fractional low-stock levels for unit products on update', async () => {
    const { service } = makeService();
    const categoryId = addCategory(service);
    const created = service.createProduct(
      OWNER,
      productInput(categoryId, { weighed: false, lowStockLevelThousandths: 2000 }),
    );
    // Bypass the schema to prove the service enforces the rule independently.
    await expectAppError(
      () =>
        service.updateProduct(OWNER, {
          productId: created.id,
          name: 'Renamed',
          receiptName: 'Renamed',
          barcode: '',
          categoryId,
          unit: 'pcs',
          weighed: false,
          costCents: 0,
          priceCents: 100,
          vatExempt: false,
          lowStockLevelThousandths: 1500,
          active: true,
          generateBarcode: false,
        }),
      'INVALID_INPUT',
    );
  });

  it('searches products by name, receipt name, barcode and category, with an inactive filter', async () => {
    const { service } = makeService();
    const groceries = addCategory(service, 'Groceries');
    const drinks = addCategory(service, 'Drinks');
    service.createProduct(
      OWNER,
      productInput(groceries, {
        name: 'Basmati Rice',
        receiptName: 'Rice',
        barcode: '4791001234567',
      }),
    );
    const cola = service.createProduct(
      OWNER,
      productInput(drinks, { name: 'Cola 500ml', weighed: false, lowStockLevelThousandths: 0 }),
    );
    service.createProduct(
      OWNER,
      productInput(groceries, {
        name: 'Old Stock',
        active: false,
        weighed: false,
        lowStockLevelThousandths: 0,
      }),
    );

    expect(service.listProducts(OWNER, { search: 'rice', includeInactive: true }).items).toHaveLength(1);
    expect(service.listProducts(OWNER, { search: 'drinks', includeInactive: true }).items[0]?.id).toBe(
      cola.id,
    );
    expect(
      service.listProducts(OWNER, { search: '4791001234567', includeInactive: true }).items[0]?.name,
    ).toBe('Basmati Rice');
    expect(service.listProducts(OWNER, { search: '', includeInactive: false }).total).toBe(2);
    expect(service.listProducts(OWNER, { search: '', includeInactive: true }).total).toBe(3);
    expect(service.listProducts(OWNER, { search: 'nothing', includeInactive: true })).toEqual({
      items: [],
      total: 0,
    });
  });
});

describe('stock receipts and adjustments', () => {
  function setupProduct(overrides: Record<string, unknown> = {}) {
    const context = makeService();
    const categoryId = addCategory(context.service);
    const product = context.service.createProduct(
      OWNER,
      productInput(categoryId, {
        name: 'Basmati Rice 1kg',
        weighed: true,
        costCents: 100_000,
        ...overrides,
      }),
    );
    return { ...context, product };
  }

  it('receives stock, stores the receipt and updates weighted average cost', async () => {
    const { db, service, product } = setupProduct();
    const supplier = service.createSupplier(
      OWNER,
      createSupplierSchema.parse({ name: 'Lanka Distributors' }),
    );
    const first = service.receiveStock(OWNER, {
      supplierId: supplier.id,
      reference: 'GRN-001',
      note: 'First delivery',
      lines: [{ productId: product.id, quantityThousandths: 10_000, unitCostCents: 100_000 }],
    });
    expect(first.totalCostCents).toBe(1_000_000);
    expect(first.lines).toEqual([
      {
        productId: product.id,
        productName: 'Basmati Rice 1kg',
        quantityThousandths: 10_000,
        unitCostCents: 100_000,
        lineTotalCents: 1_000_000,
        newStockThousandths: 10_000,
        newAverageCostCents: 100_000,
      },
    ]);

    clock += 60_000;
    const second = service.receiveStock(OWNER, {
      supplierId: supplier.id,
      reference: 'GRN-002',
      note: '',
      lines: [{ productId: product.id, quantityThousandths: 10_000, unitCostCents: 115_001 }],
    });
    // (10 * 1000.00 + 10 * 1150.01) / 20 = 1075.005 -> rounded half up to 1075.01.
    expect(second.lines[0]?.newAverageCostCents).toBe(107_501);
    expect(second.lines[0]?.newStockThousandths).toBe(20_000);

    const listed = service.listProducts(OWNER, { search: 'rice', includeInactive: true }).items[0];
    expect(listed).toMatchObject({ stockThousandths: 20_000, costCents: 107_501 });

    const receipts = db.prepare('SELECT * FROM goods_receipts ORDER BY id').all() as Record<
      string,
      unknown
    >[];
    expect(receipts).toHaveLength(2);
    expect(receipts[0]).toMatchObject({
      supplier_id: supplier.id,
      reference: 'GRN-001',
      note: 'First delivery',
      total_cost_cents: 1_000_000,
      received_by: 1,
    });
    const lines = db
      .prepare('SELECT * FROM goods_receipt_lines ORDER BY id')
      .all() as Record<string, unknown>[];
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      product_id: product.id,
      quantity_thousandths: 10_000,
      unit_cost_cents: 100_000,
      line_total_cents: 1_000_000,
    });
    const movements = db
      .prepare('SELECT * FROM stock_movements ORDER BY id')
      .all() as Record<string, unknown>[];
    expect(movements).toHaveLength(2);
    expect(movements[0]).toMatchObject({
      product_id: product.id,
      movement_type: 'goods_received',
      quantity_change_thousandths: 10_000,
      unit_cost_cents: 100_000,
      user_id: 1,
    });
    expect(movements[0]?.goods_receipt_line_id).toBe(lines[0]?.id);
    expect(service.listProducts(OWNER, { search: '', includeInactive: true }).items[0]?.stockThousandths).toBe(
      20_000,
    );

    const audit = listAuditLog(db, 20);
    expect(audit.some((entry) => entry.action === 'stock.received')).toBe(true);
  });

  it('hides cost totals and average cost from users without cost.view when receiving', () => {
    const { service, product } = setupProduct();
    const result = service.receiveStock(
      WITHOUT_COST_VIEW,
      {
        supplierId: null,
        reference: '',
        note: '',
        lines: [{ productId: product.id, quantityThousandths: 5000, unitCostCents: 100_000 }],
      },
    );
    expect(result.totalCostCents).toBeNull();
    expect(result.lines[0]).toMatchObject({
      newStockThousandths: 5000,
      newAverageCostCents: null,
    });
  });

  it('refuses receiving stock for inactive, unknown or repeated products and bad quantities', async () => {
    const { service, product } = setupProduct({
      name: 'Tea Packet',
      weighed: false,
      lowStockLevelThousandths: 1000,
    });
    const weighed = service.createProduct(
      OWNER,
      productInput(addCategory(service, 'Spices'), { name: 'Chilli', weighed: true }),
    );
    await expectAppError(
      () =>
        service.receiveStock(OWNER, {
          supplierId: 9999,
          reference: '',
          note: '',
          lines: [{ productId: product.id, quantityThousandths: 1000, unitCostCents: 100 }],
        }),
      'NOT_FOUND',
    );
    await expectAppError(
      () =>
        service.receiveStock(OWNER, {
          supplierId: null,
          reference: '',
          note: '',
          lines: [{ productId: 9999, quantityThousandths: 1000, unitCostCents: 100 }],
        }),
      'NOT_FOUND',
    );
    await expectAppError(
      () =>
        service.receiveStock(OWNER, {
          supplierId: null,
          reference: '',
          note: '',
          lines: [
            { productId: product.id, quantityThousandths: 500, unitCostCents: 100 },
          ],
        }),
      'INVALID_INPUT',
    );
    await expectAppError(
      () =>
        service.receiveStock(OWNER, {
          supplierId: null,
          reference: '',
          note: '',
          lines: [
            { productId: product.id, quantityThousandths: 1000, unitCostCents: 100 },
            { productId: product.id, quantityThousandths: 2000, unitCostCents: 100 },
          ],
        }),
      'INVALID_INPUT',
    );
    const fractional = service.receiveStock(OWNER, {
      supplierId: null,
      reference: '',
      note: '',
      lines: [{ productId: weighed.id, quantityThousandths: 1250, unitCostCents: 100 }],
    });
    expect(fractional.lines[0]?.newStockThousandths).toBe(1250);

    service.updateProduct(OWNER, updateProductSchema.parse({ productId: product.id, active: false }));
    await expectAppError(
      () =>
        service.receiveStock(OWNER, {
          supplierId: null,
          reference: '',
          note: '',
          lines: [{ productId: product.id, quantityThousandths: 1000, unitCostCents: 100 }],
        }),
      'NOT_ALLOWED',
    );
  });

  it('computes weighed receipt line totals half up and keeps the receipt atomic', async () => {
    const { db, service, product } = setupProduct({ weighed: true });
    const result = service.receiveStock(OWNER, {
      supplierId: null,
      reference: '',
      note: '',
      lines: [{ productId: product.id, quantityThousandths: 1500, unitCostCents: 333 }],
    });
    expect(result.lines[0]?.lineTotalCents).toBe(500); // 333 x 1.5 = 499.5 -> 500
    expect(result.totalCostCents).toBe(500);

    // A failing second line must leave no partial receipt behind.
    const other = service.createProduct(
      OWNER,
      productInput(addCategory(service, 'Other'), { name: 'Other', weighed: false, lowStockLevelThousandths: 0 }),
    );
    await expectAppError(
      () =>
        service.receiveStock(OWNER, {
          supplierId: null,
          reference: 'FAIL',
          note: '',
          lines: [
            { productId: product.id, quantityThousandths: 1000, unitCostCents: 100 },
            { productId: other.id, quantityThousandths: 1500, unitCostCents: 100 },
          ],
        }),
      'INVALID_INPUT',
    );
    expect(db.prepare('SELECT COUNT(*) AS count FROM goods_receipts').get()).toEqual({ count: 1 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()).toEqual({ count: 1 });
    const unchanged = service.listProducts(OWNER, { search: '', includeInactive: true }).items;
    expect(unchanged.find((item) => item.id === product.id)?.stockThousandths).toBe(1500);
    expect(unchanged.find((item) => item.id === other.id)?.stockThousandths).toBe(0);
  });

  it('adjusts stock with a required reason and blocks negative stock', async () => {
    const { db, service, product } = setupProduct();
    service.receiveStock(OWNER, {
      supplierId: null,
      reference: '',
      note: '',
      lines: [{ productId: product.id, quantityThousandths: 5000, unitCostCents: 100_000 }],
    });
    const added = service.adjustStock(OWNER, {
      productId: product.id,
      quantityChangeThousandths: 1250,
      reason: 'Found extra bag',
    });
    expect(added).toMatchObject({ productId: product.id, stockThousandths: 6250 });
    const removed = service.adjustStock(OWNER, {
      productId: product.id,
      quantityChangeThousandths: -250,
      reason: 'Damaged',
    });
    expect(removed.stockThousandths).toBe(6000);

    const insufficient = await expectAppError(
      () =>
        service.adjustStock(OWNER, {
          productId: product.id,
          quantityChangeThousandths: -6001,
          reason: 'Too much',
        }),
      'INSUFFICIENT_STOCK',
    );
    expect(insufficient.message).toContain('Not enough stock');
    expect(insufficient.message).toContain('6');

    const after = service.listProducts(OWNER, { search: '', includeInactive: true }).items[0];
    expect(after?.stockThousandths).toBe(6000);

    await expectAppError(
      () =>
        service.adjustStock(OWNER, {
          productId: product.id,
          quantityChangeThousandths: 1000,
          reason: '   ',
        }),
      'INVALID_INPUT',
    );
    await expectAppError(
      () =>
        service.adjustStock(OWNER, {
          productId: product.id,
          quantityChangeThousandths: 0,
          reason: 'Nothing',
        }),
      'INVALID_INPUT',
    );
    await expectAppError(
      () =>
        service.adjustStock(OWNER, {
          productId: 404,
          quantityChangeThousandths: 1000,
          reason: 'Missing',
        }),
      'NOT_FOUND',
    );

    const audit = listAuditLog(db, 20);
    const adjustments = audit.filter((entry) => entry.action === 'stock.adjusted');
    expect(adjustments).toHaveLength(2);
    expect(adjustments[0]?.details).toMatchObject({ reason: 'Damaged' });
  });

  it('refuses fractional adjustments for unit products and allows them for weighed products', async () => {
    const { service } = makeService();
    const categoryId = addCategory(service);
    const unitProduct = service.createProduct(
      OWNER,
      productInput(categoryId, { name: 'Soap', weighed: false, lowStockLevelThousandths: 0 }),
    );
    const weighed = service.createProduct(OWNER, productInput(categoryId, { name: 'Sugar' }));
    await expectAppError(
      () =>
        service.adjustStock(OWNER, {
          productId: unitProduct.id,
          quantityChangeThousandths: 500,
          reason: 'Half',
        }),
      'INVALID_INPUT',
    );
    const adjusted = service.adjustStock(OWNER, {
      productId: weighed.id,
      quantityChangeThousandths: 250,
      reason: 'Opening weighed stock',
    });
    expect(adjusted.stockThousandths).toBe(250);
  });

  it('derives stock as the exact sum of all movements', async () => {
    const { db, service, product } = setupProduct();
    service.receiveStock(OWNER, {
      supplierId: null,
      reference: '',
      note: '',
      lines: [{ productId: product.id, quantityThousandths: 1000, unitCostCents: 100 }],
    });
    service.adjustStock(OWNER, {
      productId: product.id,
      quantityChangeThousandths: -400,
      reason: 'Test',
    });
    db.prepare(
      `INSERT INTO stock_movements
        (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents, goods_receipt_line_id, reason, user_id)
       VALUES (?, ?, 'sale', -100, NULL, NULL, '', 1)`,
    ).run(product.id, '2026-12-16T12:00:00.000Z');
    const listed = service.listProducts(OWNER, { search: '', includeInactive: true }).items[0];
    expect(listed?.stockThousandths).toBe(500);
  });
});

describe('CSV product import', () => {
  const HEADER = 'name,receipt_name,barcode,category,unit,cost,price,vat,low_stock_level,active';

  function csv(...rows: string[]): string {
    return [HEADER, ...rows].join('\n');
  }

  it('previews valid rows, applies defaults and parses quoted fields and BOM', () => {
    const { service } = makeService();
    const preview = service.previewProductImport(
      `\uFEFF${csv(
        'Basmati Rice 1kg,,4791001234567,Groceries,kg,1000.00,"1,250.50",taxable,2,yes',
        '"Tea, Premium ""Gold""",Tea,,Drinks,pcs,300,450,exempt,0,no',
      )}`,
    );
    expect(preview.errors).toEqual([]);
    expect(preview.valid).toBe(true);
    expect(preview.rows).toHaveLength(2);
    expect(preview.rows[0]).toMatchObject({
      rowNumber: 2,
      name: 'Basmati Rice 1kg',
      receiptName: 'Basmati Rice 1kg',
      barcode: '4791001234567',
      categoryName: 'Groceries',
      unit: 'kg',
      costCents: 100_000,
      priceCents: 125_050,
      vatExempt: false,
      lowStockLevelThousandths: 2000,
      active: true,
    });
    expect(preview.rows[1]).toMatchObject({
      rowNumber: 3,
      name: 'Tea, Premium "Gold"',
      receiptName: 'Tea',
      barcode: '',
      vatExempt: true,
      active: false,
      priceCents: 45_000,
    });
  });

  it('reports row errors before saving anything', () => {
    const { service } = makeService();
    const categoryId = addCategory(service);
    service.createProduct(OWNER, productInput(categoryId, { name: 'Existing', barcode: '5555' }));
    const preview = service.previewProductImport(
      csv(
        'Good Item,,1111,Groceries,pcs,10,20,taxable,1,yes',
        ',,2222,Groceries,pcs,10,20,taxable,1,yes',
        `${'X'.repeat(101)},,000482-7Q4K,Groceries,pcs,10,20,taxable,1,yes`,
        'Bad Price,,3333,Groceries,pcs,10,20.999,taxable,1,yes',
        'Duplicate,,1111,Groceries,pcs,10,20,taxable,1,yes',
        'Existing Barcode,,5555,Groceries,pcs,10,20,taxable,1,yes',
        'Bad Vat,,4444,Groceries,pcs,10,20,maybe,1,yes',
        'Bad Low,,6666,Groceries,pcs,10,20,taxable,1.5,yes',
        'Bad Active,,7777,Groceries,pcs,10,20,taxable,1,maybe',
        'Too Few,,,,,,,',
      ),
    );
    expect(preview.valid).toBe(false);
    expect(preview.rows.map((row) => row.name)).toEqual(['Good Item']);
    const messages = preview.errors.map((error) => `${error.row}: ${error.message}`).join('\n');
    expect(messages).toContain('3: Name is required.');
    expect(messages).toContain('4: Name is too long.');
    expect(messages).toContain(
      '4: Barcode must be 4 to 64 letters, numbers, dots, dashes or underscores and cannot look like a receipt code.',
    );
    expect(messages).toContain('5: Price must be a non-negative amount with up to 2 decimals.');
    expect(messages).toContain('6: Duplicate barcode (also on row 2).');
    expect(messages).toContain('7: Barcode already belongs to another product.');
    expect(messages).toContain('8: VAT must be taxable or exempt.');
    expect(messages).toContain('9: Low-stock level must be a whole number of zero or more.');
    expect(messages).toContain('10: Active must be yes or no.');
    expect(messages).toContain('11: Expected 10 columns but found 8.');
  });

  it('rejects bad headers, empty files, unclosed quotes and over-long receipt names', () => {
    const { service } = makeService();
    expect(service.previewProductImport('').errors[0]?.message).toMatch(/empty/i);
    expect(service.previewProductImport(`${HEADER}\n`).errors[0]?.message).toMatch(/no product rows/i);
    expect(
      service.previewProductImport('name,price\nTea,100').errors[0]?.message,
    ).toContain('The first row must be the header');
    expect(
      service.previewProductImport(`${HEADER}\n"Tea,,1234,Groceries,pcs,10,20,taxable,1,yes`).errors[0]
        ?.message,
    ).toMatch(/unclosed quote/i);
    const preview = service.previewProductImport(
      csv(`Tea,${'R'.repeat(33)},,Groceries,pcs,10,20,taxable,1,yes`),
    );
    expect(preview.errors.map((error) => error.message)).toContain(
      'Receipt name can be at most 32 characters.',
    );
  });

  it('imports all valid rows in one transaction, creating missing categories once', async () => {
    const { db, service } = makeService();
    addCategory(service, 'groceries');
    const validCsv = csv(
      'Basmati Rice,,1111,Groceries,kg,1000,1250,taxable,2,yes',
      'Dhal,,2222,Groceries,kg,400,520,taxable,1,yes',
      'Cola,,,Drinks,pcs,150,200,exempt,6,no',
    );
    const preview = service.previewProductImport(validCsv);
    expect(preview.valid).toBe(true);
    const result = service.commitProductImport(OWNER, validCsv);
    expect(result).toEqual({ imported: 3 });
    expect(service.listCategories().map((category) => category.name)).toEqual(['Drinks', 'groceries']);
    const products = service.listProducts(OWNER, { search: '', includeInactive: true });
    expect(products.total).toBe(3);
    expect(products.items.find((item) => item.name === 'Cola')).toMatchObject({
      categoryName: 'Drinks',
      vatExempt: true,
      active: false,
      stockThousandths: 0,
      barcode: '',
    });
    const audit = listAuditLog(db, 20);
    expect(audit.some((entry) => entry.action === 'products.imported')).toBe(true);
    expect(audit.filter((entry) => entry.action === 'category.created')).toHaveLength(2);

    await expectAppError(
      () => service.commitProductImport(OWNER, csv('Bad,,1111,Groceries,pcs,10,20,taxable,1,yes')),
      'INVALID_INPUT',
    );
  });

  it('rejects commit when the CSV has any errors and leaves products unchanged', async () => {
    const { db, service } = makeService();
    const before = db.prepare('SELECT COUNT(*) AS count FROM products').get();
    await expectAppError(
      () =>
        service.commitProductImport(
          OWNER,
          csv(
            'Valid,,1111,Groceries,pcs,10,20,taxable,1,yes',
            'Invalid,,2222,Groceries,pcs,abc,20,taxable,1,yes',
          ),
        ),
      'INVALID_INPUT',
    );
    expect(db.prepare('SELECT COUNT(*) AS count FROM products').get()).toEqual(before);
    expect(service.listCategories()).toEqual([]);
  });
});

describe('inventory service errors are AppError', () => {
  it('uses AppError for duplicate categories', async () => {
    const { service } = makeService();
    service.createCategory(OWNER, createCategorySchema.parse({ name: 'A' }));
    const error = await expectAppError(
      () => service.createCategory(OWNER, createCategorySchema.parse({ name: 'a' })),
      'CONFLICT',
    );
    expect(error).toBeInstanceOf(AppError);
  });
});

// Keeps TypeScript honest about helper input typing used above.
const _typecheck: CreateProductInput | null = null;
void _typecheck;
