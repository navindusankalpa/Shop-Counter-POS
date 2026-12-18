import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { closeDatabase, openDatabase } from '../../src/main/db/database';
import { applyMigrations } from '../../src/main/db/migrate';
import { listAuditLog } from '../../src/main/services/audit';
import {
  BillingService,
  CHECK_CODE_PATTERN,
  withinDiscountLimit,
} from '../../src/main/services/billingService';
import type { SecretHasher } from '../../src/main/services/hasher';
import type { Principal } from '../../src/shared/auth';
import {
  createSaleSchema,
  heldBillIdSchema,
  holdBillSchema,
  lookupProductsSchema,
  receiptSearchSchema,
  saveOpenBillSchema,
  type BillingState,
  type CreateSaleData,
  type CreateSaleInput,
  type HeldBillItem,
} from '../../src/shared/billing';
import { ReturnService } from '../../src/main/services/returnService';
import { createReturnSchema } from '../../src/shared/returns';
import { PERMISSION_KEYS, type Permission } from '../../src/shared/permissions';
import type { VatPriceMode } from '../../src/shared/money';
import {
  createTestDatabase,
  createTestHasher,
  expectAppError,
  realMigrationsDir,
} from './testSupport';

type TestDb = ReturnType<typeof createTestDatabase>;
const openDbs: TestDb[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    if (db.open) {
      db.close();
    }
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const NOW = '2026-12-16T10:00:00.000Z';
const ALL_PERMISSIONS = new Set<Permission>(PERMISSION_KEYS);
const OWNER_PIN = '246810';
const ADMIN_PIN = '112233';
const CASHIER_PIN = '135790';

const OWNER: Principal = {
  id: 1,
  name: 'Nimal Perera',
  username: 'nimal',
  role: 'owner',
  permissions: ALL_PERMISSIONS,
  discountLimitPercent: 100,
};

const ADMIN: Principal = {
  id: 2,
  name: 'Sunil Silva',
  username: 'sunil',
  role: 'admin',
  permissions: ALL_PERMISSIONS,
  discountLimitPercent: 20,
};

const CASHIER: Principal = {
  id: 3,
  name: 'Kamala Silva',
  username: 'kamala',
  role: 'user',
  permissions: new Set<Permission>(['sales.create', 'sales.discount', 'day.manage']),
  discountLimitPercent: 5,
};

function pinHash(pin: string): string {
  return `testhash:${crypto.createHash('sha256').update(pin).digest('hex')}`;
}

const WORKED_ITEMS: readonly HeldBillItem[] = [
  { productId: 1, quantityThousandths: 1000, itemDiscountCents: 0 },
  { productId: 2, quantityThousandths: 2000, itemDiscountCents: 10_000 },
  { productId: 3, quantityThousandths: 1000, itemDiscountCents: 0 },
  { productId: 4, quantityThousandths: 3000, itemDiscountCents: 0 },
];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shopcounter-billing-'));
  tempDirs.push(dir);
  return dir;
}

interface ProductSeed {
  readonly id: number;
  readonly name: string;
  readonly barcode: string;
  readonly unit: string;
  readonly weighed: 0 | 1;
  readonly costCents: number;
  readonly priceCents: number;
  readonly vatExempt: 0 | 1;
  readonly active: 0 | 1;
  readonly stockThousandths: number;
}

const PRODUCTS: readonly ProductSeed[] = [
  {
    id: 1,
    name: 'Samba Rice 5kg',
    barcode: '4791001234567',
    unit: 'pcs',
    weighed: 0,
    costCents: 100_000,
    priceCents: 125_000,
    vatExempt: 0,
    active: 1,
    stockThousandths: 10_000,
  },
  {
    id: 2,
    name: 'Milk Powder 400g',
    barcode: '4791001234568',
    unit: 'pcs',
    weighed: 0,
    costCents: 90_000,
    priceCents: 118_000,
    vatExempt: 0,
    active: 1,
    stockThousandths: 10_000,
  },
  {
    id: 3,
    name: 'Ceylon Tea 200g',
    barcode: '4791001234569',
    unit: 'pcs',
    weighed: 0,
    costCents: 40_000,
    priceCents: 54_000,
    vatExempt: 0,
    active: 1,
    stockThousandths: 10_000,
  },
  {
    id: 4,
    name: 'Bath Soap 100g',
    barcode: '4791001234570',
    unit: 'pcs',
    weighed: 0,
    costCents: 10_000,
    priceCents: 15_000,
    vatExempt: 0,
    active: 1,
    stockThousandths: 20_000,
  },
  {
    id: 5,
    name: 'Fresh Milk 1L',
    barcode: '4791001234571',
    unit: 'pcs',
    weighed: 0,
    costCents: 30_000,
    priceCents: 50_000,
    vatExempt: 1,
    active: 1,
    stockThousandths: 10_000,
  },
  {
    id: 6,
    name: 'Discontinued Item',
    barcode: '4791001234572',
    unit: 'pcs',
    weighed: 0,
    costCents: 5_000,
    priceCents: 10_000,
    vatExempt: 0,
    active: 0,
    stockThousandths: 10_000,
  },
  {
    id: 7,
    name: 'Sugar 1kg',
    barcode: '4791001234573',
    unit: 'kg',
    weighed: 1,
    costCents: 20_000,
    priceCents: 25_000,
    vatExempt: 0,
    active: 1,
    stockThousandths: 5_000,
  },
  {
    id: 8,
    name: 'Empty Shelf Item',
    barcode: '4791001234574',
    unit: 'pcs',
    weighed: 0,
    costCents: 1_000,
    priceCents: 5_000,
    vatExempt: 0,
    active: 1,
    stockThousandths: 0,
  },
];

interface SeedOptions {
  readonly vatEnabled?: boolean;
  readonly vatPriceMode?: VatPriceMode;
  readonly openBusinessDay?: boolean;
}

function seedWorld(db: Database.Database, options: SeedOptions = {}): void {
  const insertUser = db.prepare(
    `INSERT INTO users
      (id, name, username, role, password_hash, pin_hash, recovery_code_hash, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'hash', ?, ?, ?, ?, ?)`,
  );
  insertUser.run(1, 'Nimal Perera', 'nimal', 'owner', pinHash(OWNER_PIN), 'recovery-hash', 1, NOW, NOW);
  insertUser.run(2, 'Sunil Silva', 'sunil', 'admin', pinHash(ADMIN_PIN), null, 1, NOW, NOW);
  insertUser.run(3, 'Kamala Silva', 'kamala', 'user', pinHash(CASHIER_PIN), null, 1, NOW, NOW);
  insertUser.run(4, 'Old Manager', 'oldmanager', 'admin', pinHash('998877'), null, 0, NOW, NOW);
  insertUser.run(5, 'No Discount Admin', 'nodiscount', 'admin', pinHash('556677'), null, 1, NOW, NOW);

  const insertPermission = db.prepare(
    `INSERT INTO user_permissions (user_id, permission_key, discount_limit_percent)
     VALUES (?, ?, ?)`,
  );
  insertPermission.run(1, 'sales.create', null);
  insertPermission.run(1, 'sales.discount', 100);
  insertPermission.run(2, 'sales.create', null);
  insertPermission.run(2, 'sales.discount', 20);
  insertPermission.run(3, 'sales.create', null);
  insertPermission.run(3, 'sales.discount', 5);
  insertPermission.run(4, 'sales.discount', 50);
  insertPermission.run(5, 'sales.create', null);

  db.prepare(
    `INSERT INTO shop_settings
      (id, shop_name, address_line_1, address_line_2, telephone_1, email_1, receipt_footer,
       vat_enabled, vat_rate_bps, vat_price_mode, vat_tin, vat_branch_code, updated_at)
     VALUES (1, 'Perera Stores', '12 Temple Street', 'Kandy', '081 222 3344',
             'shop@example.com', 'Thank you', ?, 1800, ?, '123456789', 'BR01', ?)`,
  ).run(options.vatEnabled === true ? 1 : 0, options.vatPriceMode ?? 'inclusive', NOW);

  db.prepare(
    `INSERT INTO categories (id, name, created_at, updated_at) VALUES (1, 'Groceries', ?, ?)`,
  ).run(NOW, NOW);

  const insertProduct = db.prepare(
    `INSERT INTO products
      (id, name, receipt_name, barcode, category_id, unit, weighed, cost_cents, price_cents,
       vat_exempt, low_stock_level_thousandths, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
  );
  const insertStock = db.prepare(
    `INSERT INTO stock_movements
      (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
       goods_receipt_line_id, reason, user_id)
     VALUES (?, ?, 'opening', ?, NULL, NULL, 'Opening stock', 1)`,
  );
  for (const product of PRODUCTS) {
    insertProduct.run(
      product.id,
      product.name,
      product.name,
      product.barcode,
      product.unit,
      product.weighed,
      product.costCents,
      product.priceCents,
      product.vatExempt,
      product.active,
      NOW,
      NOW,
    );
    if (product.stockThousandths > 0) {
      insertStock.run(product.id, NOW, product.stockThousandths);
    }
  }

  if (options.openBusinessDay !== false) {
    db.prepare(
      `INSERT INTO business_days
        (id, business_date, opened_at, opened_by, opening_cash_cents, is_open)
       VALUES (1, '2026-12-16', ?, 1, 500_000, 1)`,
    ).run(NOW);
  }
}

interface World {
  readonly db: Database.Database;
  readonly billing: BillingService;
  readonly hasher: SecretHasher;
  advanceMs(ms: number): void;
}

function createWorld(options: SeedOptions = {}): World {
  const db = createTestDatabase();
  openDbs.push(db);
  seedWorld(db, options);
  let current = Date.parse(NOW);
  const now = (): Date => new Date(current);
  const hasher = createTestHasher();
  const billing = new BillingService(db, {
    now,
    hasher,
    generateCheckCode: () => '7Q4K',
  });
  return {
    db,
    billing,
    hasher,
    advanceMs(ms: number) {
      current += ms;
    },
  };
}

function workedSale(overrides: Partial<CreateSaleInput> = {}): CreateSaleData {
  return createSaleSchema.parse({
    clientRequestId: 'req-worked',
    items: WORKED_ITEMS,
    billDiscountCents: 0,
    payments: [{ method: 'cash', amountCents: 450_000, tenderedCents: 500_000 }],
    ...overrides,
  });
}

function singleSale(
  overrides: Partial<CreateSaleInput> & { readonly item?: HeldBillItem; readonly totalCents?: number },
): CreateSaleData {
  const item = overrides.item ?? { productId: 1, quantityThousandths: 1000, itemDiscountCents: 0 };
  const totalCents = overrides.totalCents ?? 125_000;
  return createSaleSchema.parse({
    clientRequestId: overrides.clientRequestId ?? 'req-single',
    items: overrides.items ?? [item],
    billDiscountCents: overrides.billDiscountCents ?? 0,
    payments: overrides.payments ?? [
      { method: 'cash', amountCents: totalCents, tenderedCents: totalCents },
    ],
    ...(overrides.discountApprovalPin !== undefined
      ? { discountApprovalPin: overrides.discountApprovalPin }
      : {}),
  });
}

function auditActions(db: Database.Database): string[] {
  return listAuditLog(db, 100).map((entry) => entry.action);
}

function stockOf(db: Database.Database, productId: number): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(quantity_change_thousandths), 0) AS stock
       FROM stock_movements WHERE product_id = ?`,
    )
    .get(productId) as { stock: number };
  return row.stock;
}

function countRows(db: Database.Database, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
  return row.count;
}

describe('billing helpers', () => {
  it('checks discount limits with whole numbers and no floating point', () => {
    expect(withinDiscountLimit(0, 100_000, 0)).toBe(true);
    expect(withinDiscountLimit(1, 100_000, 0)).toBe(false);
    expect(withinDiscountLimit(10_000, 100_000, 10)).toBe(true);
    expect(withinDiscountLimit(10_001, 100_000, 10)).toBe(false);
    expect(withinDiscountLimit(99_999, 100_000, 100)).toBe(true);
    expect(withinDiscountLimit(1, 0, 50)).toBe(false);
  });

  it('uses the check code alphabet without ambiguous characters', () => {
    expect(CHECK_CODE_PATTERN.test('7Q4K')).toBe(true);
    expect(CHECK_CODE_PATTERN.test('0000')).toBe(false);
    expect(CHECK_CODE_PATTERN.test('IIII')).toBe(false);
    expect(CHECK_CODE_PATTERN.test('LLLL')).toBe(false);
    expect(CHECK_CODE_PATTERN.test('7q4k')).toBe(false);
    expect(CHECK_CODE_PATTERN.test('7Q4')).toBe(false);
  });
});

describe('product lookup for billing', () => {
  it('finds active products by exact barcode or partial name, with stock on hand', () => {
    const { billing, db } = createWorld();
    const byBarcode = billing.lookupProducts(lookupProductsSchema.parse({ query: '4791001234567' }));
    expect(byBarcode).toHaveLength(1);
    expect(byBarcode[0]).toMatchObject({
      id: 1,
      name: 'Samba Rice 5kg',
      barcode: '4791001234567',
      priceCents: 125_000,
      stockThousandths: 10_000,
      weighed: false,
      vatExempt: false,
    });

    const byName = billing.lookupProducts(lookupProductsSchema.parse({ query: 'tea' }));
    expect(byName.map((item) => item.name)).toEqual(['Ceylon Tea 200g']);

    const inactive = billing.lookupProducts(lookupProductsSchema.parse({ query: 'Discontinued' }));
    expect(inactive).toEqual([]);

    const sugar = billing.lookupProducts(lookupProductsSchema.parse({ query: '4791001234573' }));
    expect(sugar[0]).toMatchObject({ id: 7, unit: 'kg', weighed: true, stockThousandths: 5_000 });
    expect(countRows(db, 'sales')).toBe(0);
  });

  it('finds part of a barcode, and puts an exact barcode first', () => {
    const { billing } = createWorld();
    const partial = billing.lookupProducts(lookupProductsSchema.parse({ query: '1234568' }));
    expect(partial.map((item) => item.barcode)).toEqual(['4791001234568']);

    const many = billing.lookupProducts(lookupProductsSchema.parse({ query: '47910012345' }));
    expect(many.length).toBeGreaterThanOrEqual(3);

    const exact = billing.lookupProducts(lookupProductsSchema.parse({ query: '4791001234568' }));
    expect(exact[0]?.barcode).toBe('4791001234568');
  });
});

describe('open bill draft', () => {
  it('saves, recalculates and clears the open bill', () => {
    const { billing, db } = createWorld({ vatEnabled: true, vatPriceMode: 'inclusive' });
    const saved = billing.saveOpenBill(
      OWNER,
      saveOpenBillSchema.parse({ items: WORKED_ITEMS, billDiscountCents: 0 }),
    );
    expect(saved.dayOpen).toBe(true);
    expect(saved.heldBillsCount).toBe(0);
    expect(saved.bill).not.toBeNull();
    expect(saved.bill?.lines).toHaveLength(4);
    expect(saved.bill?.grossCents).toBe(460_000);
    expect(saved.bill?.itemDiscountTotalCents).toBe(10_000);
    expect(saved.bill?.netCents).toBe(450_000);
    expect(saved.bill?.totalCents).toBe(450_000);
    expect(saved.bill?.vatCents).toBe(68_644);
    expect(saved.bill?.valueExcludingVatCents).toBe(381_356);
    expect(saved.bill?.vatEnabled).toBe(true);
    expect(saved.bill?.vatRateBps).toBe(1800);
    expect(saved.bill?.vatPriceMode).toBe('inclusive');

    const reloaded = billing.getState();
    expect(reloaded.bill?.totalCents).toBe(450_000);
    expect(reloaded.bill?.lines[1]).toMatchObject({
      productId: 2,
      listPriceCents: 118_000,
      itemDiscountCents: 10_000,
      quantityThousandths: 2000,
    });

    // Saving again replaces the same open draft slot.
    const updated = billing.saveOpenBill(
      OWNER,
      saveOpenBillSchema.parse({
        items: [{ productId: 1, quantityThousandths: 2000 }],
        billDiscountCents: 5_000,
      }),
    );
    expect(updated.bill?.lines).toHaveLength(1);
    expect(updated.bill?.grossCents).toBe(250_000);
    expect(updated.bill?.billDiscountCents).toBe(5_000);
    expect(updated.bill?.netCents).toBe(245_000);
    expect(countRows(db, 'held_bills')).toBe(1);

    const cleared = billing.saveOpenBill(
      OWNER,
      saveOpenBillSchema.parse({ items: [], billDiscountCents: 0 }),
    );
    expect(cleared.bill).toBeNull();
    expect(countRows(db, 'held_bills')).toBe(0);
  });

  it('rejects discounts larger than the bill and non-whole quantities for unit products', () => {
    const { billing } = createWorld();
    expect(() =>
      billing.saveOpenBill(
        OWNER,
        saveOpenBillSchema.parse({
          items: [{ productId: 1, quantityThousandths: 1000 }],
          billDiscountCents: 125_001,
        }),
      ),
    ).toThrow(/Bill discount cannot be more than the bill subtotal/);
    expect(() =>
      billing.saveOpenBill(
        OWNER,
        saveOpenBillSchema.parse({
          items: [{ productId: 1, quantityThousandths: 1000, itemDiscountCents: 125_001 }],
          billDiscountCents: 0,
        }),
      ),
    ).toThrow(/Item discount cannot be more than the line total/);
    expect(() =>
      billing.saveOpenBill(
        OWNER,
        saveOpenBillSchema.parse({
          items: [{ productId: 1, quantityThousandths: 1500 }],
          billDiscountCents: 0,
        }),
      ),
    ).toThrow(/whole quantity/);
  });

  it('keeps the open bill and held bills across a database restart', () => {
    const tempDir = makeTempDir();
    const dbPath = path.join(tempDir, 'shop.db');
    let db = openDatabase(dbPath);
    applyMigrations(db, {
      migrationsDir: realMigrationsDir,
      backupDir: path.join(tempDir, 'backups'),
    });
    seedWorld(db, { vatEnabled: true, vatPriceMode: 'inclusive' });
    let billing = new BillingService(db, {
      now: () => new Date(NOW),
      hasher: createTestHasher(),
      generateCheckCode: () => '7Q4K',
    });
    billing.saveOpenBill(
      OWNER,
      saveOpenBillSchema.parse({ items: WORKED_ITEMS, billDiscountCents: 0 }),
    );
    closeDatabase(db);

    db = openDatabase(dbPath);
    openDbs.push(db);
    billing = new BillingService(db, {
      now: () => new Date(NOW),
      hasher: createTestHasher(),
      generateCheckCode: () => '7Q4K',
    });
    const restored = billing.getState();
    expect(restored.bill?.totalCents).toBe(450_000);
    expect(restored.bill?.lines).toHaveLength(4);

    billing.holdBill(OWNER, holdBillSchema.parse({ label: 'Table 7' }));
    closeDatabase(db);

    db = openDatabase(dbPath);
    openDbs.push(db);
    billing = new BillingService(db, {
      now: () => new Date(NOW),
      hasher: createTestHasher(),
      generateCheckCode: () => '7Q4K',
    });
    expect(billing.getState()).toEqual({ bill: null, dayOpen: true, heldBillsCount: 1 });
    const held = billing.listHeldBills();
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({
      label: 'Table 7',
      itemCount: 4,
      totalCents: 450_000,
      cashierName: 'Nimal Perera',
    });
    const resumed = billing.resumeHeldBill(
      OWNER,
      heldBillIdSchema.parse({ heldBillId: held[0]?.id }),
    );
    expect(resumed.bill?.totalCents).toBe(450_000);
    expect(resumed.heldBillsCount).toBe(0);
  });
});

describe('worked VAT examples and sale totals', () => {
  it('matches the docs/03 inclusive VAT worked example end to end', async () => {
    const world = createWorld({ vatEnabled: true, vatPriceMode: 'inclusive' });
    const { billing, db } = world;
    billing.saveOpenBill(
      OWNER,
      saveOpenBillSchema.parse({ items: WORKED_ITEMS, billDiscountCents: 0 }),
    );

    const sale = await billing.createSale(OWNER, workedSale());
    expect(sale.billNumber).toBe('B-000001');
    expect(sale.checkCode).toBe('7Q4K');
    expect(sale.soldAt).toBe(NOW);
    expect(sale.cashierName).toBe('Nimal Perera');
    expect(sale.vatEnabled).toBe(true);
    expect(sale.vatRateBps).toBe(1800);
    expect(sale.vatPriceMode).toBe('inclusive');
    expect(sale.grossCents).toBe(460_000);
    expect(sale.itemDiscountTotalCents).toBe(10_000);
    expect(sale.billDiscountCents).toBe(0);
    expect(sale.discountTotalCents).toBe(10_000);
    expect(sale.netCents).toBe(450_000);
    expect(sale.taxableNetCents).toBe(450_000);
    expect(sale.vatCents).toBe(68_644);
    expect(sale.totalCents).toBe(450_000);
    expect(sale.valueExcludingVatCents).toBe(381_356);
    expect(sale.lines).toHaveLength(4);
    expect(sale.lines[1]).toMatchObject({
      productId: 2,
      productName: 'Milk Powder 400g',
      receiptName: 'Milk Powder 400g',
      quantityThousandths: 2000,
      listPriceCents: 118_000,
      paidUnitPriceCents: 113_000,
      itemDiscountCents: 10_000,
      billDiscountCents: 0,
      netCents: 226_000,
    });
    expect(sale.lines.reduce((sum, line) => sum + line.vatCents, 0)).toBe(68_644);
    expect(sale.lines.reduce((sum, line) => sum + line.totalCents, 0)).toBe(450_000);
    expect(sale.lines.reduce((sum, line) => sum + line.valueExcludingVatCents, 0)).toBe(381_356);
    expect(sale.payments).toEqual([
      { method: 'cash', amountCents: 450_000, tenderedCents: 500_000, changeCents: 50_000 },
    ]);
    expect(sale.changeCents).toBe(50_000);

    const row = db.prepare('SELECT * FROM sales WHERE id = ?').get(sale.saleId) as Record<
      string,
      unknown
    >;
    expect(row).toMatchObject({
      bill_number: 'B-000001',
      check_code: '7Q4K',
      client_request_id: 'req-worked',
      business_day_id: 1,
      cashier_id: 1,
      cashier_name: 'Nimal Perera',
      sold_at: NOW,
      vat_enabled: 1,
      vat_rate_bps: 1800,
      vat_price_mode: 'inclusive',
      vat_tin: '123456789',
      vat_branch_code: 'BR01',
      gross_cents: 460_000,
      item_discount_cents: 10_000,
      bill_discount_cents: 0,
      discount_total_cents: 10_000,
      net_cents: 450_000,
      taxable_net_cents: 450_000,
      vat_cents: 68_644,
      total_cents: 450_000,
      value_excluding_vat_cents: 381_356,
    });
    expect(JSON.parse(String(row.shop_snapshot))).toMatchObject({
      shopName: 'Perera Stores',
      addressLines: ['12 Temple Street', 'Kandy'],
      telephones: ['081 222 3344'],
      emails: ['shop@example.com'],
      receiptFooter: 'Thank you',
    });

    const lineRows = db
      .prepare('SELECT * FROM sale_lines WHERE sale_id = ? ORDER BY line_number')
      .all(sale.saleId) as Record<string, unknown>[];
    expect(lineRows).toHaveLength(4);
    expect(lineRows[1]).toMatchObject({
      line_number: 2,
      product_id: 2,
      product_name: 'Milk Powder 400g',
      receipt_name: 'Milk Powder 400g',
      unit: 'pcs',
      weighed: 0,
      quantity_thousandths: 2000,
      list_price_cents: 118_000,
      paid_unit_price_cents: 113_000,
      cost_cents: 90_000,
      gross_cents: 236_000,
      item_discount_cents: 10_000,
      net_cents: 226_000,
      vat_exempt: 0,
    });
    const paymentRows = db
      .prepare('SELECT * FROM payments WHERE sale_id = ?')
      .all(sale.saleId) as Record<string, unknown>[];
    expect(paymentRows).toEqual([
      {
        id: expect.any(Number),
        sale_id: sale.saleId,
        method: 'cash',
        amount_cents: 450_000,
        tendered_cents: 500_000,
        change_cents: 50_000,
        created_at: NOW,
      },
    ]);

    expect(stockOf(db, 1)).toBe(9_000);
    expect(stockOf(db, 2)).toBe(8_000);
    expect(stockOf(db, 3)).toBe(9_000);
    expect(stockOf(db, 4)).toBe(17_000);
    expect(stockOf(db, 5)).toBe(10_000);
    expect(db.prepare("SELECT value FROM counters WHERE name = 'bill'").get()).toEqual({
      value: 1,
    });
    // The open draft is cleared once the sale completes.
    expect(db.prepare('SELECT COUNT(*) AS count FROM held_bills').get()).toEqual({ count: 0 });
    expect(billing.getState()).toEqual({ bill: null, dayOpen: true, heldBillsCount: 0 });

    const audits = listAuditLog(db, 20);
    expect(audits[0]?.action).toBe('sale.completed');
    expect(audits[0]?.userId).toBe(1);
    expect(audits[0]?.details).toMatchObject({
      saleId: sale.saleId,
      billNumber: 'B-000001',
      totalCents: 450_000,
      vatCents: 68_644,
      discountTotalCents: 10_000,
      lineCount: 4,
      cashCents: 450_000,
      cardCents: 0,
      changeCents: 50_000,
    });
  });

  it('matches the docs/03 exclusive VAT worked example end to end', async () => {
    const { billing } = createWorld({ vatEnabled: true, vatPriceMode: 'exclusive' });
    const sale = await billing.createSale(
      OWNER,
      workedSale({
        payments: [{ method: 'cash', amountCents: 531_000, tenderedCents: 531_000 }],
      }),
    );
    expect(sale.grossCents).toBe(460_000);
    expect(sale.netCents).toBe(450_000);
    expect(sale.taxableNetCents).toBe(450_000);
    expect(sale.vatCents).toBe(81_000);
    expect(sale.totalCents).toBe(531_000);
    expect(sale.valueExcludingVatCents).toBe(450_000);
    expect(sale.vatPriceMode).toBe('exclusive');
    expect(sale.lines.reduce((sum, line) => sum + line.vatCents, 0)).toBe(81_000);
    expect(sale.lines.reduce((sum, line) => sum + line.totalCents, 0)).toBe(531_000);
    expect(sale.changeCents).toBe(0);
  });

  it('turns VAT off cleanly: zero VAT and total unchanged', async () => {
    const { billing, db } = createWorld({ vatEnabled: false });
    const sale = await billing.createSale(
      OWNER,
      workedSale({
        payments: [{ method: 'cash', amountCents: 450_000, tenderedCents: 450_000 }],
      }),
    );
    expect(sale.vatEnabled).toBe(false);
    expect(sale.vatCents).toBe(0);
    expect(sale.totalCents).toBe(450_000);
    expect(sale.netCents).toBe(450_000);
    expect(sale.valueExcludingVatCents).toBe(450_000);
    expect(sale.lines.every((line) => line.vatCents === 0)).toBe(true);
    const row = db
      .prepare('SELECT vat_enabled, vat_cents, total_cents FROM sales WHERE id = ?')
      .get(sale.saleId);
    expect(row).toEqual({ vat_enabled: 0, vat_cents: 0, total_cents: 450_000 });
  });

  it('does not charge VAT on VAT-exempt lines', async () => {
    const { billing } = createWorld({ vatEnabled: true, vatPriceMode: 'inclusive' });
    const sale = await billing.createSale(
      OWNER,
      singleSale({
        item: { productId: 5, quantityThousandths: 2000, itemDiscountCents: 0 },
        totalCents: 100_000,
      }),
    );
    expect(sale.grossCents).toBe(100_000);
    expect(sale.taxableNetCents).toBe(0);
    expect(sale.vatCents).toBe(0);
    expect(sale.totalCents).toBe(100_000);
    expect(sale.lines[0]?.vatExempt).toBe(true);
    expect(sale.lines[0]?.vatCents).toBe(0);
  });

  it('applies bill discounts proportionally and keeps line sums exact', async () => {
    const { billing } = createWorld({ vatEnabled: true, vatPriceMode: 'exclusive' });
    const sale = await billing.createSale(
      OWNER,
      singleSale({
        clientRequestId: 'req-bill-discount',
        items: [
          { productId: 1, quantityThousandths: 1000, itemDiscountCents: 0 },
          { productId: 3, quantityThousandths: 1000, itemDiscountCents: 0 },
        ],
        billDiscountCents: 10_000,
        totalCents: 199_420,
      }),
    );
    // 1250.00 + 540.00 = 1790.00, less 100.00 = 1690.00, plus 18% VAT = 304.20.
    expect(sale.netCents).toBe(169_000);
    expect(sale.vatCents).toBe(30_420);
    expect(sale.totalCents).toBe(199_420);
    expect(sale.lines.reduce((sum, line) => sum + line.billDiscountCents, 0)).toBe(10_000);
    expect(sale.lines.reduce((sum, line) => sum + line.vatCents, 0)).toBe(30_420);
    expect(sale.lines.reduce((sum, line) => sum + line.totalCents, 0)).toBe(199_420);
  });
});

describe('payments and change', () => {
  it('accepts split cash and card payments and records change', async () => {
    const { billing, db } = createWorld();
    const sale = await billing.createSale(
      OWNER,
      workedSale({
        clientRequestId: 'req-split',
        payments: [
          { method: 'card', amountCents: 300_000 },
          { method: 'cash', amountCents: 150_000, tenderedCents: 200_000 },
        ],
      }),
    );
    expect(sale.totalCents).toBe(450_000);
    expect(sale.payments).toEqual([
      { method: 'card', amountCents: 300_000, tenderedCents: null, changeCents: 0 },
      { method: 'cash', amountCents: 150_000, tenderedCents: 200_000, changeCents: 50_000 },
    ]);
    expect(sale.changeCents).toBe(50_000);
    const rows = db
      .prepare('SELECT method, amount_cents, tendered_cents, change_cents FROM payments WHERE sale_id = ? ORDER BY id')
      .all(sale.saleId);
    expect(rows).toEqual([
      { method: 'card', amount_cents: 300_000, tendered_cents: null, change_cents: 0 },
      { method: 'cash', amount_cents: 150_000, tendered_cents: 200_000, change_cents: 50_000 },
    ]);
  });

  it('rejects short, over and under-tendered cash payments without writing a sale', async () => {
    const { billing, db } = createWorld();
    await expectAppError(
      billing.createSale(
        OWNER,
        workedSale({
          clientRequestId: 'req-short',
          payments: [{ method: 'card', amountCents: 400_000 }],
        }),
      ),
      'INVALID_INPUT',
    );
    await expectAppError(
      billing.createSale(
        OWNER,
        workedSale({
          clientRequestId: 'req-over',
          payments: [{ method: 'cash', amountCents: 460_000, tenderedCents: 460_000 }],
        }),
      ),
      'INVALID_INPUT',
    );
    const underTendered = await expectAppError(
      billing.createSale(
        OWNER,
        workedSale({
          clientRequestId: 'req-under-tendered',
          payments: [{ method: 'cash', amountCents: 450_000, tenderedCents: 400_000 }],
        }),
      ),
      'INVALID_INPUT',
    );
    expect(underTendered.message).toMatch(/Cash received must cover/);

    // Payment schema refuses duplicate methods before they reach the service.
    expect(
      createSaleSchema.safeParse({
        clientRequestId: 'req-duplicate-method',
        items: WORKED_ITEMS,
        billDiscountCents: 0,
        payments: [
          { method: 'cash', amountCents: 200_000, tenderedCents: 200_000 },
          { method: 'cash', amountCents: 250_000, tenderedCents: 250_000 },
        ],
      }).success,
    ).toBe(false);

    expect(countRows(db, 'sales')).toBe(0);
    expect(countRows(db, 'sale_lines')).toBe(0);
    expect(countRows(db, 'payments')).toBe(0);
    expect(db.prepare("SELECT value FROM counters WHERE name = 'bill'").get()).toEqual({
      value: 0,
    });
    expect(stockOf(db, 1)).toBe(10_000);
    expect(auditActions(db)).not.toContain('sale.completed');
  });
});

describe('sale preconditions and atomicity', () => {
  it('requires an open business day', async () => {
    const { billing, db } = createWorld({ openBusinessDay: false });
    expect(billing.getState().dayOpen).toBe(false);
    const error = await expectAppError(
      billing.createSale(OWNER, singleSale({})),
      'DAY_NOT_OPEN',
    );
    expect(error.message).toMatch(/Open the business day/);
    expect(countRows(db, 'sales')).toBe(0);
  });

  it('blocks selling more than the stock on hand', async () => {
    const { billing, db } = createWorld();
    const error = await expectAppError(
      billing.createSale(
        OWNER,
        singleSale({
          clientRequestId: 'req-too-many',
          item: { productId: 1, quantityThousandths: 11_000, itemDiscountCents: 0 },
          totalCents: 1_375_000,
          payments: [{ method: 'cash', amountCents: 1_375_000, tenderedCents: 1_375_000 }],
        }),
      ),
      'INSUFFICIENT_STOCK',
    );
    expect(error.message).toContain('Samba Rice 5kg');
    expect(error.message).toContain('On hand: 10');

    await expectAppError(
      billing.createSale(OWNER, singleSale({ clientRequestId: 'req-empty', item: { productId: 8, quantityThousandths: 1000, itemDiscountCents: 0 }, totalCents: 5_000, payments: [{ method: 'cash', amountCents: 5_000, tenderedCents: 5_000 }] })),
      'INSUFFICIENT_STOCK',
    );

    const sugar = await billing.createSale(
      OWNER,
      singleSale({
        clientRequestId: 'req-weighed',
        item: { productId: 7, quantityThousandths: 1_500, itemDiscountCents: 0 },
        totalCents: 37_500,
        payments: [{ method: 'cash', amountCents: 37_500, tenderedCents: 37_500 }],
      }),
    );
    expect(sugar.lines[0]?.quantityThousandths).toBe(1500);
    expect(stockOf(db, 7)).toBe(3_500);
    await expectAppError(
      billing.createSale(
        OWNER,
        singleSale({
          clientRequestId: 'req-weighed-too-much',
          item: { productId: 7, quantityThousandths: 3_501, itemDiscountCents: 0 },
          totalCents: 87_525,
          payments: [{ method: 'cash', amountCents: 87_525, tenderedCents: 87_525 }],
        }),
      ),
      'INSUFFICIENT_STOCK',
    );
    expect(countRows(db, 'sales')).toBe(1);
    expect(db.prepare("SELECT value FROM counters WHERE name = 'bill'").get()).toEqual({
      value: 1,
    });
  });

  it('blocks inactive products, unknown products and fractional unit quantities', async () => {
    const { billing } = createWorld();
    await expectAppError(
      billing.createSale(
        OWNER,
        singleSale({
          clientRequestId: 'req-inactive',
          item: { productId: 6, quantityThousandths: 1000, itemDiscountCents: 0 },
          totalCents: 10_000,
          payments: [{ method: 'cash', amountCents: 10_000, tenderedCents: 10_000 }],
        }),
      ),
      'NOT_ALLOWED',
    );
    await expectAppError(
      billing.createSale(
        OWNER,
        singleSale({
          clientRequestId: 'req-missing-product',
          item: { productId: 9999, quantityThousandths: 1000, itemDiscountCents: 0 },
          totalCents: 10_000,
          payments: [{ method: 'cash', amountCents: 10_000, tenderedCents: 10_000 }],
        }),
      ),
      'NOT_FOUND',
    );
    await expectAppError(
      billing.createSale(
        OWNER,
        singleSale({
          clientRequestId: 'req-fraction',
          item: { productId: 1, quantityThousandths: 1500, itemDiscountCents: 0 },
          totalCents: 187_500,
          payments: [{ method: 'cash', amountCents: 187_500, tenderedCents: 187_500 }],
        }),
      ),
      'INVALID_INPUT',
    );
  });

  it('returns the existing sale for a repeated clientRequestId without charging twice', async () => {
    const { billing, db } = createWorld();
    const first = await billing.createSale(OWNER, workedSale({ clientRequestId: 'req-twice' }));
    const second = await billing.createSale(OWNER, workedSale({ clientRequestId: 'req-twice' }));
    expect(second).toEqual(first);
    expect(countRows(db, 'sales')).toBe(1);
    expect(countRows(db, 'sale_lines')).toBe(4);
    expect(countRows(db, 'payments')).toBe(1);
    expect(db.prepare("SELECT value FROM counters WHERE name = 'bill'").get()).toEqual({
      value: 1,
    });
    expect(stockOf(db, 1)).toBe(9_000);
    expect(auditActions(db).filter((action) => action === 'sale.completed')).toHaveLength(1);

    // Concurrent double-submit of the same request also creates one sale.
    const [left, right] = await Promise.all([
      billing.createSale(
        OWNER,
        singleSale({ clientRequestId: 'req-concurrent' }),
      ),
      billing.createSale(
        OWNER,
        singleSale({ clientRequestId: 'req-concurrent' }),
      ),
    ]);
    expect(left.saleId).toBe(right.saleId);
    expect(left.billNumber).toBe('B-000002');
    expect(countRows(db, 'sales')).toBe(2);
    expect(stockOf(db, 1)).toBe(8_000);
  });

  it('rolls back the whole sale when a write fails mid-transaction', async () => {
    const { billing, db } = createWorld({ vatEnabled: true, vatPriceMode: 'inclusive' });
    billing.saveOpenBill(
      OWNER,
      saveOpenBillSchema.parse({ items: WORKED_ITEMS, billDiscountCents: 0 }),
    );
    db.exec(`
      CREATE TRIGGER simulate_sale_failure
      BEFORE INSERT ON payments
      BEGIN
        SELECT RAISE(ABORT, 'simulated crash mid-sale');
      END;
    `);
    await expect(
      billing.createSale(OWNER, workedSale({ clientRequestId: 'req-rollback' })),
    ).rejects.toThrow(/simulated crash mid-sale/);

    expect(countRows(db, 'sales')).toBe(0);
    expect(countRows(db, 'sale_lines')).toBe(0);
    expect(countRows(db, 'payments')).toBe(0);
    expect(db.prepare("SELECT value FROM counters WHERE name = 'bill'").get()).toEqual({
      value: 0,
    });
    expect(stockOf(db, 1)).toBe(10_000);
    expect(stockOf(db, 2)).toBe(10_000);
    expect(stockOf(db, 3)).toBe(10_000);
    expect(stockOf(db, 4)).toBe(20_000);
    expect(auditActions(db)).not.toContain('sale.completed');
    // The open draft is left untouched after the failed attempt.
    expect(billing.getState().bill?.totalCents).toBe(450_000);

    db.exec('DROP TRIGGER simulate_sale_failure');
    const retried = await billing.createSale(
      OWNER,
      workedSale({ clientRequestId: 'req-rollback' }),
    );
    expect(retried.billNumber).toBe('B-000001');
    expect(stockOf(db, 1)).toBe(9_000);
  });

  it('leaves no partial sale data when the app process is killed mid-sale', async () => {
    const tempDir = makeTempDir();
    const dbPath = path.join(tempDir, 'shop.db');
    const markerPath = path.join(tempDir, 'transaction-ready');
    const scriptPath = path.join(tempDir, 'mid-sale-child.cjs');

    let db = openDatabase(dbPath);
    applyMigrations(db, {
      migrationsDir: realMigrationsDir,
      backupDir: path.join(tempDir, 'backups'),
    });
    seedWorld(db, { vatEnabled: true, vatPriceMode: 'inclusive' });
    closeDatabase(db);

    // Mirrors the BillingService sale transaction: sale, line, payment, stock
    // movement and bill counter, then a forced kill before COMMIT.
    fs.writeFileSync(
      scriptPath,
      `
const fs = require('node:fs');
const Database = require(process.env.BSQLITE_PATH);
const db = new Database(process.env.DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = FULL');
db.pragma('foreign_keys = ON');
const now = process.env.NOW;
db.exec('BEGIN IMMEDIATE');
db.prepare("UPDATE counters SET value = value + 1 WHERE name = 'bill'").run();
db.prepare("INSERT INTO sales (bill_number, check_code, client_request_id, business_day_id, cashier_id, cashier_name, sold_at, shop_snapshot, vat_enabled, vat_rate_bps, vat_price_mode, gross_cents, item_discount_cents, bill_discount_cents, discount_total_cents, net_cents, taxable_net_cents, vat_cents, total_cents, value_excluding_vat_cents) VALUES ('B-000001','7Q4K','crash-mid-sale',1,1,'Nimal Perera',?,'{}',1,1800,'inclusive',125000,0,0,0,125000,125000,0,125000,125000)").run(now);
db.prepare("INSERT INTO sale_lines (sale_id, line_number, product_id, product_name, receipt_name, unit, weighed, quantity_thousandths, list_price_cents, paid_unit_price_cents, cost_cents, gross_cents, item_discount_cents, bill_discount_cents, net_cents, vat_exempt, vat_cents, total_cents, value_excluding_vat_cents) VALUES (1,1,1,'Samba Rice 5kg','Samba Rice 5kg','pcs',0,1000,125000,125000,100000,125000,0,0,125000,0,0,125000,125000)").run();
db.prepare("INSERT INTO payments (sale_id, method, amount_cents, tendered_cents, change_cents, created_at) VALUES (1,'cash',125000,125000,0,?)").run(now);
db.prepare("INSERT INTO stock_movements (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents, goods_receipt_line_id, reason, user_id) VALUES (1,?,'sale',-1000,NULL,NULL,'',1)").run(now);
fs.writeFileSync(process.env.MARKER_PATH, 'ready');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
`,
      'utf8',
    );

    const child = spawn(process.execPath, [scriptPath], {
      env: {
        ...process.env,
        BSQLITE_PATH: path.resolve(process.cwd(), 'node_modules', 'better-sqlite3'),
        DB_PATH: dbPath,
        MARKER_PATH: markerPath,
        NOW,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr += String(chunk);
    });

    try {
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(markerPath)) {
        if (child.exitCode !== null) {
          throw new Error(`Child exited before the marker (${child.exitCode}): ${stderr}`);
        }
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for the child transaction: ${stderr}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const exited = new Promise<number | null>((resolve) => {
        child.once('exit', (code) => resolve(code));
      });
      child.kill('SIGKILL');
      await exited;

      db = openDatabase(dbPath);
      openDbs.push(db);
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
      expect(countRows(db, 'sales')).toBe(0);
      expect(countRows(db, 'sale_lines')).toBe(0);
      expect(countRows(db, 'payments')).toBe(0);
      expect(db.prepare("SELECT value FROM counters WHERE name = 'bill'").get()).toEqual({
        value: 0,
      });
      expect(stockOf(db, 1)).toBe(10_000);
      expect(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get()).toEqual({
        count: PRODUCTS.filter((product) => product.stockThousandths > 0).length,
      });
      expect(countRows(db, 'audit_log')).toBe(0);
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    }
  });
});

describe('discount approval', () => {
  it('requires an eligible approver PIN above the cashier limit and audits approval', async () => {
    const { billing, db, advanceMs } = createWorld();
    const discounted = (clientRequestId: string, pin?: string): CreateSaleData =>
      createSaleSchema.parse({
        clientRequestId,
        items: [
          { productId: 1, quantityThousandths: 2000, itemDiscountCents: 0 },
          { productId: 3, quantityThousandths: 2000, itemDiscountCents: 0 },
        ],
        // 2500 + 1080 = 3580 gross; 10% = 358 discount (above the 5% cashier limit).
        billDiscountCents: 35_800,
        payments: [{ method: 'card', amountCents: 322_200 }],
        ...(pin !== undefined ? { discountApprovalPin: pin } : {}),
      });

    await expectAppError(billing.createSale(CASHIER, discounted('req-no-pin')), 'DISCOUNT_APPROVAL_REQUIRED');
    expect(countRows(db, 'sales')).toBe(0);

    // Missing sales.discount approval is required; wrong PIN fails.
    const wrong = await expectAppError(
      billing.createSale(CASHIER, discounted('req-wrong-pin', '000000')),
      'INVALID_CREDENTIALS',
    );
    expect(wrong.message).toMatch(/approval PIN is not valid/);
    expect(countRows(db, 'sales')).toBe(0);
    const failedAudit = listAuditLog(db, 5)[0];
    expect(failedAudit?.action).toBe('discount.approval_failed');
    expect(failedAudit?.userId).toBe(CASHIER.id);

    // A cashier whose limit is too low for the discount cannot approve it.
    await expectAppError(
      billing.createSale(CASHIER, discounted('req-ineligible', CASHIER_PIN)),
      'INVALID_CREDENTIALS',
    );
    // A disabled admin, or an admin without the discount permission, cannot approve.
    await expectAppError(
      billing.createSale(CASHIER, discounted('req-inactive-approver', '998877')),
      'INVALID_CREDENTIALS',
    );
    await expectAppError(
      billing.createSale(CASHIER, discounted('req-no-permission-approver', '556677')),
      'INVALID_CREDENTIALS',
    );

    // The Admin's 20% limit covers the 10% discount.
    advanceMs(1000);
    const approved = await billing.createSale(
      CASHIER,
      discounted('req-approved', ADMIN_PIN),
    );
    expect(approved.totalCents).toBe(322_200);
    expect(approved.discountTotalCents).toBe(35_800);
    expect(approved.cashierName).toBe('Kamala Silva');
    expect(countRows(db, 'sales')).toBe(1);

    const approvedAudit = listAuditLog(db, 10).find((entry) => entry.action === 'discount.approved');
    expect(approvedAudit).toBeDefined();
    expect(approvedAudit?.userId).toBe(ADMIN.id);
    expect(approvedAudit?.userName).toBe('Sunil Silva');
    expect(approvedAudit?.details).toMatchObject({
      saleId: approved.saleId,
      billNumber: 'B-000001',
      cashierId: CASHIER.id,
      cashierName: 'Kamala Silva',
      approverId: ADMIN.id,
      approverName: 'Sunil Silva',
      grossCents: 358_000,
      discountTotalCents: 35_800,
    });
  });

  it('allows the Owner to approve a discount above the Admin limit', async () => {
    const { billing, db } = createWorld();
    const sale = await billing.createSale(
      CASHIER,
      createSaleSchema.parse({
        clientRequestId: 'req-owner-approval',
        items: [{ productId: 1, quantityThousandths: 4000, itemDiscountCents: 0 }],
        billDiscountCents: 150_000,
        payments: [{ method: 'cash', amountCents: 350_000, tenderedCents: 400_000 }],
        discountApprovalPin: OWNER_PIN,
      }),
    );
    expect(sale.grossCents).toBe(500_000);
    expect(sale.discountTotalCents).toBe(150_000);
    expect(sale.totalCents).toBe(350_000);
    expect(sale.changeCents).toBe(50_000);
    const audit = listAuditLog(db, 5).find((entry) => entry.action === 'discount.approved');
    expect(audit?.userId).toBe(OWNER.id);
    expect(audit?.details).toMatchObject({ approverId: OWNER.id, approverName: 'Nimal Perera' });
  });

  it('throttles repeated wrong approval PINs and recovers after the delay', async () => {
    const { billing, db, advanceMs } = createWorld();
    const input = createSaleSchema.parse({
      clientRequestId: 'req-throttle',
      items: [{ productId: 1, quantityThousandths: 2000, itemDiscountCents: 0 }],
      billDiscountCents: 50_000,
      payments: [{ method: 'card', amountCents: 200_000 }],
      discountApprovalPin: '000000',
    });

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await expectAppError(billing.createSale(CASHIER, input), 'INVALID_CREDENTIALS');
    }
    const fifth = await expectAppError(billing.createSale(CASHIER, input), 'RATE_LIMITED');
    expect(fifth.message).toMatch(/Try again in 30 seconds/);

    // Even the correct PIN is refused while the throttle is active.
    await expectAppError(
      billing.createSale(
        CASHIER,
        createSaleSchema.parse({
          clientRequestId: 'req-throttle-correct',
          items: [{ productId: 1, quantityThousandths: 2000, itemDiscountCents: 0 }],
          billDiscountCents: 50_000,
          payments: [{ method: 'card', amountCents: 200_000 }],
          discountApprovalPin: OWNER_PIN,
        }),
      ),
      'RATE_LIMITED',
    );
    expect(countRows(db, 'sales')).toBe(0);

    advanceMs(30_000);
    const succeeded = await billing.createSale(
      CASHIER,
      createSaleSchema.parse({
        clientRequestId: 'req-throttle-recovered',
        items: [{ productId: 1, quantityThousandths: 2000, itemDiscountCents: 0 }],
        billDiscountCents: 50_000,
        payments: [{ method: 'card', amountCents: 200_000 }],
        discountApprovalPin: OWNER_PIN,
      }),
    );
    expect(succeeded.billNumber).toBe('B-000001');
    expect(
      listAuditLog(db, 50).filter((entry) => entry.action === 'discount.approval_failed'),
    ).toHaveLength(5);
  });

  it('does not require approval at or below the cashier limit', async () => {
    const { billing, db } = createWorld();
    // Exactly 5% of 100,000 is allowed for the cashier.
    const sale = await billing.createSale(
      CASHIER,
      createSaleSchema.parse({
        clientRequestId: 'req-within-limit',
        items: [{ productId: 1, quantityThousandths: 8000, itemDiscountCents: 0 }],
        billDiscountCents: 50_000,
        payments: [{ method: 'card', amountCents: 950_000 }],
      }),
    );
    expect(sale.totalCents).toBe(950_000);
    expect(
      listAuditLog(db, 20).filter((entry) => entry.action === 'discount.approved'),
    ).toHaveLength(0);
  });
});

describe('held bills', () => {
  it('holds, lists, resumes with a swap, and discards bills with audit entries', () => {
    const { billing, db } = createWorld({ vatEnabled: true, vatPriceMode: 'inclusive' });
    expect(() => billing.holdBill(OWNER, holdBillSchema.parse({ label: 'Empty' }))).toThrow(
      /no open bill to hold/i,
    );
    expect(billing.discardOpenBill(OWNER)).toEqual({ discarded: false });

    billing.saveOpenBill(
      OWNER,
      saveOpenBillSchema.parse({ items: WORKED_ITEMS, billDiscountCents: 0 }),
    );
    const heldState: BillingState = billing.holdBill(
      OWNER,
      holdBillSchema.parse({ label: 'Table 4' }),
    );
    expect(heldState.bill).toBeNull();
    expect(heldState.heldBillsCount).toBe(1);
    expect(auditActions(db)).toContain('bill.held');

    const held = billing.listHeldBills();
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({
      label: 'Table 4',
      itemCount: 4,
      totalCents: 450_000,
      cashierName: 'Nimal Perera',
    });

    // Starting a new bill and resuming swaps the new bill into the held list.
    billing.saveOpenBill(
      OWNER,
      saveOpenBillSchema.parse({
        items: [{ productId: 1, quantityThousandths: 1000 }],
        billDiscountCents: 0,
      }),
    );
    const resumed = billing.resumeHeldBill(
      OWNER,
      heldBillIdSchema.parse({ heldBillId: held[0]?.id }),
    );
    expect(resumed.bill?.lines).toHaveLength(4);
    expect(resumed.bill?.totalCents).toBe(450_000);
    expect(resumed.heldBillsCount).toBe(1);
    const swappedList = billing.listHeldBills();
    expect(swappedList).toHaveLength(1);
    expect(swappedList[0]).toMatchObject({ label: '', itemCount: 1, totalCents: 125_000 });
    const resumedAudit = listAuditLog(db, 20).find((entry) => entry.action === 'bill.resumed');
    expect(resumedAudit?.details).toMatchObject({ swapped: true, label: 'Table 4' });

    expect(() =>
      billing.resumeHeldBill(OWNER, heldBillIdSchema.parse({ heldBillId: 9999 })),
    ).toThrow(/Held bill not found/);
    expect(() =>
      billing.discardHeldBill(OWNER, heldBillIdSchema.parse({ heldBillId: 9999 })),
    ).toThrow(/Held bill not found/);

    const discardedHeld = billing.discardHeldBill(
      OWNER,
      heldBillIdSchema.parse({ heldBillId: swappedList[0]?.id }),
    );
    expect(discardedHeld).toEqual({ discarded: true });
    expect(billing.listHeldBills()).toHaveLength(0);
    const discardAudits = listAuditLog(db, 20).filter((entry) => entry.action === 'bill.discarded');
    expect(discardAudits[0]?.details).toMatchObject({
      source: 'held',
      label: '',
      itemCount: 1,
    });

    expect(billing.discardOpenBill(OWNER)).toEqual({ discarded: true });
    expect(billing.getState().bill).toBeNull();
    const openDiscard = listAuditLog(db, 5)[0];
    expect(openDiscard?.action).toBe('bill.discarded');
    expect(openDiscard?.details).toMatchObject({ source: 'open', itemCount: 4 });
    expect(billing.getState().heldBillsCount).toBe(0);
  });

  it('keeps a readable draft when a product price drops below the stored discount', () => {
    const { billing, db } = createWorld();
    billing.saveOpenBill(
      OWNER,
      saveOpenBillSchema.parse({
        items: [{ productId: 1, quantityThousandths: 1000, itemDiscountCents: 50_000 }],
        billDiscountCents: 0,
      }),
    );
    // Lower the product price in the database; the stored draft still opens,
    // with the item discount clamped rather than breaking the billing screen.
    db.prepare('UPDATE products SET price_cents = 40000 WHERE id = 1').run();
    const state = billing.getState();
    expect(state.bill?.lines[0]).toMatchObject({
      productId: 1,
      listPriceCents: 40_000,
      itemDiscountCents: 40_000,
      netCents: 0,
      totalCents: 0,
    });
    expect(state.bill?.totalCents).toBe(0);

    // Holding the stale draft stores the clamped discount, not the old value.
    const heldState = billing.holdBill(OWNER, holdBillSchema.parse({ label: 'Stale draft' }));
    expect(heldState.bill).toBeNull();
    expect(heldState.heldBillsCount).toBe(1);
    const stored = db
      .prepare("SELECT items_json FROM held_bills WHERE label = 'Stale draft'")
      .get() as { items_json: string };
    expect(JSON.parse(stored.items_json)).toEqual([
      { productId: 1, quantityThousandths: 1000, itemDiscountCents: 40_000 },
    ]);
  });
});

describe('receipt history', () => {
  it('records when the bill was started, lists the newest sales first and shows one bill', async () => {
    const world = createWorld();
    world.billing.saveOpenBill(
      CASHIER,
      saveOpenBillSchema.parse({
        items: [{ productId: 1, quantityThousandths: 1000, itemDiscountCents: 0 }],
      }),
    );
    world.advanceMs(120_000);
    const first = await world.billing.createSale(
      CASHIER,
      singleSale({ clientRequestId: 'req-history-1' }),
    );
    world.advanceMs(60_000);
    const second = await world.billing.createSale(
      CASHIER,
      singleSale({ clientRequestId: 'req-history-2' }),
    );

    const list = world.billing.listRecentSales();
    expect(list.map((sale) => sale.billNumber)).toEqual([second.billNumber, first.billNumber]);
    expect(list[1]).toMatchObject({
      saleId: first.saleId,
      soldAt: first.soldAt,
      cashierName: 'Kamala Silva',
      totalCents: first.totalCents,
    });

    const detail = world.billing.getSaleHistory(first.saleId);
    expect(detail).not.toBeNull();
    expect(detail?.startedAt).toBe(NOW);
    expect(detail?.endedAt).toBe(first.soldAt);
    expect(detail?.sale.lines).toHaveLength(1);
    expect(detail?.sale.payments[0]?.method).toBe('cash');
  });

  it('shows no start time for a bill that had no open bill saved first', async () => {
    const world = createWorld();
    const sale = await world.billing.createSale(CASHIER, singleSale({ clientRequestId: 'req-history-3' }));
    expect(world.billing.getSaleHistory(sale.saleId)?.startedAt).toBeNull();
  });

  it('returns nothing for a bill that does not exist', () => {
    const world = createWorld();
    expect(world.billing.getSaleHistory(9999)).toBeNull();
  });
});
describe('price changes on a bill', () => {
  const PRICE_UP = 150_000;
  const PRICE_DOWN = 100_000;

  function priceSale(clientRequestId: string, unitPriceCents: number): CreateSaleData {
    return createSaleSchema.parse({
      clientRequestId,
      items: [{ productId: 1, quantityThousandths: 1000, itemDiscountCents: 0, unitPriceCents }],
      billDiscountCents: 0,
      payments: [{ method: 'cash', amountCents: unitPriceCents, tenderedCents: unitPriceCents }],
    });
  }

  it('an owner raises a price: the bill charges and shows the new price, with no discount', async () => {
    const world = createWorld();
    const sale = await world.billing.createSale(OWNER, priceSale('req-price-up', PRICE_UP));
    expect(sale.totalCents).toBe(PRICE_UP);
    expect(sale.discountTotalCents).toBe(0);
    expect(sale.lines[0]).toMatchObject({ listPriceCents: PRICE_UP, itemDiscountCents: 0 });
    expect(auditActions(world.db)).toContain('price.changed');
  });

  it('an owner lowers a price, and the lower price is not counted as a discount', async () => {
    const world = createWorld();
    const sale = await world.billing.createSale(OWNER, priceSale('req-price-down', PRICE_DOWN));
    expect(sale.totalCents).toBe(PRICE_DOWN);
    expect(sale.discountTotalCents).toBe(0);
    expect(sale.lines[0]).toMatchObject({ listPriceCents: PRICE_DOWN, itemDiscountCents: 0 });
  });

  it('an admin can change a price', async () => {
    const world = createWorld();
    const sale = await world.billing.createSale(ADMIN, priceSale('req-price-admin', PRICE_UP));
    expect(sale.totalCents).toBe(PRICE_UP);
  });

  it('a cashier cannot change a price, on a sale or on a saved bill', async () => {
    const world = createWorld();
    await expectAppError(
      () => world.billing.createSale(CASHIER, priceSale('req-price-cashier', PRICE_UP)),
      'FORBIDDEN',
    );
    await expectAppError(
      () =>
        world.billing.saveOpenBill(
          CASHIER,
          saveOpenBillSchema.parse({
            items: [{ productId: 1, quantityThousandths: 1000, unitPriceCents: PRICE_UP }],
          }),
        ),
      'FORBIDDEN',
    );
  });
});

describe('receipt search and cancellations', () => {
  it('finds bills by part of the bill number, by date and by time window, across all bills', async () => {
    const world = createWorld();
    const first = await world.billing.createSale(CASHIER, singleSale({ clientRequestId: 'req-s1' }));
    world.advanceMs(3 * 60 * 60 * 1000);
    const second = await world.billing.createSale(CASHIER, singleSale({ clientRequestId: 'req-s2' }));
    world.advanceMs(24 * 60 * 60 * 1000);
    const third = await world.billing.createSale(CASHIER, singleSale({ clientRequestId: 'req-s3' }));

    const numbers = (search: object): string[] =>
      world.billing
        .listRecentSales(receiptSearchSchema.parse(search))
        .map((sale) => sale.billNumber);

    expect(world.billing.listRecentSales().map((sale) => sale.billNumber)).toEqual([
      third.billNumber,
      second.billNumber,
      first.billNumber,
    ]);
    expect(numbers({ billNumber: second.billNumber.toLowerCase().slice(-4) })).toEqual([
      second.billNumber,
    ]);
    expect(numbers({ date: '2026-12-16' })).toEqual([second.billNumber, first.billNumber]);
    expect(numbers({ fromTime: '18:00', toTime: '19:00' })).toEqual([
      third.billNumber,
      second.billNumber,
    ]);
    expect(numbers({ date: '2026-12-17', fromTime: '18:00' })).toEqual([third.billNumber]);
  });

  it('refuses a time window that ends before it starts', () => {
    expect(() => receiptSearchSchema.parse({ fromTime: '19:00', toTime: '18:00' })).toThrow();
  });

  it('gives the reason a bill was cancelled by a return, and nothing for other bills', async () => {
    const world = createWorld();
    const cancelled = await world.billing.createSale(CASHIER, singleSale({ clientRequestId: 'req-c1' }));
    const kept = await world.billing.createSale(CASHIER, singleSale({ clientRequestId: 'req-c2' }));
    const lineId = world.db
      .prepare('SELECT id FROM sale_lines WHERE sale_id = ?')
      .pluck()
      .get(cancelled.saleId) as number;
    const returns = new ReturnService(world.db, { now: () => new Date(NOW) });
    returns.createReturn(
      OWNER,
      createReturnSchema.parse({
        saleId: cancelled.saleId,
        clientRequestId: 'ret-cancel-1',
        reason: 'Customer changed mind',
        lines: [{ saleLineId: lineId, quantityThousandths: 1000, restock: true }],
      }),
    );

    const list = world.billing.listRecentSales();
    expect(list.find((sale) => sale.saleId === cancelled.saleId)?.cancelReason).toBe(
      'Customer changed mind',
    );
    expect(list.find((sale) => sale.saleId === kept.saleId)?.cancelReason).toBeNull();
    expect(world.billing.getSaleHistory(cancelled.saleId)?.cancelReason).toBe('Customer changed mind');
  });
});