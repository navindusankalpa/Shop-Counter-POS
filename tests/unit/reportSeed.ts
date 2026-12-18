import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { BillingService } from '../../src/main/services/billingService';
import { DayService } from '../../src/main/services/dayService';
import { ReportService } from '../../src/main/services/reportService';
import { ReturnService } from '../../src/main/services/returnService';
import type { Principal } from '../../src/shared/auth';
import { createSaleSchema } from '../../src/shared/billing';
import { closeDaySchema, openDaySchema } from '../../src/shared/day';
import { PERMISSION_KEYS, type Permission } from '../../src/shared/permissions';
import { createReturnSchema } from '../../src/shared/returns';
import { createTestDatabase, createTestHasher } from './testSupport';

/**
 * One seeded trading week, Monday 14 to Thursday 17 December 2026, Sri Lanka time.
 * The reports tests check every figure against values worked out by hand from this timeline.
 *
 * Products (prices include VAT when VAT is on):
 *   Samba Rice 5kg   cost 1,000.00  price 1,250.00  taxable
 *   Milk Powder 400g cost   900.00  price 1,180.00  taxable
 *   Fresh Milk 1L    cost   300.00  price   500.00  VAT exempt
 * Opening stock: 10 rice, 10 milk powder, 5 fresh milk. VAT 18% is switched on at 12:00 on 16 December.
 *
 * Sales:
 *   B-000001 (A) 14 Dec 09:30  2 rice, card 2,500.00 (VAT off)
 *   B-000002 (B) 14 Dec 23:59  2 milk powder, cash 2,360.00 (VAT off)
 *   B-000003 (C) 15 Dec 10:00  1 fresh milk, cash 500.00 (exempt)
 *   B-000004 (D) 15 Dec 15:00  1 milk powder, card 1,180.00 (VAT off)
 *   B-000005 (F) 16 Dec 13:00  1 fresh milk, card 500.00 (exempt, cancelled on 17 Dec)
 *   B-000006 (E) 16 Dec 13:30  2 rice, cash 2,500.00 (VAT on)
 *   B-000007 (G) 16 Dec 16:00  1 milk powder, cash 1,180.00 (VAT on)
 * Returns (refunds are always paid in cash):
 *   R-000001 16 Dec 15:00  1 rice from B-000001, restocked, refund 1,250.00
 *   R-000002 17 Dec 10:00  all of B-000005, restocked, refund 500.00, cancels that bill
 *   R-000003 17 Dec 11:00  1 milk powder from B-000002, not restocked, refund 1,180.00
 * Day closes: 14 Dec counted 3,360.00; 15 Dec 1,500.00; 16 Dec 3,420.00 with a Rs. 10 shortage
 * ("Short Rs 10 (test)"); 17 Dec 320.00.
 */
export interface ReportWorld {
  readonly db: Database.Database;
  readonly reports: ReportService;
  readonly billing: BillingService;
  readonly day: DayService;
  readonly returns: ReturnService;
}

export const OWNER: Principal = {
  id: 1,
  name: 'Nimal Perera',
  username: 'nimal',
  role: 'owner',
  permissions: new Set<Permission>(PERMISSION_KEYS),
  discountLimitPercent: 100,
};

export const CASHIER: Principal = {
  id: 3,
  name: 'Kamala Silva',
  username: 'kamala',
  role: 'user',
  permissions: new Set<Permission>(['sales.create', 'day.manage']),
  discountLimitPercent: 5,
};

const SEED_TIME = '2026-12-13T12:00:00.000Z';

function pinHash(pin: string): string {
  return `testhash:${crypto.createHash('sha256').update(pin).digest('hex')}`;
}

function seedBase(db: Database.Database): void {
  const insertUser = db.prepare(
    `INSERT INTO users (id, name, username, role, password_hash, pin_hash, recovery_code_hash, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'hash', ?, ?, 1, ?, ?)`,
  );
  insertUser.run(1, 'Nimal Perera', 'nimal', 'owner', pinHash('246810'), 'recovery-hash', SEED_TIME, SEED_TIME);
  insertUser.run(3, 'Kamala Silva', 'kamala', 'user', pinHash('135790'), null, SEED_TIME, SEED_TIME);
  const perm = db.prepare(
    'INSERT INTO user_permissions (user_id, permission_key, discount_limit_percent) VALUES (?, ?, ?)',
  );
  perm.run(3, 'sales.create', null);
  perm.run(3, 'day.manage', null);

  db.prepare(
    `INSERT INTO shop_settings (id, shop_name, address_line_1, telephone_1, email_1, receipt_footer,
       vat_enabled, vat_rate_bps, vat_price_mode, vat_tin, vat_branch_code, updated_at)
     VALUES (1, 'Perera Stores', '12 Temple Street', '081 222 3344', 'shop@example.com', 'Thank you',
       0, 1800, 'inclusive', '123456789', 'BR01', ?)`,
  ).run(SEED_TIME);
  db.prepare("INSERT INTO categories (id, name, created_at, updated_at) VALUES (1, 'Groceries', ?, ?)").run(
    SEED_TIME,
    SEED_TIME,
  );

  const insertProduct = db.prepare(
    `INSERT INTO products (id, name, receipt_name, barcode, category_id, unit, weighed, cost_cents, price_cents,
       vat_exempt, low_stock_level_thousandths, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 'pcs', 0, ?, ?, ?, ?, 1, ?, ?)`,
  );
  insertProduct.run(1, 'Samba Rice 5kg', 'Samba rice 5 kg', '4791001234567', 100_000, 125_000, 0, 0, SEED_TIME, SEED_TIME);
  insertProduct.run(2, 'Milk Powder 400g', 'Milk powder 400 g', '4791001234568', 90_000, 118_000, 0, 3000, SEED_TIME, SEED_TIME);
  insertProduct.run(3, 'Fresh Milk 1L', 'Fresh milk 1 L', '4791001234569', 30_000, 50_000, 1, 5000, SEED_TIME, SEED_TIME);

  const stock = db.prepare(
    `INSERT INTO stock_movements (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
       goods_receipt_line_id, reason, user_id) VALUES (?, ?, 'opening', ?, NULL, NULL, 'Opening stock', 1)`,
  );
  stock.run(1, SEED_TIME, 10_000);
  stock.run(2, SEED_TIME, 10_000);
  stock.run(3, SEED_TIME, 5_000);
}

interface PaymentSpec {
  readonly method: 'cash' | 'card';
  readonly amountCents: number;
  readonly tenderedCents?: number;
}

interface LineSpec {
  readonly productId: number;
  readonly quantityThousandths: number;
}

export async function createReportWorld(): Promise<ReportWorld> {
  const db = createTestDatabase();
  seedBase(db);
  let current = Date.parse(SEED_TIME);
  const now = (): Date => new Date(current);
  const billing = new BillingService(db, { now, hasher: createTestHasher(), generateCheckCode: () => '7Q4K' });
  const day = new DayService(db, { now });
  const returns = new ReturnService(db, { now });
  const reports = new ReportService(db, { now });

  const at = (iso: string): void => {
    current = Date.parse(iso);
  };
  const sell = async (clientRequestId: string, items: LineSpec[], payments: PaymentSpec[]): Promise<number> => {
    const sale = await billing.createSale(
      CASHIER,
      createSaleSchema.parse({
        clientRequestId,
        items: items.map((item) => ({ ...item, itemDiscountCents: 0 })),
        billDiscountCents: 0,
        payments: payments.map((payment) =>
          payment.method === 'cash'
            ? {
                method: 'cash',
                amountCents: payment.amountCents,
                tenderedCents: payment.tenderedCents ?? payment.amountCents,
              }
            : { method: 'card', amountCents: payment.amountCents },
        ),
      }),
    );
    return sale.saleId;
  };
  const saleLine = (billNumber: string, productId: number): number =>
    (
      db
        .prepare(
          `SELECT sl.id FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
           WHERE s.bill_number = ? AND sl.product_id = ?`,
        )
        .get(billNumber, productId) as { id: number }
    ).id;
  const counts = (entries: [number, number][]): { denominationCents: number; count: number }[] =>
    entries.map(([denominationCents, count]) => ({ denominationCents, count }));

  const world = (async (): Promise<ReportWorld> => {
    // 14 December.
    at('2026-12-14T03:30:00.000Z');
    day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 100_000 }));
    await sell('sale-A', [{ productId: 1, quantityThousandths: 2000 }], [{ method: 'card', amountCents: 250_000 }]);
    at('2026-12-14T18:29:00.000Z');
    await sell(
      'sale-B',
      [{ productId: 2, quantityThousandths: 2000 }],
      [{ method: 'cash', amountCents: 236_000, tenderedCents: 240_000 }],
    );
    at('2026-12-14T18:29:50.000Z');
    day.closeDay(
      OWNER,
      closeDaySchema.parse({
        counts: counts([
          [100_000, 3],
          [10_000, 3],
          [5_000, 1],
          [1_000, 1],
        ]),
        closeNote: '',
      }),
    );

    // 15 December.
    at('2026-12-15T02:30:00.000Z');
    day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 100_000 }));
    at('2026-12-15T04:30:00.000Z');
    await sell('sale-C', [{ productId: 3, quantityThousandths: 1000 }], [{ method: 'cash', amountCents: 50_000 }]);
    at('2026-12-15T09:30:00.000Z');
    await sell('sale-D', [{ productId: 2, quantityThousandths: 1000 }], [{ method: 'card', amountCents: 118_000 }]);
    at('2026-12-15T18:20:00.000Z');
    day.closeDay(
      OWNER,
      closeDaySchema.parse({
        counts: counts([
          [100_000, 1],
          [50_000, 1],
        ]),
        closeNote: '',
      }),
    );

    // 16 December. VAT is switched on at 12:00.
    at('2026-12-16T02:30:00.000Z');
    day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 100_000 }));
    at('2026-12-16T06:30:00.000Z');
    db.prepare('UPDATE shop_settings SET vat_enabled = 1 WHERE id = 1').run();
    at('2026-12-16T07:30:00.000Z');
    await sell('sale-F', [{ productId: 3, quantityThousandths: 1000 }], [{ method: 'card', amountCents: 50_000 }]);
    at('2026-12-16T08:00:00.000Z');
    await sell('sale-E', [{ productId: 1, quantityThousandths: 2000 }], [{ method: 'cash', amountCents: 250_000 }]);
    at('2026-12-16T09:30:00.000Z');
    returns.createReturn(
      OWNER,
      createReturnSchema.parse({
        saleId: 1,
        clientRequestId: 'return-R-000001',
        reason: 'Damaged packet',
        lines: [{ saleLineId: saleLine('B-000001', 1), quantityThousandths: 1000, restock: true }],
      }),
    );
    at('2026-12-16T10:30:00.000Z');
    await sell('sale-G', [{ productId: 2, quantityThousandths: 1000 }], [{ method: 'cash', amountCents: 118_000 }]);
    at('2026-12-16T18:20:00.000Z');
    day.closeDay(
      OWNER,
      closeDaySchema.parse({
        counts: counts([
          [100_000, 3],
          [10_000, 4],
          [2_000, 1],
        ]),
        closeNote: 'Short Rs 10 (test)',
      }),
    );

    // 17 December.
    at('2026-12-17T03:30:00.000Z');
    day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 200_000 }));
    at('2026-12-17T04:30:00.000Z');
    returns.createReturn(
      OWNER,
      createReturnSchema.parse({
        saleId: 5,
        clientRequestId: 'return-R-000002',
        reason: 'Cancelled order',
        lines: [{ saleLineId: saleLine('B-000005', 3), quantityThousandths: 1000, restock: true }],
      }),
    );
    at('2026-12-17T05:30:00.000Z');
    returns.createReturn(
      OWNER,
      createReturnSchema.parse({
        saleId: 2,
        clientRequestId: 'return-R-000003',
        reason: 'Damaged packet',
        lines: [{ saleLineId: saleLine('B-000002', 2), quantityThousandths: 1000, restock: false }],
      }),
    );
    at('2026-12-17T18:20:00.000Z');
    day.closeDay(
      OWNER,
      closeDaySchema.parse({
        counts: counts([
          [10_000, 3],
          [2_000, 1],
        ]),
        closeNote: '',
      }),
    );

    return { db, reports, billing, day, returns };
  })();
  return world;
}
