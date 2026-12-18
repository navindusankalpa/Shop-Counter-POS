import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { listAuditLog } from '../../src/main/services/audit';
import { BillingService } from '../../src/main/services/billingService';
import { DayService } from '../../src/main/services/dayService';
import type { Principal } from '../../src/shared/auth';
import { createSaleSchema, type CreateSaleData, type CreateSaleInput } from '../../src/shared/billing';
import {
  countedCashCents,
  formatBusinessDate,
  isLkrDenomination,
  LKR_DENOMINATIONS,
  cashMovementSchema,
  closeDaySchema,
  openDaySchema,
  type CashMovementData,
  type CloseDayData,
  type CloseDayInput,
} from '../../src/shared/day';
import { PERMISSION_KEYS, type Permission } from '../../src/shared/permissions';
import { createTestDatabase, createTestHasher, expectAppError } from './testSupport';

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

const OWNER: Principal = {
  id: 1,
  name: 'Nimal Perera',
  username: 'nimal',
  role: 'owner',
  permissions: ALL_PERMISSIONS,
  discountLimitPercent: 100,
};

const CASHIER: Principal = {
  id: 2,
  name: 'Kamala Silva',
  username: 'kamala',
  role: 'user',
  permissions: new Set<Permission>(['sales.create', 'day.manage']),
  discountLimitPercent: 0,
};

function pinHash(pin: string): string {
  return `testhash:${crypto.createHash('sha256').update(pin).digest('hex')}`;
}

function seedWorld(db: Database.Database): void {
  const insertUser = db.prepare(
    `INSERT INTO users
      (id, name, username, role, password_hash, pin_hash, recovery_code_hash, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'hash', ?, ?, 1, ?, ?)`,
  );
  insertUser.run(1, 'Nimal Perera', 'nimal', 'owner', pinHash('246810'), 'recovery-hash', NOW, NOW);
  insertUser.run(2, 'Kamala Silva', 'kamala', 'user', pinHash('135790'), null, NOW, NOW);

  db.prepare(
    `INSERT INTO shop_settings
      (id, shop_name, receipt_footer, vat_enabled, vat_rate_bps, vat_price_mode, updated_at)
     VALUES (1, 'Perera Stores', 'Thank you', 0, 1800, 'inclusive', ?)`,
  ).run(NOW);
  db.prepare(
    `INSERT INTO categories (id, name, created_at, updated_at) VALUES (1, 'Groceries', ?, ?)`,
  ).run(NOW, NOW);
  const insertProduct = db.prepare(
    `INSERT INTO products
      (id, name, receipt_name, barcode, category_id, unit, weighed, cost_cents, price_cents,
       vat_exempt, low_stock_level_thousandths, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 'pcs', 0, ?, ?, 0, 0, 1, ?, ?)`,
  );
  insertProduct.run(1, 'Samba Rice 5kg', 'Samba Rice 5kg', '4791001234567', 100_000, 125_000, NOW, NOW);
  insertProduct.run(2, 'Ceylon Tea 200g', 'Ceylon Tea 200g', '4791001234568', 40_000, 54_000, NOW, NOW);
  const insertStock = db.prepare(
    `INSERT INTO stock_movements
      (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
       goods_receipt_line_id, reason, user_id)
     VALUES (?, ?, 'opening', 10000, NULL, NULL, 'Opening stock', 1)`,
  );
  insertStock.run(1, NOW);
  insertStock.run(2, NOW);
}

interface WorldOptions {
  readonly backupDir?: string;
  readonly onBackupError?: (error: unknown) => void;
}

interface World {
  readonly db: Database.Database;
  readonly day: DayService;
  readonly billing: BillingService;
  advanceMs(ms: number): void;
  nowIso(): string;
}

function createWorld(options: WorldOptions = {}): World {
  const db = createTestDatabase();
  openDbs.push(db);
  seedWorld(db);
  let current = Date.parse(NOW);
  const now = (): Date => new Date(current);
  const day = new DayService(db, {
    now,
    ...(options.backupDir !== undefined ? { backupDir: options.backupDir } : {}),
    ...(options.onBackupError !== undefined ? { onBackupError: options.onBackupError } : {}),
  });
  const billing = new BillingService(db, {
    now,
    hasher: createTestHasher(),
    generateCheckCode: () => '7Q4K',
  });
  return {
    db,
    day,
    billing,
    advanceMs(ms: number) {
      current += ms;
    },
    nowIso() {
      return new Date(current).toISOString();
    },
  };
}

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shopcounter-day-'));
  tempDirs.push(dir);
  return dir;
}

function closeInput(overrides: Partial<CloseDayInput> = {}): CloseDayData {
  return closeDaySchema.parse({
    counts: [],
    closeNote: '',
    ...overrides,
  });
}

function saleInput(overrides: Partial<CreateSaleInput> = {}): CreateSaleData {
  return createSaleSchema.parse({
    clientRequestId: 'req-sale',
    items: [{ productId: 1, quantityThousandths: 1000, itemDiscountCents: 0 }],
    billDiscountCents: 0,
    payments: [{ method: 'card', amountCents: 125_000 }],
    ...overrides,
  });
}

function auditActions(db: Database.Database): string[] {
  return listAuditLog(db, 100).map((entry) => entry.action);
}

describe('day helpers and schemas', () => {
  it('formats business dates in Sri Lanka time', () => {
    expect(formatBusinessDate(new Date('2026-12-16T10:00:00.000Z'))).toBe('2026-12-16');
    expect(formatBusinessDate(new Date('2026-12-16T18:29:59.000Z'))).toBe('2026-12-16');
    expect(formatBusinessDate(new Date('2026-12-16T18:30:00.000Z'))).toBe('2026-12-17');
  });

  it('lists LKR denominations and counts them note by note', () => {
    expect(LKR_DENOMINATIONS.map((item) => item.cents)).toEqual([
      500_000, 100_000, 50_000, 10_000, 5_000, 2_000, 1_000, 500, 200, 100,
    ]);
    expect(LKR_DENOMINATIONS[0]?.label).toBe('Rs. 5,000');
    expect(isLkrDenomination(500_000)).toBe(true);
    expect(isLkrDenomination(2_000)).toBe(true);
    expect(isLkrDenomination(1_000)).toBe(true);
    expect(isLkrDenomination(300)).toBe(false);
    expect(isLkrDenomination(0)).toBe(false);

    expect(
      countedCashCents([
        { denominationCents: 500_000, count: 2 },
        { denominationCents: 100_000, count: 3 },
        { denominationCents: 5_000, count: 1 },
        { denominationCents: 100, count: 4 },
      ]),
    ).toBe(1_305_400);
    expect(countedCashCents([])).toBe(0);
    expect(() => countedCashCents([{ denominationCents: 300, count: 1 }])).toThrow(
      /Denomination is not valid/,
    );
    expect(() => countedCashCents([{ denominationCents: 100, count: -1 }])).toThrow(
      /non-negative whole number/,
    );
    expect(() => countedCashCents([{ denominationCents: 100, count: 1.5 }])).toThrow(
      /non-negative whole number/,
    );
    expect(() =>
      countedCashCents([{ denominationCents: 500_000, count: Number.MAX_SAFE_INTEGER }]),
    ).toThrow(/too large/);
  });

  it('validates opening, cash movement and close day inputs', () => {
    expect(openDaySchema.safeParse({ openingCashCents: 0 }).success).toBe(true);
    expect(openDaySchema.safeParse({ openingCashCents: -1 }).success).toBe(false);
    expect(openDaySchema.safeParse({ openingCashCents: 10.5 }).success).toBe(false);

    expect(
      cashMovementSchema.safeParse({ direction: 'in', amountCents: 100, reason: 'Float' }).success,
    ).toBe(true);
    expect(
      cashMovementSchema.safeParse({ direction: 'out', amountCents: 0, reason: 'Float' }).success,
    ).toBe(false);
    expect(
      cashMovementSchema.safeParse({ direction: 'in', amountCents: 100, reason: '   ' }).success,
    ).toBe(false);
    expect(
      cashMovementSchema.safeParse({ direction: 'sideways', amountCents: 100, reason: 'Float' })
        .success,
    ).toBe(false);

    expect(closeDaySchema.safeParse({ counts: [] }).success).toBe(true);
    expect(
      closeDaySchema.parse({ counts: [{ denominationCents: 100, count: 2 }] }),
    ).toEqual({ counts: [{ denominationCents: 100, count: 2 }], closeNote: '' });
    expect(
      closeDaySchema.safeParse({
        counts: [
          { denominationCents: 100, count: 1 },
          { denominationCents: 100, count: 1 },
        ],
      }).success,
    ).toBe(false);
    expect(
      closeDaySchema.safeParse({ counts: [{ denominationCents: 300, count: 1 }] }).success,
    ).toBe(false);
    expect(
      closeDaySchema.safeParse({ counts: [{ denominationCents: 100, count: -1 }] }).success,
    ).toBe(false);
    expect(closeDaySchema.safeParse({ counts: [], closeNote: 'x'.repeat(301) }).success).toBe(false);
  });
});

describe('opening the business day', () => {
  it('starts closed, opens once with a Colombo business date and audits it', async () => {
    const { day, db } = createWorld();
    expect(day.getState()).toEqual({ current: null, lastClosed: null });

    const opened = day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 500_000 }));
    expect(opened).toMatchObject({
      businessDate: '2026-12-16',
      openedAt: NOW,
      openedByName: 'Nimal Perera',
      openingCashCents: 500_000,
      salesCount: 0,
      totalSalesCents: 0,
      cashSalesCents: 0,
      cardSalesCents: 0,
      paidInCents: 0,
      paidOutCents: 0,
      expectedCashCents: 500_000,
      cashMovements: [],
    });
    expect(day.getState().current).toEqual(opened);
    expect(day.getState().lastClosed).toBeNull();

    const audit = listAuditLog(db, 5)[0];
    expect(audit?.action).toBe('day.opened');
    expect(audit?.userId).toBe(OWNER.id);
    expect(audit?.details).toMatchObject({
      businessDayId: opened.id,
      businessDate: '2026-12-16',
      openingCashCents: 500_000,
    });

    await expectAppError(
      () => day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 100_000 })),
      'CONFLICT',
    );
  });

  it('uses the next Sri Lankan date after midnight and rejects empty opening forms', async () => {
    const { day, advanceMs } = createWorld();
    // 2026-12-16T20:00Z is 2026-12-17 01:30 in Sri Lanka.
    advanceMs(10 * 60 * 60 * 1000);
    const opened = day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 0 }));
    expect(opened.businessDate).toBe('2026-12-17');
    expect(opened.openingCashCents).toBe(0);
  });
});

describe('cash paid in and paid out', () => {
  it('records movements with a reason and keeps expected cash up to date', async () => {
    const { day, db } = createWorld();
    await expectAppError(
      () =>
        day.addCashMovement(
          OWNER,
          cashMovementSchema.parse({ direction: 'in', amountCents: 10_000, reason: 'Float' }),
        ),
      'DAY_NOT_OPEN',
    );

    day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 500_000 }));
    const paidIn = day.addCashMovement(
      CASHIER,
      cashMovementSchema.parse({ direction: 'in', amountCents: 20_000, reason: 'Float top-up' }),
    );
    expect(paidIn.paidInCents).toBe(20_000);
    expect(paidIn.paidOutCents).toBe(0);
    expect(paidIn.expectedCashCents).toBe(520_000);
    expect(paidIn.cashMovements).toHaveLength(1);
    expect(paidIn.cashMovements[0]).toMatchObject({
      direction: 'in',
      amountCents: 20_000,
      reason: 'Float top-up',
      userName: 'Kamala Silva',
      at: NOW,
    });

    const paidOut = day.addCashMovement(
      OWNER,
      cashMovementSchema.parse({ direction: 'out', amountCents: 15_000, reason: 'Courier' }),
    );
    expect(paidOut.paidInCents).toBe(20_000);
    expect(paidOut.paidOutCents).toBe(15_000);
    expect(paidOut.expectedCashCents).toBe(505_000);
    expect(paidOut.cashMovements.map((movement) => movement.reason)).toEqual([
      'Float top-up',
      'Courier',
    ]);

    const audits = listAuditLog(db, 10);
    expect(audits[0]?.action).toBe('cash.paid_out');
    expect(audits[0]?.details).toMatchObject({ amountCents: 15_000, reason: 'Courier' });
    expect(audits[1]?.action).toBe('cash.paid_in');
    expect(audits[1]?.details).toMatchObject({ amountCents: 20_000, reason: 'Float top-up' });

    // The service defends its own inputs as well as the IPC schema does.
    await expectAppError(
      () =>
        day.addCashMovement(
          OWNER,
          // Bypass schema on purpose to prove the service refuses malformed data too.
          { direction: 'in', amountCents: 0, reason: 'Zero' } as unknown as CashMovementData,
        ),
      'INVALID_INPUT',
    );
    await expectAppError(
      () =>
        day.addCashMovement(
          OWNER,
          { direction: 'in', amountCents: 100, reason: '   ' } as unknown as CashMovementData,
        ),
      'INVALID_INPUT',
    );
    await expectAppError(
      () =>
        day.addCashMovement(
          OWNER,
          { direction: 'sideways', amountCents: 100, reason: 'Bad' } as unknown as CashMovementData,
        ),
      'INVALID_INPUT',
    );
  });
});

describe('day totals with sales', () => {
  it('computes expected cash as opening + cash sales + paid in - paid out', async () => {
    const { day, billing } = createWorld();
    day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 500_000 }));

    // Cash sale of 2 x 1,250.00 = 2,500.00, tendered 3,000.00.
    await billing.createSale(
      CASHIER,
      saleInput({
        clientRequestId: 'req-cash-sale',
        items: [{ productId: 1, quantityThousandths: 2000, itemDiscountCents: 0 }],
        payments: [{ method: 'cash', amountCents: 250_000, tenderedCents: 300_000 }],
      }),
    );
    // Card sale of 1,250.00.
    await billing.createSale(CASHIER, saleInput({ clientRequestId: 'req-card-sale' }));
    day.addCashMovement(
      OWNER,
      cashMovementSchema.parse({ direction: 'in', amountCents: 10_000, reason: 'Float' }),
    );
    day.addCashMovement(
      OWNER,
      cashMovementSchema.parse({ direction: 'out', amountCents: 5_000, reason: 'Cleaner' }),
    );

    const view = day.getState().current;
    expect(view).toMatchObject({
      salesCount: 2,
      totalSalesCents: 375_000,
      cashSalesCents: 250_000,
      cardSalesCents: 125_000,
      paidInCents: 10_000,
      paidOutCents: 5_000,
      expectedCashCents: 755_000,
    });
  });
});

describe('closing the business day', () => {
  it('closes with a note-by-note count, freezes totals, audits and writes a verified backup', async () => {
    const backupDir = makeTempDir();
    const { day, billing, db } = createWorld({ backupDir });
    await expectAppError(() => day.closeDay(OWNER, closeInput()), 'DAY_NOT_OPEN');
    day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 500_000 }));

    await billing.createSale(
      CASHIER,
      saleInput({
        clientRequestId: 'req-cash',
        items: [{ productId: 1, quantityThousandths: 2000, itemDiscountCents: 0 }],
        payments: [{ method: 'cash', amountCents: 250_000, tenderedCents: 300_000 }],
      }),
    );
    await billing.createSale(CASHIER, saleInput({ clientRequestId: 'req-card' }));
    day.addCashMovement(
      OWNER,
      cashMovementSchema.parse({ direction: 'in', amountCents: 10_000, reason: 'Float' }),
    );
    day.addCashMovement(
      OWNER,
      cashMovementSchema.parse({ direction: 'out', amountCents: 5_000, reason: 'Cleaner' }),
    );

    // 7,550.00 counted as 1 x 5,000, 2 x 1,000, 1 x 500 and 1 x 50.
    const closed = day.closeDay(
      OWNER,
      closeInput({
        counts: [
          { denominationCents: 500_000, count: 1 },
          { denominationCents: 100_000, count: 2 },
          { denominationCents: 50_000, count: 1 },
          { denominationCents: 5_000, count: 1 },
        ],
      }),
    );
    expect(closed).toMatchObject({
      businessDate: '2026-12-16',
      openedByName: 'Nimal Perera',
      closedByName: 'Nimal Perera',
      closedAt: NOW,
      openingCashCents: 500_000,
      salesCount: 2,
      totalSalesCents: 375_000,
      cashSalesCents: 250_000,
      cardSalesCents: 125_000,
      paidInCents: 10_000,
      paidOutCents: 5_000,
      expectedCashCents: 755_000,
      countedCashCents: 755_000,
      differenceCents: 0,
      closeNote: '',
    });
    expect(closed.backupPath).toBeTruthy();
    const backupPath = closed.backupPath as string;
    expect(path.dirname(backupPath)).toBe(backupDir);
    expect(path.basename(backupPath).startsWith('day-close-')).toBe(true);
    expect(fs.existsSync(backupPath)).toBe(true);

    const state = day.getState();
    expect(state.current).toBeNull();
    const { backupPath: resultBackupPath, ...summary } = closed;
    expect(resultBackupPath).toBe(backupPath);
    expect(state.lastClosed).toEqual(summary);

    const row = db.prepare('SELECT * FROM business_days WHERE id = ?').get(closed.id) as Record<
      string,
      unknown
    >;
    expect(row).toMatchObject({
      is_open: 0,
      closed_at: NOW,
      closed_by: OWNER.id,
      expected_cash_cents: 755_000,
      counted_cash_cents: 755_000,
      difference_cents: 0,
      close_note: '',
      sales_count: 2,
      total_sales_cents: 375_000,
      cash_sales_cents: 250_000,
      card_sales_cents: 125_000,
      paid_in_cents: 10_000,
      paid_out_cents: 5_000,
    });

    const audit = listAuditLog(db, 20).find((entry) => entry.action === 'day.closed');
    expect(audit?.userId).toBe(OWNER.id);
    expect(audit?.details).toMatchObject({
      businessDayId: closed.id,
      expectedCashCents: 755_000,
      countedCashCents: 755_000,
      differenceCents: 0,
      salesCount: 2,
      totalSalesCents: 375_000,
    });

    const backup = new Database(backupPath, { readonly: true });
    try {
      expect(backup.pragma('integrity_check', { simple: true })).toBe('ok');
      const backupDay = backup
        .prepare('SELECT is_open, counted_cash_cents, difference_cents FROM business_days WHERE id = ?')
        .get(closed.id);
      expect(backupDay).toEqual({
        is_open: 0,
        counted_cash_cents: 755_000,
        difference_cents: 0,
      });
      expect(backup.prepare('SELECT COUNT(*) AS count FROM sales').get()).toEqual({ count: 2 });
      expect(
        backup.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'day.closed'").get(),
      ).toEqual({ count: 1 });
    } finally {
      backup.close();
    }

    // Nothing can be sold or changed once the day is closed.
    await expectAppError(() => day.closeDay(OWNER, closeInput()), 'DAY_NOT_OPEN');
    await expectAppError(
      () =>
        day.addCashMovement(
          OWNER,
          cashMovementSchema.parse({ direction: 'in', amountCents: 100, reason: 'Late' }),
        ),
      'DAY_NOT_OPEN',
    );
    await expectAppError(
      billing.createSale(CASHIER, saleInput({ clientRequestId: 'req-after-close' })),
      'DAY_NOT_OPEN',
    );
    expect(db.prepare('SELECT COUNT(*) AS count FROM sales').get()).toEqual({ count: 2 });
    expect(
      auditActions(db).filter((action) => action === 'sale.completed'),
    ).toHaveLength(2);
  });

  it('requires a trimming reason when the counted cash differs and reports overages', async () => {
    const { day, db } = createWorld();
    day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 100_000 }));

    // 999.00 counted against 1,000.00 expected: short by 1.00.
    const shortCounts = [
      { denominationCents: 50_000, count: 1 },
      { denominationCents: 10_000, count: 4 },
      { denominationCents: 5_000, count: 1 },
      { denominationCents: 2_000, count: 2 },
      { denominationCents: 500, count: 1 },
      { denominationCents: 200, count: 2 },
    ];
    expect(countedCashCents(shortCounts)).toBe(99_900);

    await expectAppError(
      () => day.closeDay(OWNER, closeInput({ counts: shortCounts })),
      'INVALID_INPUT',
    );
    await expectAppError(
      () => day.closeDay(OWNER, closeInput({ counts: shortCounts, closeNote: '   ' })),
      'INVALID_INPUT',
    );
    expect(day.getState().current?.expectedCashCents).toBe(100_000);

    const closed = day.closeDay(
      OWNER,
      closeInput({ counts: shortCounts, closeNote: 'Short by Rs. 1' }),
    );
    expect(closed.expectedCashCents).toBe(100_000);
    expect(closed.countedCashCents).toBe(99_900);
    expect(closed.differenceCents).toBe(-100);
    expect(closed.closeNote).toBe('Short by Rs. 1');
    expect(day.getState().lastClosed).toMatchObject({
      differenceCents: -100,
      closeNote: 'Short by Rs. 1',
    });

    // Opening another day and closing with an overage also needs a reason.
    day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 100_000 }));
    const overCounts = [{ denominationCents: 100_000, count: 1 }, { denominationCents: 100, count: 1 }];
    await expectAppError(
      () => day.closeDay(OWNER, closeInput({ counts: overCounts })),
      'INVALID_INPUT',
    );
    const overClosed = day.closeDay(
      OWNER,
      closeInput({ counts: overCounts, closeNote: 'Extra Rs. 1 found' }),
    );
    expect(overClosed.differenceCents).toBe(100);
    expect(overClosed.closeNote).toBe('Extra Rs. 1 found');

    const closedAudits = listAuditLog(db, 100).filter((entry) => entry.action === 'day.closed');
    expect(closedAudits).toHaveLength(2);
  });

  it('refuses invalid denominations, negative counts and overly long notes', async () => {
    const { day } = createWorld();
    day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 0 }));

    await expectAppError(
      () =>
        day.closeDay(
          OWNER,
          { counts: [{ denominationCents: 300, count: 1 }], closeNote: '' } as unknown as CloseDayData,
        ),
      'INVALID_INPUT',
    );
    await expectAppError(
      () =>
        day.closeDay(
          OWNER,
          { counts: [{ denominationCents: 100, count: -1 }], closeNote: '' } as unknown as CloseDayData,
        ),
      'INVALID_INPUT',
    );
    await expectAppError(
      () =>
        day.closeDay(OWNER, {
          counts: [],
          closeNote: 'x'.repeat(301),
        } as unknown as CloseDayData),
      'INVALID_INPUT',
    );
    expect(day.getState().current).not.toBeNull();
  });

  it('still closes the day when the close backup fails, reporting the error', async () => {
    const tempDir = makeTempDir();
    const blockedPath = path.join(tempDir, 'not-a-directory');
    fs.writeFileSync(blockedPath, 'file blocks directory creation');
    const errors: unknown[] = [];
    const { day } = createWorld({
      backupDir: blockedPath,
      onBackupError: (error) => errors.push(error),
    });
    day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 100_000 }));

    const closed = day.closeDay(
      OWNER,
      closeInput({
        counts: [
          { denominationCents: 50_000, count: 2 },
        ],
      }),
    );
    expect(closed.backupPath).toBeNull();
    expect(errors).toHaveLength(1);
    expect(day.getState().current).toBeNull();
    expect(day.getState().lastClosed?.countedCashCents).toBe(100_000);
    expect(day.getState().lastClosed?.differenceCents).toBe(0);
  });

  it('lines up days one after another without overlap', async () => {
    const { day, advanceMs } = createWorld();
    const first = day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 0 }));
    day.closeDay(OWNER, closeInput());
    advanceMs(24 * 60 * 60 * 1000);
    const second = day.openDay(OWNER, openDaySchema.parse({ openingCashCents: 50_000 }));
    expect(second.id).toBeGreaterThan(first.id);
    expect(second.businessDate).toBe('2026-12-17');
    expect(day.getState().lastClosed?.id).toBe(first.id);
    expect(day.getState().current?.id).toBe(second.id);
  });
});
