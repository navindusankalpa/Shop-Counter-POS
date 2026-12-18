import type Database from 'better-sqlite3';
import type { Principal } from '../../shared/auth';
import { formatQuantity } from '../../shared/money';
import {
  createReturnSchema,
  cumulativeRefund,
  parseSaleLookup,
  type CreateReturnData,
  type FindSaleData,
  type ReturnResult,
  type ReturnSummary,
  type SaleForReturn,
  type SaleForReturnLine,
} from '../../shared/returns';
import { AppError } from '../errors';
import { writeAudit } from './audit';

export interface ReturnServiceOptions {
  readonly now?: () => Date;
}

interface SaleRow {
  readonly id: number;
  readonly bill_number: string;
  readonly check_code: string;
  readonly sold_at: string;
  readonly cashier_name: string;
  readonly vat_enabled: number;
  readonly vat_rate_bps: number;
  readonly total_cents: number;
}

interface SaleLineRow {
  readonly id: number;
  readonly sale_id: number;
  readonly product_id: number;
  readonly product_name: string;
  readonly receipt_name: string;
  readonly unit: string;
  readonly weighed: number;
  readonly quantity_thousandths: number;
  readonly paid_unit_price_cents: number;
  readonly total_cents: number;
  readonly vat_cents: number;
}

interface ReturnRow {
  readonly id: number;
  readonly return_number: string;
  readonly client_request_id: string;
  readonly sale_id: number;
  readonly created_at: string;
  readonly processed_by_name: string;
  readonly reason: string;
  readonly cancels_sale: number;
  readonly refund_cents: number;
  readonly refund_vat_cents: number;
  readonly refund_value_excluding_vat_cents: number;
}

export class ReturnService {
  private readonly db: Database.Database;
  private readonly now: () => Date;

  constructor(db: Database.Database, options: ReturnServiceOptions = {}) {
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

  findSale(actor: Principal, input: FindSaleData): SaleForReturn {
    const lookup = parseSaleLookup(input.query);
    if (!lookup) {
      throw new AppError('INVALID_INPUT', 'Scan the receipt barcode or type the bill number, for example B-000482.');
    }
    const row = this.db.prepare('SELECT * FROM sales WHERE bill_number = ?').get(lookup.billNumber) as
      | SaleRow
      | undefined;
    if (!row) {
      throw new AppError('NOT_FOUND', `No sale was found for ${lookup.billNumber}.`);
    }
    const codeChecked = lookup.kind === 'receipt' && !input.manual;
    if (codeChecked && row.check_code !== lookup.checkCode) {
      throw new AppError(
        'NOT_FOUND',
        'The receipt barcode does not match this bill. Check the paper bill, or search by bill number.',
      );
    }
    if (!codeChecked) {
      writeAudit(this.db, this.now().toISOString(), actor.id, 'sale.manual_lookup', {
        saleId: row.id,
        billNumber: row.bill_number,
      });
    }
    return this.buildSaleView(row, codeChecked);
  }

  getSaleForReturn(saleId: number): SaleForReturn {
    const row = this.db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId) as SaleRow | undefined;
    if (!row) {
      throw new AppError('NOT_FOUND', 'The sale could not be found.');
    }
    return this.buildSaleView(row, true);
  }

  getReturn(returnId: number): ReturnResult | null {
    const row = this.db.prepare('SELECT * FROM returns WHERE id = ?').get(returnId) as ReturnRow | undefined;
    return row ? this.buildReturnResult(row) : null;
  }

  listReturnsForSale(saleId: number): ReturnSummary[] {
    const rows = this.db
      .prepare('SELECT * FROM returns WHERE sale_id = ? ORDER BY id ASC')
      .all(saleId) as ReturnRow[];
    return rows.map((row) => ({
      returnId: row.id,
      returnNumber: row.return_number,
      billNumber: this.billNumberFor(row.sale_id),
      createdAt: row.created_at,
      refundCents: row.refund_cents,
      processedByName: row.processed_by_name,
    }));
  }

  createReturn(actor: Principal, input: CreateReturnData): ReturnResult {
    const parsed = createReturnSchema.safeParse(input);
    if (!parsed.success) {
      throw new AppError('INVALID_INPUT', parsed.error.issues[0]?.message ?? 'The return is not valid.');
    }
    const data = parsed.data;

    return this.runTransaction(() => {
      const existing = this.db
        .prepare('SELECT * FROM returns WHERE client_request_id = ?')
        .get(data.clientRequestId) as ReturnRow | undefined;
      if (existing) {
        return this.buildReturnResult(existing);
      }

      const open = this.db.prepare('SELECT id FROM business_days WHERE is_open = 1').get() as
        | { id: number }
        | undefined;
      if (!open) {
        throw new AppError('DAY_NOT_OPEN', 'Open the business day before recording a return.');
      }

      const sale = this.db.prepare('SELECT * FROM sales WHERE id = ?').get(data.saleId) as SaleRow | undefined;
      if (!sale) {
        throw new AppError('NOT_FOUND', 'The sale could not be found.');
      }

      const allLines = this.saleLineRows(sale.id);
      const returnedBefore = this.returnedQuantities(sale.id);
      const refundedBefore = this.refundedAmounts(sale.id);
      const returnedAfter = new Map<number, number>(returnedBefore);

      const planned = data.lines.map((request) => {
        const line = allLines.find((candidate) => candidate.id === request.saleLineId);
        if (!line) {
          throw new AppError('NOT_FOUND', 'One of the items is not part of this sale.');
        }
        const alreadyReturned = returnedBefore.get(line.id) ?? 0;
        const remaining = line.quantity_thousandths - alreadyReturned;
        if (remaining <= 0) {
          throw new AppError('NOT_ALLOWED', `${line.product_name} has already been fully returned.`);
        }
        if (request.quantityThousandths > remaining) {
          throw new AppError(
            'NOT_ALLOWED',
            `Only ${formatQuantity(remaining)} can be returned for ${line.product_name}.`,
          );
        }
        const nowReturned = alreadyReturned + request.quantityThousandths;
        returnedAfter.set(line.id, nowReturned);
        const refundedSoFar = refundedBefore.get(line.id)?.total ?? 0;
        const refundedVatSoFar = refundedBefore.get(line.id)?.vat ?? 0;
        const refundCents = cumulativeRefund({
          lineTotalCents: line.total_cents,
          soldQuantityThousandths: line.quantity_thousandths,
          returnedAfterThousandths: nowReturned,
          refundedSoFarCents: refundedSoFar,
        });
        const refundVatCents = cumulativeRefund({
          lineTotalCents: line.vat_cents,
          soldQuantityThousandths: line.quantity_thousandths,
          returnedAfterThousandths: nowReturned,
          refundedSoFarCents: refundedVatSoFar,
        });
        return { line, request, refundCents, refundVatCents };
      });

      const cancelsSale = allLines.every(
        (line) => (returnedAfter.get(line.id) ?? 0) >= line.quantity_thousandths,
      );
      if (cancelsSale && !actor.permissions.has('sales.cancel')) {
        throw new AppError(
          'FORBIDDEN',
          'Returning every item on a bill cancels the sale. Only someone allowed to cancel sales can do that.',
        );
      }

      const refundCents = planned.reduce((sum, item) => sum + item.refundCents, 0);
      const refundVatCents = planned.reduce((sum, item) => sum + item.refundVatCents, 0);
      if (refundCents <= 0) {
        throw new AppError('INVALID_INPUT', 'There is nothing to refund for these items.');
      }

      const counter = this.db
        .prepare("UPDATE counters SET value = value + 1 WHERE name = 'return' RETURNING value")
        .get() as { value: number };
      const returnNumber = `R-${String(counter.value).padStart(6, '0')}`;
      const nowIso = this.now().toISOString();
      const reason = data.reason.trim();

      const inserted = this.db
        .prepare(
          `INSERT INTO returns
            (return_number, client_request_id, sale_id, business_day_id, created_at, created_by,
             processed_by_name, reason, cancels_sale, refund_cents, refund_vat_cents,
             refund_value_excluding_vat_cents)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          returnNumber,
          data.clientRequestId,
          sale.id,
          open.id,
          nowIso,
          actor.id,
          actor.name,
          reason,
          cancelsSale ? 1 : 0,
          refundCents,
          refundVatCents,
          refundCents - refundVatCents,
        );
      const returnId = Number(inserted.lastInsertRowid);

      const insertLine = this.db.prepare(
        `INSERT INTO return_lines
          (return_id, sale_line_id, product_id, quantity_thousandths, refund_cents, refund_vat_cents, restock)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertMovement = this.db.prepare(
        `INSERT INTO stock_movements
          (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
           goods_receipt_line_id, reason, user_id)
         VALUES (?, ?, 'return', ?, NULL, NULL, ?, ?)`,
      );
      for (const item of planned) {
        insertLine.run(
          returnId,
          item.line.id,
          item.line.product_id,
          item.request.quantityThousandths,
          item.refundCents,
          item.refundVatCents,
          item.request.restock ? 1 : 0,
        );
        if (item.request.restock) {
          insertMovement.run(
            item.line.product_id,
            nowIso,
            item.request.quantityThousandths,
            `Return ${returnNumber} from ${sale.bill_number}`,
            actor.id,
          );
        }
      }

      writeAudit(this.db, nowIso, actor.id, 'return.created', {
        returnId,
        returnNumber,
        saleId: sale.id,
        billNumber: sale.bill_number,
        refundCents,
        cancelsSale,
        lineCount: planned.length,
        restockedLines: planned.filter((item) => item.request.restock).length,
      });
      if (cancelsSale) {
        writeAudit(this.db, nowIso, actor.id, 'sale.cancelled', {
          saleId: sale.id,
          billNumber: sale.bill_number,
          refundCents,
        });
      }
      return this.buildReturnResult(this.returnRow(returnId));
    });
  }

  private returnRow(id: number): ReturnRow {
    return this.db.prepare('SELECT * FROM returns WHERE id = ?').get(id) as ReturnRow;
  }

  private billNumberFor(saleId: number): string {
    const row = this.db.prepare('SELECT bill_number FROM sales WHERE id = ?').get(saleId) as
      | { bill_number: string }
      | undefined;
    return row?.bill_number ?? '';
  }

  private saleLineRows(saleId: number): SaleLineRow[] {
    return this.db
      .prepare('SELECT * FROM sale_lines WHERE sale_id = ? ORDER BY line_number ASC')
      .all(saleId) as SaleLineRow[];
  }

  private returnedQuantities(saleId: number): Map<number, number> {
    const rows = this.db
      .prepare(
        `SELECT rl.sale_line_id AS line_id, SUM(rl.quantity_thousandths) AS quantity
         FROM return_lines rl
         JOIN sale_lines sl ON sl.id = rl.sale_line_id
         WHERE sl.sale_id = ?
         GROUP BY rl.sale_line_id`,
      )
      .all(saleId) as { line_id: number; quantity: number }[];
    return new Map(rows.map((row) => [row.line_id, row.quantity]));
  }

  private refundedAmounts(saleId: number): Map<number, { total: number; vat: number }> {
    const rows = this.db
      .prepare(
        `SELECT rl.sale_line_id AS line_id, SUM(rl.refund_cents) AS total, SUM(rl.refund_vat_cents) AS vat
         FROM return_lines rl
         JOIN sale_lines sl ON sl.id = rl.sale_line_id
         WHERE sl.sale_id = ?
         GROUP BY rl.sale_line_id`,
      )
      .all(saleId) as { line_id: number; total: number; vat: number }[];
    return new Map(rows.map((row) => [row.line_id, { total: row.total, vat: row.vat }]));
  }

  private buildSaleView(row: SaleRow, codeChecked: boolean): SaleForReturn {
    const lines = this.saleLineRows(row.id);
    const returned = this.returnedQuantities(row.id);
    const refunded = this.refundedAmounts(row.id);
    const viewLines: SaleForReturnLine[] = lines.map((line) => {
      const returnedQuantity = returned.get(line.id) ?? 0;
      return {
        saleLineId: line.id,
        productId: line.product_id,
        productName: line.product_name,
        receiptName: line.receipt_name,
        unit: line.unit,
        weighed: line.weighed === 1,
        soldQuantityThousandths: line.quantity_thousandths,
        returnedQuantityThousandths: returnedQuantity,
        remainingQuantityThousandths: line.quantity_thousandths - returnedQuantity,
        paidUnitPriceCents: line.paid_unit_price_cents,
        lineTotalCents: line.total_cents,
        refundedCents: refunded.get(line.id)?.total ?? 0,
      };
    });
    const invoice = this.db.prepare('SELECT serial FROM tax_invoices WHERE sale_id = ?').get(row.id) as
      | { serial: string }
      | undefined;
    const refundedCents = viewLines.reduce((sum, line) => sum + line.refundedCents, 0);
    return {
      saleId: row.id,
      billNumber: row.bill_number,
      checkCode: row.check_code,
      soldAt: row.sold_at,
      cashierName: row.cashier_name,
      vatEnabled: row.vat_enabled === 1,
      vatRateBps: row.vat_rate_bps,
      totalCents: row.total_cents,
      refundedCents,
      fullyReturned: viewLines.every((line) => line.remainingQuantityThousandths <= 0),
      codeChecked,
      taxInvoiceSerial: invoice?.serial ?? null,
      lines: viewLines,
    };
  }

  private buildReturnResult(row: ReturnRow): ReturnResult {
    const lines = this.db
      .prepare(
        `SELECT rl.quantity_thousandths, rl.refund_cents, rl.restock, sl.product_name
         FROM return_lines rl
         JOIN sale_lines sl ON sl.id = rl.sale_line_id
         WHERE rl.return_id = ?
         ORDER BY rl.id ASC`,
      )
      .all(row.id) as {
      quantity_thousandths: number;
      refund_cents: number;
      restock: number;
      product_name: string;
    }[];
    return {
      returnId: row.id,
      returnNumber: row.return_number,
      saleId: row.sale_id,
      billNumber: this.billNumberFor(row.sale_id),
      createdAt: row.created_at,
      reason: row.reason,
      processedByName: row.processed_by_name,
      cancelsSale: row.cancels_sale === 1,
      refundCents: row.refund_cents,
      refundVatCents: row.refund_vat_cents,
      refundValueExcludingVatCents: row.refund_value_excluding_vat_cents,
      lines: lines.map((line) => ({
        productName: line.product_name,
        quantityThousandths: line.quantity_thousandths,
        refundCents: line.refund_cents,
        restock: line.restock === 1,
      })),
    };
  }
}
