import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { listAuditLog } from '../../src/main/services/audit';
import { BillingService } from '../../src/main/services/billingService';
import { DayService } from '../../src/main/services/dayService';
import { ReturnService } from '../../src/main/services/returnService';
import type { Principal } from '../../src/shared/auth';
import { createSaleSchema, type CreateSaleData } from '../../src/shared/billing';
import { closeDaySchema, cashMovementSchema } from '../../src/shared/day';
import { PERMISSION_KEYS, type Permission } from '../../src/shared/permissions';
import { createReturnSchema, cumulativeRefund, type CreateReturnData } from '../../src/shared/returns';
import { createTestDatabase, createTestHasher, expectAppError } from './testSupport';

type TestDb = ReturnType<typeof createTestDatabase>;
const openDbs: TestDb[] = [];
afterEach(() => {
  for (const db of openDbs.splice(0)) {
    if (db.open) {
      db.close();
    }
  }
});

const NOW = '2026-12-16T10:00:00.000Z';
const ALL = new Set<Permission>(PERMISSION_KEYS);

const OWNER: Principal = { id: 1, name: 'Nimal Perera', username: 'nimal', role: 'owner', permissions: ALL, discountLimitPercent: 100 };
const ADMIN: Principal = {
  id: 2,
  name: 'Sunil Silva',
  username: 'sunil',
  role: 'admin',
  permissions: new Set<Permission>(['returns.accept', 'sales.create', 'sales.cancel', 'day.manage', 'sales.discount']),
  discountLimitPercent: 20,
};
const CASHIER: Principal = {
  id: 3,
  name: 'Kamala Silva',
  username: 'kamala',
  role: 'user',
  permissions: new Set<Permission>(['sales.create', 'day.manage', 'sales.discount']),
  discountLimitPercent: 5,
};
const CLERK: Principal = {
  id: 4,
  name: 'Dilani Perera',
  username: 'dilani',
  role: 'user',
  permissions: new Set<Permission>(['returns.accept', 'sales.create', 'day.manage']),
  discountLimitPercent: 5,
};

function pinHash(pin: string): string {
  return `testhash:${crypto.createHash('sha256').update(pin).digest('hex')}`;
}

function seedWorld(db: Database.Database): void {
  const insertUser = db.prepare(
    `INSERT INTO users (id, name, username, role, password_hash, pin_hash, recovery_code_hash, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'hash', ?, ?, 1, ?, ?)`,
  );
  insertUser.run(1, 'Nimal Perera', 'nimal', 'owner', pinHash('246810'), 'recovery-hash', NOW, NOW);
  insertUser.run(2, 'Sunil Silva', 'sunil', 'admin', pinHash('112233'), null, NOW, NOW);
  insertUser.run(3, 'Kamala Silva', 'kamala', 'user', pinHash('135790'), null, NOW, NOW);
  insertUser.run(4, 'Dilani Perera', 'dilani', 'user', pinHash('777777'), null, NOW, NOW);
  const perm = db.prepare('INSERT INTO user_permissions (user_id, permission_key, discount_limit_percent) VALUES (?, ?, ?)');
  for (const key of ['returns.accept', 'sales.create', 'sales.cancel', 'day.manage', 'sales.discount']) {
    perm.run(2, key, key === 'sales.discount' ? 20 : null);
  }
  for (const key of ['sales.create', 'day.manage', 'sales.discount']) {
    perm.run(3, key, key === 'sales.discount' ? 5 : null);
  }
  for (const key of ['returns.accept', 'sales.create', 'day.manage']) {
    perm.run(4, key, null);
  }

  db.prepare(
    `INSERT INTO shop_settings (id, shop_name, address_line_1, telephone_1, email_1, receipt_footer,
       vat_enabled, vat_rate_bps, vat_price_mode, vat_tin, vat_branch_code, updated_at)
     VALUES (1, 'Perera Stores', '12 Temple Street', '081 222 3344', 'shop@example.com', 'Thank you',
       1, 1800, 'inclusive', '123456789', 'BR01', ?)`,
  ).run(NOW);
  db.prepare("INSERT INTO categories (id, name, created_at, updated_at) VALUES (1, 'Groceries', ?, ?)").run(NOW, NOW);
  const insertProduct = db.prepare(
    `INSERT INTO products (id, name, receipt_name, barcode, category_id, unit, weighed, cost_cents, price_cents,
       vat_exempt, low_stock_level_thousandths, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 'pcs', 0, ?, ?, 0, 0, 1, ?, ?)`,
  );
  insertProduct.run(1, 'Milk Powder 400g', 'Milk powder 400 g', '4791001234568', 90_000, 118_000, NOW, NOW);
  insertProduct.run(2, 'Samba Rice 5kg', 'Samba rice 5 kg', '4791001234567', 100_000, 125_000, NOW, NOW);
  const stock = db.prepare(
    `INSERT INTO stock_movements (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
       goods_receipt_line_id, reason, user_id) VALUES (?, ?, 'opening', 10000, NULL, NULL, 'Opening stock', 1)`,
  );
  stock.run(1, NOW);
  stock.run(2, NOW);
  db.prepare(
    `INSERT INTO business_days (id, business_date, opened_at, opened_by, opening_cash_cents, is_open)
     VALUES (1, '2026-12-16', ?, 1, 500000, 1)`,
  ).run(NOW);
}

interface World {
  readonly db: Database.Database;
  readonly billing: BillingService;
  readonly returns: ReturnService;
  readonly day: DayService;
  advanceMs(ms: number): void;
}

function createWorld(): World {
  const db = createTestDatabase();
  openDbs.push(db);
  seedWorld(db);
  let current = Date.parse(NOW);
  const now = (): Date => new Date(current);
  const billing = new BillingService(db, { now, hasher: createTestHasher(), generateCheckCode: () => '7Q4K' });
  const day = new DayService(db, { now });
  const returns = new ReturnService(db, { now });
  return {
    db,
    billing,
    returns,
    day,
    advanceMs(ms: number) {
      current += ms;
    },
  };
}

/** Two milk powders (one discounted by 100.00 in total) and one rice: total 3,510.00, paid cash. */
function workedSale(overrides: Partial<CreateSaleData> = {}): CreateSaleData {
  return createSaleSchema.parse({
    clientRequestId: 'req-sale-1',
    items: [
      { productId: 1, quantityThousandths: 2000, itemDiscountCents: 10_000 },
      { productId: 2, quantityThousandths: 1000, itemDiscountCents: 0 },
    ],
    billDiscountCents: 0,
    payments: [{ method: 'cash', amountCents: 351_000, tenderedCents: 400_000 }],
    ...overrides,
  });
}

async function sell(world: World, overrides: Partial<CreateSaleData> = {}): Promise<number> {
  const sale = await world.billing.createSale(CASHIER, workedSale(overrides));
  return sale.saleId;
}

function saleLines(db: Database.Database, saleId: number): { id: number; product_id: number; quantity_thousandths: number; total_cents: number; vat_cents: number }[] {
  return db
    .prepare(
      'SELECT id, product_id, quantity_thousandths, total_cents, vat_cents FROM sale_lines WHERE sale_id = ? ORDER BY line_number',
    )
    .all(saleId) as { id: number; product_id: number; quantity_thousandths: number; total_cents: number; vat_cents: number }[];
}

function stockOf(db: Database.Database, productId: number): number {
  return (
    db
      .prepare('SELECT COALESCE(SUM(quantity_change_thousandths), 0) AS stock FROM stock_movements WHERE product_id = ?')
      .get(productId) as { stock: number }
  ).stock;
}

function returnInput(saleId: number, lines: { saleLineId: number; quantityThousandths: number; restock: boolean }[], overrides: Partial<CreateReturnData> = {}): CreateReturnData {
  return createReturnSchema.parse({
    saleId,
    clientRequestId: `return-${crypto.randomUUID()}`,
    reason: 'Damaged packet',
    lines,
    ...overrides,
  });
}

describe('finding a sale for a return', () => {
  it('finds the sale from a scanned receipt barcode whose check code matches', async () => {
    const world = createWorld();
    await sell(world);
    const found = world.returns.findSale(CLERK, { query: '000001-7Q4K', manual: false });
    expect(found).toMatchObject({
      saleId: 1,
      billNumber: 'B-000001',
      checkCode: '7Q4K',
      codeChecked: true,
      fullyReturned: false,
      refundedCents: 0,
      totalCents: 351_000,
    });
    expect(found.lines).toHaveLength(2);
    expect(found.lines[0]).toMatchObject({
      productName: 'Milk Powder 400g',
      soldQuantityThousandths: 2000,
      remainingQuantityThousandths: 2000,
      returnedQuantityThousandths: 0,
    });
  });

  it('refuses a receipt barcode whose check code does not match the bill', async () => {
    const world = createWorld();
    await sell(world);
    expect(() => world.returns.findSale(CLERK, { query: '000001-ABCD', manual: false })).toThrow(
      /does not match/,
    );
    await expectAppError(() => world.returns.findSale(CLERK, { query: '000001-ABCD', manual: false }), 'NOT_FOUND');
    expect(listAuditLog(world.db, 5).map((entry) => entry.action)).not.toContain('sale.manual_lookup');
  });

  it('finds a sale by typed bill number as a logged manual search', async () => {
    const world = createWorld();
    await sell(world);
    const found = world.returns.findSale(CLERK, { query: 'B-000001', manual: true });
    expect(found.codeChecked).toBe(false);
    const audit = listAuditLog(world.db, 5)[0];
    expect(audit).toMatchObject({ action: 'sale.manual_lookup', userId: CLERK.id });
    expect(audit?.details).toMatchObject({ billNumber: 'B-000001', saleId: 1 });
  });

  it('reports an unknown bill number and an unreadable query', async () => {
    const world = createWorld();
    await sell(world);
    await expectAppError(() => world.returns.findSale(CLERK, { query: 'B-000099', manual: true }), 'NOT_FOUND');
    await expectAppError(() => world.returns.findSale(CLERK, { query: 'hello', manual: true }), 'INVALID_INPUT');
  });
});

describe('recording a return', () => {
  it('refunds in cash the amount paid for the returned item, restocks it and audits it', async () => {
    const world = createWorld();
    await sell(world);
    const milkLine = saleLines(world.db, 1)[0]!;
    expect(stockOf(world.db, 1)).toBe(8000);

    const result = world.returns.createReturn(
      CLERK,
      returnInput(1, [{ saleLineId: milkLine.id, quantityThousandths: 1000, restock: true }]),
    );

    // Two units paid 2,260.00 in total, so one unit refunds 1,130.00.
    expect(result).toMatchObject({
      returnNumber: 'R-000001',
      billNumber: 'B-000001',
      refundCents: 113_000,
      cancelsSale: false,
      reason: 'Damaged packet',
    });
    expect(result.lines).toEqual([
      { productName: 'Milk Powder 400g', quantityThousandths: 1000, refundCents: 113_000, restock: true },
    ]);
    expect(stockOf(world.db, 1)).toBe(9000);
    expect(world.db.prepare("SELECT value FROM counters WHERE name = 'return'").get()).toEqual({ value: 1 });
    expect(listAuditLog(world.db, 5)[0]).toMatchObject({
      action: 'return.created',
      userId: CLERK.id,
      details: expect.objectContaining({ returnNumber: 'R-000001', refundCents: 113_000 }),
    });
  });

  it('refunds the VAT inside the refund in proportion, using the sale VAT stored on the line', async () => {
    const world = createWorld();
    await sell(world);
    const milkLine = saleLines(world.db, 1)[0]!;
    const result = world.returns.createReturn(
      CLERK,
      returnInput(1, [{ saleLineId: milkLine.id, quantityThousandths: 1000, restock: false }]),
    );
    const expectedVat = cumulativeRefund({
      lineTotalCents: milkLine.vat_cents,
      soldQuantityThousandths: 2000,
      returnedAfterThousandths: 1000,
      refundedSoFarCents: 0,
    });
    expect(result.refundVatCents).toBe(expectedVat);
    expect(result.refundValueExcludingVatCents).toBe(result.refundCents - expectedVat);
  });

  it('does not restock a returned item when the clerk says it must not go back', async () => {
    const world = createWorld();
    await sell(world);
    const milkLine = saleLines(world.db, 1)[0]!;
    world.returns.createReturn(
      CLERK,
      returnInput(1, [{ saleLineId: milkLine.id, quantityThousandths: 1000, restock: false }]),
    );
    expect(stockOf(world.db, 1)).toBe(8000);
  });

  it('lets partial returns add up to exactly the amount paid, with no rounding drift', async () => {
    const world = createWorld();
    await sell(world, {
      items: [{ productId: 2, quantityThousandths: 3000, itemDiscountCents: 0 }],
      payments: [{ method: 'card', amountCents: 375_000 }],
      clientRequestId: 'req-three',
    });
    const line = saleLines(world.db, 1)[0]!;
    // The last return takes back every unit, which cancels the bill, so the Admin (with sales.cancel) records all three.
    const refunds = [1000, 1000, 1000].map((quantity) =>
      world.returns.createReturn(ADMIN, returnInput(1, [{ saleLineId: line.id, quantityThousandths: quantity, restock: true }])).refundCents,
    );
    expect(refunds.reduce((sum, value) => sum + value, 0)).toBe(375_000);
    expect(stockOf(world.db, 2)).toBe(10_000);
  });

  it('refuses to return more than was sold, counting earlier returns, in the service and in the database', async () => {
    const world = createWorld();
    await sell(world);
    const milkLine = saleLines(world.db, 1)[0]!;
    world.returns.createReturn(
      CLERK,
      returnInput(1, [{ saleLineId: milkLine.id, quantityThousandths: 1500, restock: true }]),
    );
    const error = await expectAppError(
      () =>
        world.returns.createReturn(
          CLERK,
          returnInput(1, [{ saleLineId: milkLine.id, quantityThousandths: 600, restock: true }]),
        ),
      'NOT_ALLOWED',
    );
    expect(error.message).toMatch(/Only 0.5 can be returned/);

    expect(() =>
      world.db
        .prepare(
          `INSERT INTO return_lines (return_id, sale_line_id, product_id, quantity_thousandths, refund_cents, refund_vat_cents, restock)
           VALUES (1, ?, 1, 600, 0, 0, 1)`,
        )
        .run(milkLine.id),
    ).toThrow(/Cannot return more than was sold/);
    expect(world.db.prepare('SELECT COUNT(*) AS count FROM returns').get()).toEqual({ count: 1 });
  });

  it('is idempotent for a repeated request and does not restock twice', async () => {
    const world = createWorld();
    await sell(world);
    const milkLine = saleLines(world.db, 1)[0]!;
    const input = returnInput(1, [{ saleLineId: milkLine.id, quantityThousandths: 1000, restock: true }], {
      clientRequestId: 'return-same',
    });
    const first = world.returns.createReturn(CLERK, input);
    const second = world.returns.createReturn(CLERK, input);
    expect(second).toEqual(first);
    expect(stockOf(world.db, 1)).toBe(9000);
    expect(world.db.prepare('SELECT COUNT(*) AS count FROM returns').get()).toEqual({ count: 1 });
  });

  it('needs an open business day, and refuses an unknown sale line', async () => {
    const world = createWorld();
    await sell(world);
    const milkLine = saleLines(world.db, 1)[0]!;
    await expectAppError(
      () =>
        world.returns.createReturn(
          CLERK,
          returnInput(1, [{ saleLineId: 9999, quantityThousandths: 1000, restock: true }]),
        ),
      'NOT_FOUND',
    );
    // Opening 5,000.00 plus the 3,510.00 cash sale is 8,510.00 in the drawer.
    world.day.closeDay(
      OWNER,
      closeDaySchema.parse({
        counts: [
          { denominationCents: 500_000, count: 1 },
          { denominationCents: 100_000, count: 3 },
          { denominationCents: 50_000, count: 1 },
          { denominationCents: 1_000, count: 1 },
        ],
        closeNote: '',
      }),
    );
    await expectAppError(
      () => world.returns.createReturn(CLERK, returnInput(1, [{ saleLineId: milkLine.id, quantityThousandths: 1000, restock: true }])),
      'DAY_NOT_OPEN',
    );
  });

  it('counts refunds against the cash expected in the drawer', async () => {
    const world = createWorld();
    await sell(world);
    world.day.addCashMovement(CASHIER, cashMovementSchema.parse({ direction: 'in', amountCents: 10_000, reason: 'Float' }));
    const milkLine = saleLines(world.db, 1)[0]!;
    world.returns.createReturn(CLERK, returnInput(1, [{ saleLineId: milkLine.id, quantityThousandths: 1000, restock: true }]));
    const state = world.day.getState().current;
    // Opening 5,000.00 + cash sale 3,510.00 + paid in 100.00 - cash refund 1,130.00.
    expect(state?.expectedCashCents).toBe(500_000 + 351_000 + 10_000 - 113_000);
  });
});

describe('cancelling a whole sale through a return', () => {
  it('requires sales.cancel when the return covers everything left on the sale', async () => {
    const world = createWorld();
    await sell(world);
    const lines = saleLines(world.db, 1);
    const everything = lines.map((line) => ({ saleLineId: line.id, quantityThousandths: line.quantity_thousandths, restock: true }));
    const clerkAttempt = await expectAppError(
      () => world.returns.createReturn(CLERK, returnInput(1, everything)),
      'FORBIDDEN',
    );
    expect(clerkAttempt.message).toMatch(/cancel/i);

    const cancelled = world.returns.createReturn(ADMIN, returnInput(1, everything));
    expect(cancelled.cancelsSale).toBe(true);
    expect(cancelled.refundCents).toBe(351_000);
    expect(listAuditLog(world.db, 5).map((entry) => entry.action)).toEqual(
      expect.arrayContaining(['return.created', 'sale.cancelled']),
    );
    expect(world.returns.findSale(ADMIN, { query: 'B-000001', manual: true })).toMatchObject({
      fullyReturned: true,
      refundedCents: 351_000,
    });
  });

  it('lets a clerk with returns.accept return part of a sale without cancelling it', async () => {
    const world = createWorld();
    await sell(world);
    const milkLine = saleLines(world.db, 1)[0]!;
    const partial = world.returns.createReturn(CLERK, returnInput(1, [{ saleLineId: milkLine.id, quantityThousandths: 1000, restock: true }]));
    expect(partial.cancelsSale).toBe(false);
  });

  it('refuses a return request that lists a reason of only spaces', () => {
    const world = createWorld();
    expect(() =>
      world.returns.createReturn(CLERK, {
        saleId: 1,
        clientRequestId: 'bad-reason',
        reason: '   ',
        lines: [{ saleLineId: 1, quantityThousandths: 1000, restock: true }],
      } as CreateReturnData),
    ).toThrow(/reason/i);
  });
});

describe('returns list for the sale', () => {
  it('lists the returns recorded on a sale for the cashier and reports the refunded total', async () => {
    const world = createWorld();
    await sell(world);
    const milkLine = saleLines(world.db, 1)[0]!;
    world.returns.createReturn(CLERK, returnInput(1, [{ saleLineId: milkLine.id, quantityThousandths: 1000, restock: true }]));
    expect(world.returns.listReturnsForSale(1)).toEqual([
      expect.objectContaining({ returnNumber: 'R-000001', refundCents: 113_000, processedByName: 'Dilani Perera' }),
    ]);
  });
});
