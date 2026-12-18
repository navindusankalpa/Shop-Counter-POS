import crypto from 'node:crypto';
import fs from 'node:fs';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '../../src/main/errors';
import { listAuditLog } from '../../src/main/services/audit';
import { BillingService } from '../../src/main/services/billingService';
import { DayService } from '../../src/main/services/dayService';
import { PrintService } from '../../src/main/services/printService';
import { ReturnService } from '../../src/main/services/returnService';
import type { PrinterConnection } from '../../src/main/printing/transports';
import type { Principal } from '../../src/shared/auth';
import { createSaleSchema, type CreateSaleData } from '../../src/shared/billing';
import { closeDaySchema } from '../../src/shared/day';
import { PERMISSION_KEYS, type Permission } from '../../src/shared/permissions';
import {
  printerSettingsSchema,
  type PrinterSettingsInput,
} from '../../src/shared/printing';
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
  id: 3,
  name: 'Kamala Silva',
  username: 'kamala',
  role: 'user',
  permissions: new Set<Permission>(['sales.create', 'day.manage']),
  discountLimitPercent: 5,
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
  insertUser.run(3, 'Kamala Silva', 'kamala', 'user', pinHash('135790'), null, NOW, NOW);

  const insertPermission = db.prepare(
    `INSERT INTO user_permissions (user_id, permission_key, discount_limit_percent)
     VALUES (?, ?, ?)`,
  );
  insertPermission.run(3, 'sales.create', null);
  insertPermission.run(3, 'sales.discount', 5);
  insertPermission.run(3, 'day.manage', null);

  db.prepare(
    `INSERT INTO shop_settings
      (id, shop_name, address_line_1, address_line_2, telephone_1, email_1, receipt_footer,
       vat_enabled, vat_rate_bps, vat_price_mode, vat_tin, vat_branch_code, updated_at)
     VALUES (1, 'Perera Stores', '12 Temple Street', 'Kandy', '081 222 3344',
             'shop@example.com', 'Thank you', 0, 1800, 'inclusive', '123456789', 'BR01', ?)`,
  ).run(NOW);
  db.prepare(
    `INSERT INTO categories (id, name, created_at, updated_at) VALUES (1, 'Groceries', ?, ?)`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT INTO products
      (id, name, receipt_name, barcode, category_id, unit, weighed, cost_cents, price_cents,
       vat_exempt, low_stock_level_thousandths, active, created_at, updated_at)
     VALUES (1, 'Samba Rice 5kg', 'Samba rice 5 kg', '4791001234567', 1, 'pcs', 0,
             100000, 125000, 0, 0, 1, ?, ?)`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT INTO stock_movements
      (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
       goods_receipt_line_id, reason, user_id)
     VALUES (1, ?, 'opening', 10000, NULL, NULL, 'Opening stock', 1)`,
  ).run(NOW);
  db.prepare(
    `INSERT INTO business_days (id, business_date, opened_at, opened_by, opening_cash_cents, is_open)
     VALUES (1, '2026-12-16', ?, 1, 500000, 1)`,
  ).run(NOW);
}

interface SentJob {
  readonly connection: PrinterConnection;
  readonly text: string;
  readonly bytes: Uint8Array;
}

interface Harness {
  readonly db: Database.Database;
  readonly billing: BillingService;
  readonly day: DayService;
  printing: PrintService;
  readonly sent: SentJob[];
  failNextPrint: string | null;
  setConnection(overrides: Partial<PrinterSettingsInput>): void;
}

function createHarness(): Harness {
  const db = createTestDatabase();
  openDbs.push(db);
  seedWorld(db);
  const now = (): Date => new Date(NOW);
  const billing = new BillingService(db, {
    now,
    hasher: createTestHasher(),
    generateCheckCode: () => '7Q4K',
  });
  const day = new DayService(db, { now });
  const sent: SentJob[] = [];
  const harness: Harness = {
    db,
    billing,
    day,
    sent,
    failNextPrint: null,
    printing: undefined as unknown as PrintService,
    setConnection(overrides) {
      const settings = printerSettingsSchema.parse({
        connectionType: 'network',
        windowsPrinterName: '',
        networkHost: '192.168.1.50',
        networkPort: 9100,
        serialPath: '',
        serialBaudRate: 9600,
        paperWidthMm: 80,
        drawerPin: 0,
        drawerPulseOn: 25,
        drawerPulseOff: 250,
        openDrawerAfterCashSale: true,
        ...overrides,
      });
      db.prepare(
        `UPDATE printer_settings SET
           connection_type = ?, windows_printer_name = ?, network_host = ?, network_port = ?,
           serial_path = ?, serial_baud_rate = ?, paper_width_mm = ?, drawer_pin = ?,
           drawer_pulse_on = ?, drawer_pulse_off = ?, open_drawer_after_cash_sale = ?
         WHERE id = 1`,
      ).run(
        settings.connectionType,
        settings.windowsPrinterName,
        settings.networkHost,
        settings.networkPort,
        settings.serialPath,
        settings.serialBaudRate,
        settings.paperWidthMm,
        settings.drawerPin,
        settings.drawerPulseOn,
        settings.drawerPulseOff,
        settings.openDrawerAfterCashSale ? 1 : 0,
      );
    },
  };
  const returns = new ReturnService(db, { now });
  const printing = new PrintService(db, {
    now,
    billing,
    day,
    returns,
    transport: async (connection, bytes) => {
      if (harness.failNextPrint !== null) {
        const message = harness.failNextPrint;
        harness.failNextPrint = null;
        throw new AppError('PRINTER_ERROR', message);
      }
      sent.push({ connection, bytes, text: Buffer.from(bytes).toString('latin1') });
    },
    listWindowsPrinters: async () => ['BIXOLON SRP-350III', 'Microsoft Print to PDF'],
  });
  harness.printing = printing;
  harness.setConnection({});
  return harness;
}

function saleInput(overrides: Partial<{ clientRequestId: string; payments: CreateSaleData['payments'] }> = {}): CreateSaleData {
  return createSaleSchema.parse({
    clientRequestId: overrides.clientRequestId ?? 'req-print-1',
    items: [{ productId: 1, quantityThousandths: 1000, itemDiscountCents: 0 }],
    billDiscountCents: 0,
    payments: overrides.payments ?? [{ method: 'cash', amountCents: 125_000, tenderedCents: 130_000 }],
  });
}

function countRows(db: Database.Database, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
}

function auditActions(db: Database.Database): string[] {
  return listAuditLog(db, 100).map((entry) => entry.action);
}

const DRAWER_PULSE = [0x1b, 0x70, 0, 25, 250];

describe('printer settings validation', () => {
  const base: PrinterSettingsInput = {
    connectionType: 'none',
    windowsPrinterName: '',
    networkHost: '',
    networkPort: 9100,
    serialPath: '',
    serialBaudRate: 9600,
    paperWidthMm: 80,
    drawerPin: 0,
    drawerPulseOn: 25,
    drawerPulseOff: 250,
    openDrawerAfterCashSale: false,
  };

  it('accepts a complete network, windows or serial setup', () => {
    expect(printerSettingsSchema.safeParse({ ...base, connectionType: 'none' }).success).toBe(true);
    expect(
      printerSettingsSchema.safeParse({
        ...base,
        connectionType: 'network',
        networkHost: '192.168.1.50',
      }).success,
    ).toBe(true);
    expect(
      printerSettingsSchema.safeParse({
        ...base,
        connectionType: 'network',
        networkHost: 'printer.shop.local',
        paperWidthMm: 58,
      }).success,
    ).toBe(true);
    expect(
      printerSettingsSchema.safeParse({
        ...base,
        connectionType: 'windows',
        windowsPrinterName: 'BIXOLON SRP-350III',
      }).success,
    ).toBe(true);
    expect(
      printerSettingsSchema.safeParse({
        ...base,
        connectionType: 'serial',
        serialPath: 'COM3',
        serialBaudRate: 115200,
      }).success,
    ).toBe(true);
  });

  it('requires the details for the chosen connection', () => {
    expect(printerSettingsSchema.safeParse({ ...base, connectionType: 'network' }).success).toBe(false);
    expect(printerSettingsSchema.safeParse({ ...base, connectionType: 'windows' }).success).toBe(false);
    expect(printerSettingsSchema.safeParse({ ...base, connectionType: 'serial' }).success).toBe(false);
  });

  it('refuses bad hosts, ports, serial names and baud rates', () => {
    const network = { ...base, connectionType: 'network' as const };
    expect(printerSettingsSchema.safeParse({ ...network, networkHost: 'bad host!' }).success).toBe(false);
    expect(printerSettingsSchema.safeParse({ ...network, networkHost: '192.168.1.50', networkPort: 0 }).success).toBe(false);
    expect(printerSettingsSchema.safeParse({ ...network, networkHost: '192.168.1.50', networkPort: 70000 }).success).toBe(false);
    expect(
      printerSettingsSchema.safeParse({ ...base, connectionType: 'serial', serialPath: '/dev/ttyUSB0' }).success,
    ).toBe(false);
    expect(
      printerSettingsSchema.safeParse({
        ...base,
        connectionType: 'serial',
        serialPath: 'COM3',
        serialBaudRate: 4800,
      }).success,
    ).toBe(false);
  });

  it('only allows 58 and 80 mm paper and drawer pins 0 and 1', () => {
    expect(printerSettingsSchema.safeParse({ ...base, paperWidthMm: 60 }).success).toBe(false);
    expect(printerSettingsSchema.safeParse({ ...base, drawerPin: 2 }).success).toBe(false);
    expect(printerSettingsSchema.safeParse({ ...base, drawerPulseOn: 256 }).success).toBe(false);
    expect(printerSettingsSchema.safeParse({ ...base, extra: true }).success).toBe(false);
  });
});

describe('printer settings storage', () => {
  it('starts with no printer and saves changes with an audit entry', () => {
    const harness = createHarness();
    harness.setConnection({ connectionType: 'none', openDrawerAfterCashSale: false });
    const initial = harness.printing.getSettings();
    expect(initial).toMatchObject({
      connectionType: 'none',
      paperWidthMm: 80,
      networkPort: 9100,
      drawerPin: 0,
      drawerPulseOn: 25,
      drawerPulseOff: 250,
      openDrawerAfterCashSale: false,
    });

    const saved = harness.printing.updateSettings(
      OWNER,
      printerSettingsSchema.parse({
        connectionType: 'network',
        windowsPrinterName: '',
        networkHost: '192.168.1.50',
        networkPort: 9100,
        serialPath: '',
        serialBaudRate: 9600,
        paperWidthMm: 58,
        drawerPin: 1,
        drawerPulseOn: 30,
        drawerPulseOff: 200,
        openDrawerAfterCashSale: true,
      }),
    );
    expect(saved).toMatchObject({
      connectionType: 'network',
      networkHost: '192.168.1.50',
      paperWidthMm: 58,
      drawerPin: 1,
      openDrawerAfterCashSale: true,
      updatedByName: 'Nimal Perera',
    });
    expect(auditActions(harness.db)).toContain('printer.settings_changed');
  });
});

describe('sale receipts', () => {
  it('prints the saved sale as a receipt with its check code barcode', async () => {
    const harness = createHarness();
    const sale = await harness.billing.createSale(CASHIER, saleInput());
    const result = await harness.printing.printSaleReceipt(CASHIER, { saleId: sale.saleId, copy: false });
    expect(result).toEqual({ printed: true });

    expect(harness.sent).toHaveLength(1);
    const job = harness.sent[0]!;
    expect(job.connection).toMatchObject({ connectionType: 'network', networkHost: '192.168.1.50' });
    expect(job.text).toContain('Bill: B-000001');
    expect(job.text).toContain('Samba rice 5 kg');
    expect(job.text).toContain('TOTAL Rs.');
    expect(job.text).toContain('000001-7Q4K');
    expect(job.text).not.toContain('COPY');
    expect(auditActions(harness.db)).toContain('receipt.printed');
  });

  it('prints a reprint marked COPY without changing the sale', async () => {
    const harness = createHarness();
    const sale = await harness.billing.createSale(CASHIER, saleInput());
    await harness.printing.printSaleReceipt(CASHIER, { saleId: sale.saleId, copy: true });
    expect(harness.sent[0]?.text).toContain('COPY');
    expect(countRows(harness.db, 'sales')).toBe(1);
    expect(countRows(harness.db, 'payments')).toBe(1);
  });

  it('reports a failed print, keeps the sale and writes a print-failed audit entry', async () => {
    const harness = createHarness();
    const sale = await harness.billing.createSale(CASHIER, saleInput());
    harness.failNextPrint = 'The printer did not print.';
    await expectAppError(
      harness.printing.printSaleReceipt(CASHIER, { saleId: sale.saleId, copy: false }),
      'PRINTER_ERROR',
    );
    expect(countRows(harness.db, 'sales')).toBe(1);
    expect(countRows(harness.db, 'sale_lines')).toBe(1);
    expect(countRows(harness.db, 'payments')).toBe(1);
    expect(harness.db.prepare("SELECT value FROM counters WHERE name = 'bill'").get()).toEqual({
      value: 1,
    });
    expect(auditActions(harness.db)).toContain('receipt.print_failed');
    expect(auditActions(harness.db)).not.toContain('receipt.printed');

    // Retrying the print works once the printer is back.
    await harness.printing.printSaleReceipt(CASHIER, { saleId: sale.saleId, copy: false });
    expect(harness.sent).toHaveLength(1);
  });

  it('refuses to print when no printer is set up, and for an unknown sale', async () => {
    const harness = createHarness();
    const sale = await harness.billing.createSale(CASHIER, saleInput());
    harness.setConnection({ connectionType: 'none', openDrawerAfterCashSale: false });
    await expectAppError(
      harness.printing.printSaleReceipt(CASHIER, { saleId: sale.saleId, copy: false }),
      'PRINTER_ERROR',
    );
    expect(harness.sent).toHaveLength(0);

    harness.setConnection({});
    await expectAppError(
      harness.printing.printSaleReceipt(CASHIER, { saleId: 9999, copy: false }),
      'NOT_FOUND',
    );
  });
});

describe('cash drawer', () => {
  it('opens the drawer after a saved cash sale when enabled', async () => {
    const harness = createHarness();
    const sale = await harness.billing.createSale(CASHIER, saleInput());
    await harness.printing.openDrawerAfterSale(CASHIER, sale.saleId);
    expect(harness.sent).toHaveLength(1);
    expect(Array.from(harness.sent[0]!.bytes)).toEqual(DRAWER_PULSE);
    expect(listAuditLog(harness.db, 5)[0]).toMatchObject({
      action: 'drawer.opened',
      details: expect.objectContaining({ source: 'sale', saleId: sale.saleId }),
    });
  });

  it('opens the drawer for a split sale that includes cash, but not for card-only sales', async () => {
    const harness = createHarness();
    const split = await harness.billing.createSale(
      CASHIER,
      saleInput({
        clientRequestId: 'req-split',
        payments: [
          { method: 'card', amountCents: 25_000 },
          { method: 'cash', amountCents: 100_000, tenderedCents: 100_000 },
        ],
      }),
    );
    const cardOnly = await harness.billing.createSale(
      CASHIER,
      saleInput({
        clientRequestId: 'req-card',
        payments: [{ method: 'card', amountCents: 125_000 }],
      }),
    );
    await harness.printing.openDrawerAfterSale(CASHIER, split.saleId);
    await harness.printing.openDrawerAfterSale(CASHIER, cardOnly.saleId);
    expect(harness.sent).toHaveLength(1);
  });

  it('does nothing when the setting is off', async () => {
    const harness = createHarness();
    harness.setConnection({ openDrawerAfterCashSale: false });
    const sale = await harness.billing.createSale(CASHIER, saleInput());
    await harness.printing.openDrawerAfterSale(CASHIER, sale.saleId);
    expect(harness.sent).toHaveLength(0);
  });

  it('never fails the sale when the drawer cannot be reached', async () => {
    const harness = createHarness();
    const sale = await harness.billing.createSale(CASHIER, saleInput());
    harness.failNextPrint = 'The printer did not print.';
    await expect(harness.printing.openDrawerAfterSale(CASHIER, sale.saleId)).resolves.toBeUndefined();
    expect(listAuditLog(harness.db, 5)[0]?.action).toBe('drawer.open_failed');
    expect(countRows(harness.db, 'sales')).toBe(1);
  });

  it('opens the drawer by hand with the configured timing and audits it', async () => {
    const harness = createHarness();
    harness.setConnection({ drawerPin: 1, drawerPulseOn: 50, drawerPulseOff: 100 });
    await expect(harness.printing.openDrawer(OWNER)).resolves.toEqual({ opened: true });
    expect(Array.from(harness.sent[0]!.bytes)).toEqual([0x1b, 0x70, 1, 50, 100]);
    expect(listAuditLog(harness.db, 5)[0]).toMatchObject({
      action: 'drawer.opened',
      details: expect.objectContaining({ source: 'manual' }),
    });
  });

  it('refuses a manual drawer open when no printer is set up', async () => {
    const harness = createHarness();
    harness.setConnection({ connectionType: 'none', openDrawerAfterCashSale: false });
    await expectAppError(harness.printing.openDrawer(OWNER), 'PRINTER_ERROR');
    expect(harness.sent).toHaveLength(0);
  });
});

describe('test page and day summary', () => {
  it('prints a test page with the barcode', async () => {
    const harness = createHarness();
    await expect(harness.printing.testPrint(OWNER)).resolves.toEqual({ printed: true });
    expect(harness.sent[0]?.text).toContain('TEST PRINT');
    expect(harness.sent[0]?.text).toContain('Paper: 80 mm');
    expect(harness.sent[0]?.text).toContain('000000-TEST');
    expect(auditActions(harness.db)).toContain('printer.test_printed');
  });

  it('prints the closed day summary and refuses an unknown or open day', async () => {
    const harness = createHarness();
    await expectAppError(harness.printing.printDaySummary(OWNER, { businessDayId: 1 }), 'NOT_FOUND');

    await harness.billing.createSale(CASHIER, saleInput());
    harness.day.closeDay(
      OWNER,
      closeDaySchema.parse({
        counts: [
          { denominationCents: 500_000, count: 1 },
          { denominationCents: 100_000, count: 1 },
          { denominationCents: 10_000, count: 2 },
          { denominationCents: 5_000, count: 1 },
        ],
        closeNote: '',
      }),
    );
    await expect(harness.printing.printDaySummary(OWNER, { businessDayId: 1 })).resolves.toEqual({
      printed: true,
    });
    expect(harness.sent[0]?.text).toContain('DAY SUMMARY');
    expect(harness.sent[0]?.text).toContain('Total sales');
    expect(auditActions(harness.db)).toContain('day.summary_printed');
  });

  it('lists the printers installed on this PC', async () => {
    const harness = createHarness();
    await expect(harness.printing.listWindowsPrinters()).resolves.toEqual([
      'BIXOLON SRP-350III',
      'Microsoft Print to PDF',
    ]);
  });
});

describe('return slip printing', () => {
  it('prints the return slip for a recorded return and audits it', async () => {
    const harness = createHarness();
    const sale = await harness.billing.createSale(CASHIER, saleInput());
    const line = harness.db
      .prepare('SELECT id FROM sale_lines WHERE sale_id = ?')
      .get(sale.saleId) as { id: number };
    const returns = new ReturnService(harness.db, { now: () => new Date(NOW) });
    const recorded = returns.createReturn(OWNER, {
      saleId: sale.saleId,
      clientRequestId: 'return-slip-1',
      reason: 'Wrong item',
      lines: [{ saleLineId: line.id, quantityThousandths: 1000, restock: true }],
    });
    await expect(harness.printing.printReturnSlip(CASHIER, recorded.returnId)).resolves.toEqual({
      printed: true,
    });
    expect(harness.sent[0]?.text).toContain('Return: R-000001');
    expect(harness.sent[0]?.text).toContain('Cash refund');
    expect(auditActions(harness.db)).toContain('return.slip_printed');
    await expectAppError(harness.printing.printReturnSlip(CASHIER, 999), 'NOT_FOUND');
  });
});
