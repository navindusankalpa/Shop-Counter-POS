import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { TaxInvoiceService } from '../../src/main/services/taxInvoiceService';
import { code128Svg } from '../../src/main/printing/barcodeSvg';
import { BillingService } from '../../src/main/services/billingService';
import type { Principal } from '../../src/shared/auth';
import { createSaleSchema } from '../../src/shared/billing';
import {
  buildTaxInvoiceHtml,
  formatInvoiceDate,
  formatInvoiceSerial,
  issueTaxInvoiceSchema,
  type TaxInvoiceDocument,
} from '../../src/shared/taxInvoice';
import { PERMISSION_KEYS, type Permission } from '../../src/shared/permissions';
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
const OWNER: Principal = {
  id: 1,
  name: 'Nimal Perera',
  username: 'nimal',
  role: 'owner',
  permissions: new Set<Permission>(PERMISSION_KEYS),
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

interface SeedOptions {
  readonly vatEnabled: boolean;
  readonly vatTin?: string;
  readonly branchCode?: string;
}

function seedWorld(db: Database.Database, options: SeedOptions): void {
  const insertUser = db.prepare(
    `INSERT INTO users (id, name, username, role, password_hash, pin_hash, recovery_code_hash, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'hash', ?, ?, 1, ?, ?)`,
  );
  insertUser.run(1, 'Nimal Perera', 'nimal', 'owner', pinHash('246810'), 'recovery-hash', NOW, NOW);
  insertUser.run(3, 'Kamala Silva', 'kamala', 'user', pinHash('135790'), null, NOW, NOW);
  const perm = db.prepare('INSERT INTO user_permissions (user_id, permission_key, discount_limit_percent) VALUES (?, ?, ?)');
  perm.run(3, 'sales.create', null);
  perm.run(3, 'day.manage', null);
  db.prepare(
    `INSERT INTO shop_settings (id, shop_name, address_line_1, address_line_2, telephone_1, email_1, receipt_footer,
       vat_enabled, vat_rate_bps, vat_price_mode, vat_tin, vat_branch_code, updated_at)
     VALUES (1, 'Perera Stores', '12 Temple Street', 'Kandy', '081 222 3344', 'shop@example.com', 'Thank you',
       ?, 1800, 'inclusive', ?, ?, ?)`,
  ).run(
    options.vatEnabled ? 1 : 0,
    options.vatTin ?? '123456789',
    options.branchCode ?? 'BR01',
    NOW,
  );
  db.prepare("INSERT INTO categories (id, name, created_at, updated_at) VALUES (1, 'Groceries', ?, ?)").run(NOW, NOW);
  db.prepare(
    `INSERT INTO products (id, name, receipt_name, barcode, category_id, unit, weighed, cost_cents, price_cents,
       vat_exempt, low_stock_level_thousandths, active, created_at, updated_at)
     VALUES (1, 'Samba Rice 5kg', 'Samba rice 5 kg', '4791001234567', 1, 'pcs', 0, 100000, 125000, 0, 0, 1, ?, ?)`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT INTO stock_movements (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
       goods_receipt_line_id, reason, user_id) VALUES (1, ?, 'opening', 10000, NULL, NULL, 'Opening stock', 1)`,
  ).run(NOW);
  db.prepare(
    `INSERT INTO business_days (id, business_date, opened_at, opened_by, opening_cash_cents, is_open)
     VALUES (1, '2026-12-16', ?, 1, 500000, 1)`,
  ).run(NOW);
}

interface World {
  readonly db: Database.Database;
  readonly billing: BillingService;
  readonly invoices: TaxInvoiceService;
  setClock(iso: string): void;
}

function createWorld(options: SeedOptions = { vatEnabled: true }): World {
  const db = createTestDatabase();
  openDbs.push(db);
  seedWorld(db, options);
  let current = Date.parse(NOW);
  const now = (): Date => new Date(current);
  return {
    db,
    billing: new BillingService(db, { now, hasher: createTestHasher(), generateCheckCode: () => '7Q4K' }),
    invoices: new TaxInvoiceService(db, { now }),
    setClock(iso: string) {
      current = Date.parse(iso);
    },
  };
}

async function sell(world: World, clientRequestId: string): Promise<number> {
  const sale = await world.billing.createSale(
    CASHIER,
    createSaleSchema.parse({
      clientRequestId,
      items: [{ productId: 1, quantityThousandths: 1000, itemDiscountCents: 0 }],
      billDiscountCents: 0,
      payments: [{ method: 'card', amountCents: 125_000 }],
    }),
  );
  return sale.saleId;
}

const PURCHASER = {
  tin: '987654321',
  name: 'Sunil Traders (Pvt) Ltd',
  address: '45 Peradeniya Road, Kandy',
  phone: '081 555 0101',
};

describe('tax invoice helpers', () => {
  it('builds the serial as YYMMM_QQQQ_XXXXX in Sri Lanka time', () => {
    expect(formatInvoiceSerial(new Date('2026-12-16T10:00:00.000Z'), 'BR01', 42)).toBe('26DEC_BR01_00042');
    // 2027-01-01 00:00 in Sri Lanka is still 2026-12-31 18:30 UTC.
    expect(formatInvoiceSerial(new Date('2026-12-31T18:30:00.000Z'), 'BR01', 1)).toBe('27JAN_BR01_00001');
  });

  it('prints invoice and supply dates as MM/DD/YYYY', () => {
    expect(formatInvoiceDate('2026-12-16T10:00:00.000Z')).toBe('12/16/2026');
  });

  it('validates the purchaser details: 9-digit TIN, a name and an address, phone optional', () => {
    expect(issueTaxInvoiceSchema.safeParse({ saleId: 1, purchaser: PURCHASER }).success).toBe(true);
    expect(
      issueTaxInvoiceSchema.safeParse({ saleId: 1, purchaser: { ...PURCHASER, tin: '98765432' } }).success,
    ).toBe(false);
    expect(
      issueTaxInvoiceSchema.safeParse({ saleId: 1, purchaser: { ...PURCHASER, tin: 'ABC654321' } }).success,
    ).toBe(false);
    expect(
      issueTaxInvoiceSchema.safeParse({ saleId: 1, purchaser: { ...PURCHASER, name: '' } }).success,
    ).toBe(false);
    expect(
      issueTaxInvoiceSchema.safeParse({ saleId: 1, purchaser: { ...PURCHASER, phone: '' } }).success,
    ).toBe(true);
    // Many buyers have no TIN, so an empty purchaser TIN is accepted.
    const withoutTin = issueTaxInvoiceSchema.parse({
      saleId: 1,
      purchaser: { ...PURCHASER, tin: '' },
    });
    expect(withoutTin.purchaser.tin).toBe('');
  });

  const document: TaxInvoiceDocument = {
    serial: '26DEC_BR01_00001',
    billNumber: 'B-000001',
    barcodeSvg: '<svg class="test-barcode"></svg>',
    invoiceDate: '12/16/2026',
    supplyDate: '12/16/2026',
    supplier: {
      name: 'Perera Stores',
      tin: '123456789',
      branchCode: 'BR01',
      addressLines: ['12 Temple Street', 'Kandy'],
      telephones: ['081 222 3344'],
    },
    purchaser: { ...PURCHASER, name: 'Sunil <Traders> & Co' },
    lines: [
      {
        description: 'Samba rice 5 kg',
        quantity: '1',
        unit: 'pcs',
        valueExcludingVatCents: 83_051,
        vatCents: 14_949,
        totalCents: 98_000,
      },
    ],
    valueExcludingVatCents: 83_051,
    vatCents: 14_949,
    totalCents: 98_000,
    vatRateBps: 1800,
  };

  it('renders the TAX INVOICE layout with TINs, serial, dates and totals, and escapes text', () => {
    const html = buildTaxInvoiceHtml(document);
    expect(html).toContain('TAX INVOICE');
    expect(html).toContain('26DEC_BR01_00001');
    expect(html).toContain('123456789');
    expect(html).toContain('987654321');
    expect(html).toContain('12/16/2026');
    expect(html).toContain('Samba rice 5 kg');
    expect(html).toContain('830.51');
    expect(html).toContain('149.49');
    expect(html).toContain('980.00');
    expect(html).toContain('Sunil &lt;Traders&gt; &amp; Co');
    expect(html).not.toContain('<Traders>');
    expect(html).toContain('Free POS software by');
    expect(html).toContain('<svg class="test-barcode"></svg>');
  });

  it('leaves out the purchaser TIN line when the buyer has no TIN', () => {
    const html = buildTaxInvoiceHtml({ ...document, purchaser: { ...document.purchaser, tin: '' } });
    expect(html).not.toContain('Purchaser TIN');
    expect(html).toContain('Sunil &lt;Traders&gt; &amp; Co');
  });

  it('draws the receipt barcode as an SVG and refuses empty or unprintable barcode text', () => {
    const svg = code128Svg('000482-7Q4K');
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('viewBox');
    expect(code128Svg('000482-7Q4K')).toBe(svg);
    expect(() => code128Svg('')).toThrow(RangeError);
    expect(() => code128Svg('bad\u0007text')).toThrow(RangeError);
  });
});

describe('issuing tax invoices', () => {
  it('stays blocked until the Owner confirms the invoice format, and only the Owner can confirm', async () => {
    const world = createWorld();
    const saleId = await sell(world, 'req-inv-1');
    await expectAppError(
      () => world.invoices.issue(CASHIER, issueTaxInvoiceSchema.parse({ saleId, purchaser: PURCHASER })),
      'NOT_ALLOWED',
    );
    await expectAppError(() => world.invoices.setFormatConfirmed(CASHIER, true), 'FORBIDDEN');

    world.invoices.setFormatConfirmed(OWNER, true);
    expect(world.invoices.formatStatus()).toMatchObject({ confirmed: true, confirmedByName: 'Nimal Perera' });
    expect(listActions(world.db)).toContain('tax_invoice.format_confirmed');
    world.invoices.setFormatConfirmed(OWNER, false);
    expect(world.invoices.formatStatus().confirmed).toBe(false);
  });

  it('issues a serial in order for each month and mirrors the sale totals', async () => {
    const world = createWorld();
    world.invoices.setFormatConfirmed(OWNER, true);
    const first = await sell(world, 'req-inv-a');
    const second = await sell(world, 'req-inv-b');

    const issued = world.invoices.issue(CASHIER, issueTaxInvoiceSchema.parse({ saleId: first, purchaser: PURCHASER }));
    expect(issued).toMatchObject({
      serial: '26DEC_BR01_00001',
      saleId: first,
      billNumber: 'B-000001',
      invoiceDate: '12/16/2026',
      supplyDate: '12/16/2026',
      totalCents: 125_000,
      valueExcludingVatCents: 105_932,
      vatCents: 19_068,
    });
    expect(issued.purchaser).toMatchObject({ tin: '987654321', name: PURCHASER.name });

    const next = world.invoices.issue(CASHIER, issueTaxInvoiceSchema.parse({ saleId: second, purchaser: PURCHASER }));
    expect(next.serial).toBe('26DEC_BR01_00002');

    world.setClock('2027-01-05T04:00:00.000Z');
    const third = await sell(world, 'req-inv-c');
    const newMonth = world.invoices.issue(CASHIER, issueTaxInvoiceSchema.parse({ saleId: third, purchaser: PURCHASER }));
    expect(newMonth.serial).toBe('27JAN_BR01_00001');
    expect(listActions(world.db)).toContain('tax_invoice.issued');
  });

  it('issues one invoice per sale and returns the same invoice when asked again', async () => {
    const world = createWorld();
    world.invoices.setFormatConfirmed(OWNER, true);
    const saleId = await sell(world, 'req-inv-once');
    const input = issueTaxInvoiceSchema.parse({ saleId, purchaser: PURCHASER });
    const first = world.invoices.issue(CASHIER, input);
    const second = world.invoices.issue(CASHIER, input);
    expect(second).toEqual(first);
    expect(world.db.prepare('SELECT COUNT(*) AS count FROM tax_invoices').get()).toEqual({ count: 1 });
    expect(world.invoices.getForSale(saleId)?.serial).toBe('26DEC_BR01_00001');
  });

  it('refuses sales made without VAT and shops whose VAT details are not complete', async () => {
    const noVat = createWorld({ vatEnabled: false });
    const saleNoVat = await sell(noVat, 'req-no-vat');
    noVat.db.prepare("UPDATE shop_settings SET vat_enabled = 1 WHERE id = 1").run();
    noVat.invoices.setFormatConfirmed(OWNER, true);
    await expectAppError(
      () => noVat.invoices.issue(CASHIER, issueTaxInvoiceSchema.parse({ saleId: saleNoVat, purchaser: PURCHASER })),
      'NOT_ALLOWED',
    );

    const badBranch = createWorld({ vatEnabled: true, branchCode: 'BRANCH-2' });
    badBranch.invoices.setFormatConfirmed(OWNER, true);
    const saleBadBranch = await sell(badBranch, 'req-bad-branch');
    await expectAppError(
      () => badBranch.invoices.issue(CASHIER, issueTaxInvoiceSchema.parse({ saleId: saleBadBranch, purchaser: PURCHASER })),
      'NOT_ALLOWED',
    );

    const noTin = createWorld({ vatEnabled: true, vatTin: '' });
    noTin.invoices.setFormatConfirmed(OWNER, true);
    const saleNoTin = await sell(noTin, 'req-no-tin');
    await expectAppError(
      () => noTin.invoices.issue(CASHIER, issueTaxInvoiceSchema.parse({ saleId: saleNoTin, purchaser: PURCHASER })),
      'NOT_ALLOWED',
    );
  });

  it('refuses an unknown sale, and an invoice table row can never be changed or deleted', async () => {
    const world = createWorld();
    world.invoices.setFormatConfirmed(OWNER, true);
    await expectAppError(
      () => world.invoices.issue(CASHIER, issueTaxInvoiceSchema.parse({ saleId: 999, purchaser: PURCHASER })),
      'NOT_FOUND',
    );
    const saleId = await sell(world, 'req-immutable');
    world.invoices.issue(CASHIER, issueTaxInvoiceSchema.parse({ saleId, purchaser: PURCHASER }));
    expect(() => world.db.prepare('UPDATE tax_invoices SET total_cents = 1').run()).toThrow(/cannot be changed/);
    expect(() => world.db.prepare('DELETE FROM tax_invoices').run()).toThrow(/cannot be deleted/);
  });

  it('issues an invoice for a buyer without a TIN', async () => {
    const world = createWorld();
    world.invoices.setFormatConfirmed(OWNER, true);
    const saleId = await sell(world, 'req-no-buyer-tin');
    const issued = world.invoices.issue(
      CASHIER,
      issueTaxInvoiceSchema.parse({ saleId, purchaser: { ...PURCHASER, tin: '' } }),
    );
    expect(issued.purchaser.tin).toBe('');
    expect(issued.serial).toBe('26DEC_BR01_00001');
    expect(world.invoices.renderHtml(issued.invoiceId)).not.toContain('Purchaser TIN');
  });

  it('builds the printable document from the stored invoice', async () => {
    const world = createWorld();
    world.invoices.setFormatConfirmed(OWNER, true);
    const saleId = await sell(world, 'req-doc');
    const issued = world.invoices.issue(CASHIER, issueTaxInvoiceSchema.parse({ saleId, purchaser: PURCHASER }));
    const html = world.invoices.renderHtml(issued.invoiceId);
    expect(html).toContain(issued.serial);
    expect(html).toContain('Perera Stores');
    expect(html).toContain('Samba Rice 5kg');
    expect(html).toContain('<svg');
  });
});

function listActions(db: Database.Database): string[] {
  return (db.prepare('SELECT action FROM audit_log ORDER BY id').all() as { action: string }[]).map(
    (row) => row.action,
  );
}
