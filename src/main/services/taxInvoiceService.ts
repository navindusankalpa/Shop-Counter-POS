import type Database from 'better-sqlite3';
import type { Principal } from '../../shared/auth';
import { formatQuantity } from '../../shared/money';
import {
  BRANCH_CODE_PATTERN,
  type TaxInvoiceFormatStatus,
  type TaxInvoiceView,
  TIN_PATTERN,
  buildTaxInvoiceHtml,
  formatInvoiceDate,
  formatInvoiceSerial,
  invoicePeriod,
  type IssueTaxInvoiceData,
  type TaxInvoiceDocument,
} from '../../shared/taxInvoice';
import { AppError } from '../errors';
import { code128Svg } from '../printing/barcodeSvg';
import { writeAudit } from './audit';

export interface TaxInvoiceServiceOptions {
  readonly now?: () => Date;
}

interface InvoiceRow {
  readonly id: number;
  readonly sale_id: number;
  readonly serial: string;
  readonly supplier_tin: string;
  readonly supply_date: string;
  readonly issued_at: string;
  readonly purchaser_tin: string;
  readonly purchaser_name: string;
  readonly purchaser_address: string;
  readonly purchaser_phone: string;
  readonly vat_rate_bps: number;
  readonly value_excluding_vat_cents: number;
  readonly vat_cents: number;
  readonly total_cents: number;
}

interface SaleRow {
  readonly id: number;
  readonly bill_number: string;
  readonly check_code: string;
  readonly sold_at: string;
  readonly vat_enabled: number;
  readonly vat_rate_bps: number;
  readonly vat_tin: string;
  readonly vat_branch_code: string;
  readonly shop_snapshot: string;
  readonly value_excluding_vat_cents: number;
  readonly vat_cents: number;
  readonly total_cents: number;
}

export class TaxInvoiceService {
  private readonly db: Database.Database;
  private readonly now: () => Date;

  constructor(db: Database.Database, options: TaxInvoiceServiceOptions = {}) {
    this.db = db;
    this.now = options.now ?? (() => new Date());
  }

  private runTransaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.inTransaction) {
        this.db.exec('ROLLBACK');
      }
      throw error;
    }
  }

  formatStatus(): TaxInvoiceFormatStatus {
    const row = this.db
      .prepare(
        `SELECT s.tax_invoice_confirmed_at AS confirmed_at, u.name AS confirmed_by_name
         FROM shop_settings s
         LEFT JOIN users u ON u.id = s.tax_invoice_confirmed_by
         WHERE s.id = 1`,
      )
      .get() as { confirmed_at: string | null; confirmed_by_name: string | null } | undefined;
    return {
      confirmed: row?.confirmed_at !== null && row?.confirmed_at !== undefined,
      confirmedAt: row?.confirmed_at ?? null,
      confirmedByName: row?.confirmed_by_name ?? null,
    };
  }

  /** Only the Owner can confirm that the invoice format has been checked by the accountant. */
  setFormatConfirmed(actor: Principal, confirmed: boolean): TaxInvoiceFormatStatus {
    if (actor.role !== 'owner') {
      throw new AppError('FORBIDDEN', 'Only the Owner can confirm the tax invoice format.');
    }
    const nowIso = this.now().toISOString();
    this.db
      .prepare(
        `UPDATE shop_settings
         SET tax_invoice_confirmed_at = ?, tax_invoice_confirmed_by = ?
         WHERE id = 1`,
      )
      .run(confirmed ? nowIso : null, confirmed ? actor.id : null);
    writeAudit(this.db, nowIso, actor.id, 'tax_invoice.format_confirmed', { confirmed });
    return this.formatStatus();
  }

  issue(actor: Principal, input: IssueTaxInvoiceData): TaxInvoiceView {
    return this.runTransaction(() => {
      const existing = this.db
        .prepare('SELECT * FROM tax_invoices WHERE sale_id = ?')
        .get(input.saleId) as InvoiceRow | undefined;
      if (existing) {
        return this.viewOf(existing);
      }
      if (!this.formatStatus().confirmed) {
        throw new AppError(
          'NOT_ALLOWED',
          'The Owner must confirm the tax invoice format in Settings before invoices can be issued.',
        );
      }

      const shop = this.db
        .prepare('SELECT vat_enabled, vat_tin, vat_branch_code FROM shop_settings WHERE id = 1')
        .get() as { vat_enabled: number; vat_tin: string; vat_branch_code: string } | undefined;
      if (!shop || shop.vat_enabled !== 1) {
        throw new AppError('NOT_ALLOWED', 'Turn on VAT in Settings before issuing tax invoices.');
      }
      if (!TIN_PATTERN.test(shop.vat_tin)) {
        throw new AppError('NOT_ALLOWED', 'Enter the shop 9-digit VAT TIN in Settings first.');
      }
      if (!BRANCH_CODE_PATTERN.test(shop.vat_branch_code)) {
        throw new AppError(
          'NOT_ALLOWED',
          'The branch code must be exactly 4 capital letters or digits in VAT settings, for the invoice serial.',
        );
      }

      const sale = this.db.prepare('SELECT * FROM sales WHERE id = ?').get(input.saleId) as SaleRow | undefined;
      if (!sale) {
        throw new AppError('NOT_FOUND', 'The sale could not be found.');
      }
      if (sale.vat_enabled !== 1) {
        throw new AppError('NOT_ALLOWED', 'This sale was made without VAT, so it cannot have a tax invoice.');
      }

      const nowDate = this.now();
      const nowIso = nowDate.toISOString();
      const counter = this.db
        .prepare(
          `INSERT INTO invoice_counters (period, branch_code, value) VALUES (?, ?, 1)
           ON CONFLICT (period, branch_code) DO UPDATE SET value = value + 1
           RETURNING value`,
        )
        .get(invoicePeriod(nowDate), shop.vat_branch_code) as { value: number };
      const serial = formatInvoiceSerial(nowDate, shop.vat_branch_code, counter.value);

      const inserted = this.db
        .prepare(
          `INSERT INTO tax_invoices
            (sale_id, serial, supplier_tin, supplier_branch_code, purchaser_tin, purchaser_name,
             purchaser_address, purchaser_phone, supply_date, issued_at, issued_by, vat_rate_bps,
             value_excluding_vat_cents, vat_cents, total_cents)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sale.id,
          serial,
          sale.vat_tin,
          sale.vat_branch_code,
          input.purchaser.tin,
          input.purchaser.name,
          input.purchaser.address,
          input.purchaser.phone,
          sale.sold_at,
          nowIso,
          actor.id,
          sale.vat_rate_bps,
          sale.value_excluding_vat_cents,
          sale.vat_cents,
          sale.total_cents,
        );
      const invoiceId = Number(inserted.lastInsertRowid);
      writeAudit(this.db, nowIso, actor.id, 'tax_invoice.issued', {
        invoiceId,
        serial,
        saleId: sale.id,
        billNumber: sale.bill_number,
        totalCents: sale.total_cents,
      });
      return this.viewOf(this.rowById(invoiceId));
    });
  }

  getForSale(saleId: number): TaxInvoiceView | null {
    const row = this.db.prepare('SELECT * FROM tax_invoices WHERE sale_id = ?').get(saleId) as
      | InvoiceRow
      | undefined;
    return row ? this.viewOf(row) : null;
  }

  recordPrinted(actor: Principal, invoiceId: number): void {
    writeAudit(this.db, this.now().toISOString(), actor.id, 'tax_invoice.printed', { invoiceId });
  }

  renderHtml(invoiceId: number): string {
    const invoice = this.db.prepare('SELECT * FROM tax_invoices WHERE id = ?').get(invoiceId) as
      | InvoiceRow
      | undefined;
    if (!invoice) {
      throw new AppError('NOT_FOUND', 'The tax invoice could not be found.');
    }
    const sale = this.db.prepare('SELECT * FROM sales WHERE id = ?').get(invoice.sale_id) as SaleRow;
    const snapshot = JSON.parse(sale.shop_snapshot) as {
      shopName?: string;
      addressLines?: string[];
      telephones?: string[];
    };
    const lines = this.db
      .prepare(
        `SELECT product_name, quantity_thousandths, unit, value_excluding_vat_cents, vat_cents, total_cents
         FROM sale_lines WHERE sale_id = ? ORDER BY line_number`,
      )
      .all(sale.id) as {
      product_name: string;
      quantity_thousandths: number;
      unit: string;
      value_excluding_vat_cents: number;
      vat_cents: number;
      total_cents: number;
    }[];
    const billDigits = sale.bill_number.replace(/^B-/, '');
    const document: TaxInvoiceDocument = {
      serial: invoice.serial,
      billNumber: sale.bill_number,
      // Same barcode as the receipt: bill digits, hyphen, check code.
      barcodeSvg: code128Svg(`${billDigits}-${sale.check_code}`),
      invoiceDate: formatInvoiceDate(invoice.issued_at),
      supplyDate: formatInvoiceDate(invoice.supply_date),
      supplier: {
        name: snapshot.shopName ?? '',
        tin: invoice.supplier_tin,
        branchCode: sale.vat_branch_code,
        addressLines: snapshot.addressLines ?? [],
        telephones: snapshot.telephones ?? [],
      },
      purchaser: {
        tin: invoice.purchaser_tin,
        name: invoice.purchaser_name,
        address: invoice.purchaser_address,
        phone: invoice.purchaser_phone,
      },
      lines: lines.map((line) => ({
        description: line.product_name,
        quantity: formatQuantity(line.quantity_thousandths),
        unit: line.unit,
        valueExcludingVatCents: line.value_excluding_vat_cents,
        vatCents: line.vat_cents,
        totalCents: line.total_cents,
      })),
      valueExcludingVatCents: invoice.value_excluding_vat_cents,
      vatCents: invoice.vat_cents,
      totalCents: invoice.total_cents,
      vatRateBps: invoice.vat_rate_bps,
    };
    return buildTaxInvoiceHtml(document);
  }

  private rowById(id: number): InvoiceRow {
    return this.db.prepare('SELECT * FROM tax_invoices WHERE id = ?').get(id) as InvoiceRow;
  }

  private viewOf(row: InvoiceRow): TaxInvoiceView {
    const sale = this.db.prepare('SELECT bill_number FROM sales WHERE id = ?').get(row.sale_id) as {
      bill_number: string;
    };
    return {
      invoiceId: row.id,
      serial: row.serial,
      saleId: row.sale_id,
      billNumber: sale.bill_number,
      invoiceDate: formatInvoiceDate(row.issued_at),
      supplyDate: formatInvoiceDate(row.supply_date),
      purchaser: {
        tin: row.purchaser_tin,
        name: row.purchaser_name,
        address: row.purchaser_address,
        phone: row.purchaser_phone,
      },
      valueExcludingVatCents: row.value_excluding_vat_cents,
      vatCents: row.vat_cents,
      totalCents: row.total_cents,
      vatRateBps: row.vat_rate_bps,
    };
  }
}

