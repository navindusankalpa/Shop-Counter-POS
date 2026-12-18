import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { roundHalfUpRatio } from '../../shared/money';
import {
  colomboDate,
  colomboHour,
  monthRange,
  rupees,
  utcRangeOf,
  weekRange,
  type CsvCell,
  type DateRange,
} from '../../shared/reports';
import {
  cashierTable,
  closedDaysTable,
  countsTable,
  dayTable,
  hourTable,
  productsTable,
  returnersTable,
  stockTable,
  summaryTable,
  tableToCsv,
  vatTable,
  type ReportPage,
  type ReportTable,
} from '../../shared/reportTables';
import type { ReportService } from './reportService';

export type ReportKind = 'daily' | 'weekly' | 'monthly' | 'products' | 'vat' | 'stock';

export interface ReportSelection {
  readonly kind: ReportKind;
  /** A calendar date for daily and weekly, YYYY-MM for monthly, and a range for the rest. */
  readonly date: string;
  readonly to?: string | undefined;
}

interface SaleRow {
  readonly id: number;
  readonly bill_number: string;
  readonly sold_at: string;
  readonly cashier_name: string;
  readonly vat_enabled: number;
  readonly vat_rate_bps: number;
  readonly gross_cents: number;
  readonly discount_total_cents: number;
  readonly vat_cents: number;
  readonly value_excluding_vat_cents: number;
  readonly total_cents: number;
  readonly cancelled: number;
}

/** One row of the data dictionary: what a column in an exported file means. */
export interface DictionaryEntry {
  readonly table: string;
  readonly column: string;
  readonly description: string;
}

const COLOMBO_DATE_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Sri Lanka local time as YYYY-MM-DD HH:mm:ss, which Power BI reads as a local date-time. */
export function colomboDateTime(iso: string): string {
  const parts = COLOMBO_DATE_TIME.formatToParts(new Date(iso));
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

function bills(status: number): string {
  return status === 1 ? 'cancelled_by_return' : 'completed';
}

function costRupees(unitCostCents: number, quantityThousandths: number): number {
  return rupees(roundHalfUpRatio(BigInt(unitCostCents) * BigInt(quantityThousandths), 1000n));
}

/**
 * Data dictionary for the Power BI files. Every column written by powerBiTables is listed here,
 * and a test keeps the two in step.
 */
export const DATA_DICTIONARY: readonly DictionaryEntry[] = [
  { table: 'sales', column: 'sale_id', description: 'Internal id of the bill.' },
  { table: 'sales', column: 'bill_number', description: 'Bill number printed on the receipt, for example B-000482.' },
  { table: 'sales', column: 'status', description: 'completed, or cancelled_by_return when a return took back everything on the bill. Cancelled bills are left out of sales totals.' },
  { table: 'sales', column: 'sold_at_utc', description: 'Date and time of the sale in UTC (ISO 8601).' },
  { table: 'sales', column: 'sold_at_colombo', description: 'Date and time of the sale in Sri Lanka time.' },
  { table: 'sales', column: 'business_date', description: 'Sri Lanka calendar date of the sale.' },
  { table: 'sales', column: 'hour', description: 'Hour of the sale in Sri Lanka time (0 to 23).' },
  { table: 'sales', column: 'cashier_name', description: 'Name of the person who made the sale.' },
  { table: 'sales', column: 'vat_enabled', description: 'true when VAT applied to the bill.' },
  { table: 'sales', column: 'vat_rate_percent', description: 'VAT rate on the bill, in percent.' },
  { table: 'sales', column: 'gross_cents', description: 'Total before discounts, in cents.' },
  { table: 'sales', column: 'gross_rs', description: 'Total before discounts, in rupees.' },
  { table: 'sales', column: 'discount_cents', description: 'Item and bill discounts, in cents.' },
  { table: 'sales', column: 'discount_rs', description: 'Item and bill discounts, in rupees.' },
  { table: 'sales', column: 'vat_cents', description: 'VAT included in the bill, in cents.' },
  { table: 'sales', column: 'vat_rs', description: 'VAT included in the bill, in rupees.' },
  { table: 'sales', column: 'value_excl_vat_cents', description: 'Bill value excluding VAT, in cents.' },
  { table: 'sales', column: 'value_excl_vat_rs', description: 'Bill value excluding VAT, in rupees.' },
  { table: 'sales', column: 'total_cents', description: 'Amount the customer paid, including VAT, in cents.' },
  { table: 'sales', column: 'total_rs', description: 'Amount the customer paid, including VAT, in rupees.' },
  { table: 'sales', column: 'cash_paid_cents', description: 'Cash taken for the bill, in cents.' },
  { table: 'sales', column: 'cash_paid_rs', description: 'Cash taken for the bill, in rupees.' },
  { table: 'sales', column: 'card_paid_cents', description: 'Card payments for the bill, in cents.' },
  { table: 'sales', column: 'card_paid_rs', description: 'Card payments for the bill, in rupees.' },
  { table: 'sales', column: 'change_cents', description: 'Change given on the bill, in cents.' },
  { table: 'sales', column: 'change_rs', description: 'Change given on the bill, in rupees.' },

  { table: 'sale_lines', column: 'sale_id', description: 'Bill the line belongs to (links to sales.sale_id).' },
  { table: 'sale_lines', column: 'bill_number', description: 'Bill number of the line.' },
  { table: 'sale_lines', column: 'status', description: 'Status of the bill: completed or cancelled_by_return.' },
  { table: 'sale_lines', column: 'business_date', description: 'Sri Lanka calendar date of the sale.' },
  { table: 'sale_lines', column: 'line_no', description: 'Position of the line on the bill.' },
  { table: 'sale_lines', column: 'product_id', description: 'Product id (links to products.product_id).' },
  { table: 'sale_lines', column: 'product_name', description: 'Product name at the time of the sale.' },
  { table: 'sale_lines', column: 'unit', description: 'Unit of measure, for example pcs or kg.' },
  { table: 'sale_lines', column: 'quantity', description: 'Quantity sold, in units (up to 3 decimals for weighed items).' },
  { table: 'sale_lines', column: 'list_price_rs', description: 'List price per unit in rupees.' },
  { table: 'sale_lines', column: 'paid_unit_price_rs', description: 'Price per unit after the item discount, in rupees.' },
  { table: 'sale_lines', column: 'line_total_cents', description: 'Amount paid for the line including VAT, in cents.' },
  { table: 'sale_lines', column: 'line_total_rs', description: 'Amount paid for the line including VAT, in rupees.' },
  { table: 'sale_lines', column: 'value_excl_vat_rs', description: 'Line value excluding VAT, in rupees.' },
  { table: 'sale_lines', column: 'vat_rs', description: 'VAT on the line, in rupees.' },
  { table: 'sale_lines', column: 'vat_exempt', description: 'true when the product is VAT exempt.' },
  { table: 'sale_lines', column: 'unit_cost_rs', description: 'Cost per unit at the time of the sale, in rupees (cost.view only).' },
  { table: 'sale_lines', column: 'cost_of_goods_rs', description: 'Cost of the quantity sold, in rupees (cost.view only).' },

  { table: 'payments', column: 'sale_id', description: 'Bill the payment belongs to.' },
  { table: 'payments', column: 'bill_number', description: 'Bill number of the payment.' },
  { table: 'payments', column: 'business_date', description: 'Sri Lanka calendar date of the sale.' },
  { table: 'payments', column: 'method', description: 'cash or card.' },
  { table: 'payments', column: 'amount_cents', description: 'Amount counted against the bill, in cents.' },
  { table: 'payments', column: 'amount_rs', description: 'Amount counted against the bill, in rupees.' },
  { table: 'payments', column: 'tendered_rs', description: 'Cash handed over, in rupees (blank for card).' },
  { table: 'payments', column: 'change_rs', description: 'Change given on this payment, in rupees.' },

  { table: 'returns', column: 'return_id', description: 'Internal id of the return.' },
  { table: 'returns', column: 'return_number', description: 'Return number printed on the return slip, for example R-000001.' },
  { table: 'returns', column: 'bill_number', description: 'Bill the items came from.' },
  { table: 'returns', column: 'bill_status', description: 'completed, or cancelled_by_return when this return cancelled the bill. Cancelled bills are left out of returns totals.' },
  { table: 'returns', column: 'created_utc', description: 'Date and time of the return in UTC.' },
  { table: 'returns', column: 'created_colombo', description: 'Date and time of the return in Sri Lanka time.' },
  { table: 'returns', column: 'business_date', description: 'Sri Lanka calendar date of the return. Refunds count on the day they were paid, even if the sale was earlier.' },
  { table: 'returns', column: 'recorded_by', description: 'Name of the person who recorded the return.' },
  { table: 'returns', column: 'reason', description: 'Reason given for the return.' },
  { table: 'returns', column: 'cancels_bill', description: 'true when the return took back everything on the bill.' },
  { table: 'returns', column: 'refund_cents', description: 'Cash refunded, in cents.' },
  { table: 'returns', column: 'refund_rs', description: 'Cash refunded, in rupees.' },
  { table: 'returns', column: 'refund_vat_rs', description: 'VAT included in the refund, in rupees.' },
  { table: 'returns', column: 'refund_value_excl_vat_rs', description: 'Refund excluding VAT, in rupees.' },

  { table: 'return_lines', column: 'return_id', description: 'Return the line belongs to (links to returns.return_id).' },
  { table: 'return_lines', column: 'return_number', description: 'Return number.' },
  { table: 'return_lines', column: 'bill_number', description: 'Bill the item came from.' },
  { table: 'return_lines', column: 'business_date', description: 'Sri Lanka calendar date of the return.' },
  { table: 'return_lines', column: 'product_id', description: 'Product id (links to products.product_id).' },
  { table: 'return_lines', column: 'product_name', description: 'Product name.' },
  { table: 'return_lines', column: 'quantity', description: 'Quantity returned, in units.' },
  { table: 'return_lines', column: 'refund_cents', description: 'Refund for the line, in cents.' },
  { table: 'return_lines', column: 'refund_rs', description: 'Refund for the line, in rupees.' },
  { table: 'return_lines', column: 'restocked', description: 'true when the goods went back into stock.' },
  { table: 'return_lines', column: 'bill_status', description: 'Status of the bill: completed or cancelled_by_return.' },
  { table: 'return_lines', column: 'unit_cost_rs', description: 'Cost per unit at the time of the sale, in rupees (cost.view only).' },
  { table: 'return_lines', column: 'cost_restocked_rs', description: 'Cost of the goods put back into stock, in rupees (cost.view only).' },

  { table: 'cash_movements', column: 'business_day_id', description: 'Business day the movement belongs to.' },
  { table: 'cash_movements', column: 'business_date', description: 'Sri Lanka calendar date of the movement.' },
  { table: 'cash_movements', column: 'at_utc', description: 'Date and time of the movement in UTC.' },
  { table: 'cash_movements', column: 'at_colombo', description: 'Date and time of the movement in Sri Lanka time.' },
  { table: 'cash_movements', column: 'direction', description: 'in (paid in) or out (paid out).' },
  { table: 'cash_movements', column: 'amount_cents', description: 'Amount, in cents.' },
  { table: 'cash_movements', column: 'amount_rs', description: 'Amount, in rupees.' },
  { table: 'cash_movements', column: 'reason', description: 'Reason given for the movement.' },
  { table: 'cash_movements', column: 'recorded_by', description: 'Name of the person who recorded it.' },

  { table: 'stock_movements', column: 'movement_id', description: 'Internal id of the stock movement.' },
  { table: 'stock_movements', column: 'at_utc', description: 'Date and time in UTC.' },
  { table: 'stock_movements', column: 'at_colombo', description: 'Date and time in Sri Lanka time.' },
  { table: 'stock_movements', column: 'business_date', description: 'Sri Lanka calendar date.' },
  { table: 'stock_movements', column: 'product_id', description: 'Product id.' },
  { table: 'stock_movements', column: 'product_name', description: 'Product name.' },
  { table: 'stock_movements', column: 'movement_type', description: 'opening, goods_received, sale, return or adjustment.' },
  { table: 'stock_movements', column: 'quantity', description: 'Change in stock, in units (negative for stock going out).' },
  { table: 'stock_movements', column: 'reason', description: 'Reason or reference for the movement.' },
  { table: 'stock_movements', column: 'recorded_by', description: 'Name of the person who recorded it.' },

  { table: 'products', column: 'product_id', description: 'Product id.' },
  { table: 'products', column: 'name', description: 'Product name.' },
  { table: 'products', column: 'receipt_name', description: 'Name printed on the receipt.' },
  { table: 'products', column: 'barcode', description: 'Barcode, blank when the product has none.' },
  { table: 'products', column: 'category', description: 'Category name.' },
  { table: 'products', column: 'unit', description: 'Unit of measure.' },
  { table: 'products', column: 'weighed', description: 'true when the product is sold by weight.' },
  { table: 'products', column: 'price_rs', description: 'Current selling price, in rupees.' },
  { table: 'products', column: 'vat_exempt', description: 'true when the product is VAT exempt.' },
  { table: 'products', column: 'active', description: 'true when the product can be sold.' },
  { table: 'products', column: 'low_stock_level', description: 'Stock level at or below which the product is low, in units (0 means not set).' },
  { table: 'products', column: 'stock_on_hand', description: 'Stock on hand when the export was made, in units.' },
  { table: 'products', column: 'cost_rs', description: 'Current weighted average cost per unit, in rupees (cost.view only).' },
  { table: 'products', column: 'stock_value_rs', description: 'Stock on hand valued at cost, in rupees (cost.view only).' },

  { table: 'business_days', column: 'business_day_id', description: 'Internal id of the business day.' },
  { table: 'business_days', column: 'business_date', description: 'Sri Lanka calendar date the day was opened.' },
  { table: 'business_days', column: 'opened_utc', description: 'Date and time the day was opened, in UTC.' },
  { table: 'business_days', column: 'closed_utc', description: 'Date and time the day was closed, in UTC.' },
  { table: 'business_days', column: 'opened_by', description: 'Name of the person who opened the day.' },
  { table: 'business_days', column: 'closed_by', description: 'Name of the person who closed the day.' },
  { table: 'business_days', column: 'opening_cash_rs', description: 'Cash counted at opening, in rupees.' },
  { table: 'business_days', column: 'cash_sales_rs', description: 'Cash sales for the day, in rupees.' },
  { table: 'business_days', column: 'card_sales_rs', description: 'Card sales for the day, in rupees.' },
  { table: 'business_days', column: 'paid_in_rs', description: 'Cash paid in, in rupees.' },
  { table: 'business_days', column: 'paid_out_rs', description: 'Cash paid out, in rupees.' },
  { table: 'business_days', column: 'cash_refunds_rs', description: 'Cash refunds, in rupees.' },
  { table: 'business_days', column: 'expected_cash_rs', description: 'Cash that should be in the drawer at close, in rupees.' },
  { table: 'business_days', column: 'counted_cash_rs', description: 'Cash counted at close, in rupees.' },
  { table: 'business_days', column: 'difference_rs', description: 'Counted minus expected, in rupees. Negative means short.' },
  { table: 'business_days', column: 'close_note', description: 'Reason given when the count differs.' },

  { table: 'data_dictionary', column: 'table', description: 'File name without the powerbi_ prefix and .csv.' },
  { table: 'data_dictionary', column: 'column', description: 'Column name in that file.' },
  { table: 'data_dictionary', column: 'description', description: 'What the column means.' },
];

export class ExportService {
  private readonly db: Database.Database;
  private readonly reports: ReportService;

  constructor(db: Database.Database, reports: ReportService) {
    this.db = db;
    this.reports = reports;
  }

  /** Tables for a report on screen, CSV or PDF. */
  reportTables(selection: ReportSelection, canViewCost: boolean): ReportTable[] {
    switch (selection.kind) {
      case 'daily': {
        const figures = this.reports.dailyReport(selection.date, canViewCost);
        return [summaryTable(figures, canViewCost), countsTable(figures), dayTable(figures), hourTable(figures), productsTable(figures.products, canViewCost), cashierTable(figures), returnersTable(figures), closedDaysTable(figures)];
      }
      case 'weekly': {
        const figures = this.reports.weeklyReport(selection.date, canViewCost);
        return [summaryTable(figures, canViewCost), countsTable(figures), dayTable(figures), productsTable(figures.products, canViewCost), cashierTable(figures), returnersTable(figures), closedDaysTable(figures)];
      }
      case 'monthly': {
        const monthly = this.reports.monthlyReport(selection.date, canViewCost);
        return [summaryTable(monthly.current, canViewCost), countsTable(monthly.current), dayTable(monthly.current), productsTable(monthly.current.products, canViewCost), cashierTable(monthly.current), returnersTable(monthly.current), closedDaysTable(monthly.current)];
      }
      case 'products':
        return [productsTable(this.reports.productsReport(this.rangeOf(selection), canViewCost), canViewCost)];
      case 'vat':
        return [vatTable(this.reports.vatReport(this.rangeOf(selection)))];
      case 'stock':
        return [stockTable(this.reports.stock(canViewCost))];
    }
  }

  /** A report with its title and the period it covers, for the screen and the PDF. */
  reportPage(selection: ReportSelection, canViewCost: boolean): ReportPage {
    const range = this.rangeOf(selection);
    const tables = this.reportTables(selection, canViewCost);
    switch (selection.kind) {
      case 'daily':
        return { title: 'Daily report', subtitle: `Business day ${range.from} (Sri Lanka time)`, tables };
      case 'weekly':
        return { title: 'Weekly report', subtitle: `Monday ${range.from} to Sunday ${range.to}`, tables };
      case 'monthly':
        return { title: 'Monthly report', subtitle: `${selection.date}, compared with the month before`, tables };
      case 'products':
        return { title: 'Product report', subtitle: `${range.from} to ${range.to}`, tables };
      case 'vat':
        return { title: 'VAT report', subtitle: `${range.from} to ${range.to}`, tables };
      case 'stock':
        return { title: 'Stock report', subtitle: 'Stock on hand now', tables };
    }
  }

  /** The date range a report covers. Monthly reports cover the whole calendar month. */
  rangeOf(selection: ReportSelection): DateRange {
    if (selection.kind === 'monthly') {
      return monthRange(selection.date);
    }
    if (selection.kind === 'weekly') {
      return weekRange(selection.date);
    }
    return { from: selection.date, to: selection.to ?? selection.date };
  }

  /** Flat Power BI tables for a date range, plus the data dictionary. */
  powerBiTables(range: DateRange, canViewCost: boolean): ReportTable[] {
    const utc = utcRangeOf(range);
    const sales = this.db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM returns r WHERE r.sale_id = s.id AND r.cancels_sale = 1) AS cancelled
         FROM sales s WHERE s.sold_at >= ? AND s.sold_at < ? ORDER BY s.sold_at, s.id`,
      )
      .all(utc.startIso, utc.endIso) as SaleRow[];
    const statusBySale = new Map(sales.map((sale) => [sale.id, sale.cancelled]));
    const payments = this.db
      .prepare(
        `SELECT p.sale_id, p.method, p.amount_cents, p.tendered_cents, p.change_cents
         FROM payments p JOIN sales s ON s.id = p.sale_id WHERE s.sold_at >= ? AND s.sold_at < ?
         ORDER BY p.id`,
      )
      .all(utc.startIso, utc.endIso) as {
      sale_id: number;
      method: 'cash' | 'card';
      amount_cents: number;
      tendered_cents: number | null;
      change_cents: number;
    }[];
    const billNumberBySale = new Map(sales.map((sale) => [sale.id, sale.bill_number]));
    const dateBySale = new Map(sales.map((sale) => [sale.id, colomboDate(sale.sold_at)]));

    const paymentsBySale = new Map<number, (typeof payments)[number][]>();
    for (const payment of payments) {
      const list = paymentsBySale.get(payment.sale_id);
      if (list) {
        list.push(payment);
      } else {
        paymentsBySale.set(payment.sale_id, [payment]);
      }
    }
    const saleRows: CsvCell[][] = sales.map((sale) => {
      const salePayments = paymentsBySale.get(sale.id) ?? [];
      const cash = salePayments.filter((p) => p.method === 'cash');
      const card = salePayments.filter((p) => p.method === 'card');
      return [
        sale.id,
        sale.bill_number,
        bills(statusBySale.get(sale.id) ?? 0),
        sale.sold_at,
        colomboDateTime(sale.sold_at),
        colomboDate(sale.sold_at),
        colomboHour(sale.sold_at),
        sale.cashier_name,
        sale.vat_enabled === 1,
        sale.vat_rate_bps / 100,
        sale.gross_cents,
        rupees(sale.gross_cents),
        sale.discount_total_cents,
        rupees(sale.discount_total_cents),
        sale.vat_cents,
        rupees(sale.vat_cents),
        sale.value_excluding_vat_cents,
        rupees(sale.value_excluding_vat_cents),
        sale.total_cents,
        rupees(sale.total_cents),
        sum(cash, (p) => p.amount_cents),
        rupees(sum(cash, (p) => p.amount_cents)),
        sum(card, (p) => p.amount_cents),
        rupees(sum(card, (p) => p.amount_cents)),
        sum(salePayments, (p) => p.change_cents),
        rupees(sum(salePayments, (p) => p.change_cents)),
      ];
    });

    const lines = this.db
      .prepare(
        `SELECT sl.* FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
         WHERE s.sold_at >= ? AND s.sold_at < ? ORDER BY sl.sale_id, sl.line_number`,
      )
      .all(utc.startIso, utc.endIso) as {
      sale_id: number;
      line_number: number;
      product_id: number;
      product_name: string;
      unit: string;
      quantity_thousandths: number;
      list_price_cents: number;
      paid_unit_price_cents: number;
      total_cents: number;
      value_excluding_vat_cents: number;
      vat_cents: number;
      vat_exempt: number;
      cost_cents: number;
    }[];
    const saleLineRows: CsvCell[][] = lines.map((line) => {
      const row: CsvCell[] = [
        line.sale_id,
        billNumberBySale.get(line.sale_id) ?? '',
        bills(statusBySale.get(line.sale_id) ?? 0),
        dateBySale.get(line.sale_id) ?? '',
        line.line_number,
        line.product_id,
        line.product_name,
        line.unit,
        line.quantity_thousandths / 1000,
        rupees(line.list_price_cents),
        rupees(line.paid_unit_price_cents),
        line.total_cents,
        rupees(line.total_cents),
        rupees(line.value_excluding_vat_cents),
        rupees(line.vat_cents),
        line.vat_exempt === 1,
      ];
      if (canViewCost) {
        row.push(rupees(line.cost_cents), costRupees(line.cost_cents, line.quantity_thousandths));
      }
      return row;
    });

    const paymentRows: CsvCell[][] = payments.map((payment) => [
      payment.sale_id,
      billNumberBySale.get(payment.sale_id) ?? '',
      dateBySale.get(payment.sale_id) ?? '',
      payment.method,
      payment.amount_cents,
      rupees(payment.amount_cents),
      payment.tendered_cents === null ? null : rupees(payment.tendered_cents),
      rupees(payment.change_cents),
    ]);

    const returns = this.db
      .prepare(
        `SELECT r.*, u.name AS recorded_by_name, s.bill_number,
                (SELECT COUNT(*) FROM returns c WHERE c.sale_id = r.sale_id AND c.cancels_sale = 1) AS sale_cancelled
         FROM returns r JOIN sales s ON s.id = r.sale_id JOIN users u ON u.id = r.created_by
         WHERE r.created_at >= ? AND r.created_at < ? ORDER BY r.created_at, r.id`,
      )
      .all(utc.startIso, utc.endIso) as {
      id: number;
      return_number: string;
      sale_id: number;
      created_at: string;
      processed_by_name: string;
      reason: string;
      cancels_sale: number;
      refund_cents: number;
      refund_vat_cents: number;
      refund_value_excluding_vat_cents: number;
      bill_number: string;
      sale_cancelled: number;
    }[];
    const returnRows: CsvCell[][] = returns.map((item) => [
      item.id,
      item.return_number,
      item.bill_number,
      bills(item.sale_cancelled),
      item.created_at,
      colomboDateTime(item.created_at),
      colomboDate(item.created_at),
      item.processed_by_name,
      item.reason,
      item.cancels_sale === 1,
      item.refund_cents,
      rupees(item.refund_cents),
      rupees(item.refund_vat_cents),
      rupees(item.refund_value_excluding_vat_cents),
    ]);

    const returnLines = this.db
      .prepare(
        `SELECT rl.*, r.return_number, r.created_at, s.bill_number, sl.product_name, sl.cost_cents,
                (SELECT COUNT(*) FROM returns c WHERE c.sale_id = r.sale_id AND c.cancels_sale = 1) AS sale_cancelled
         FROM return_lines rl
         JOIN returns r ON r.id = rl.return_id
         JOIN sales s ON s.id = r.sale_id
         JOIN sale_lines sl ON sl.id = rl.sale_line_id
         WHERE r.created_at >= ? AND r.created_at < ? ORDER BY r.created_at, rl.id`,
      )
      .all(utc.startIso, utc.endIso) as {
      return_id: number;
      return_number: string;
      bill_number: string;
      created_at: string;
      product_id: number;
      product_name: string;
      quantity_thousandths: number;
      refund_cents: number;
      restock: number;
      sale_cancelled: number;
      cost_cents: number;
    }[];
    const returnLineRows: CsvCell[][] = returnLines.map((line) => {
      const row: CsvCell[] = [
        line.return_id,
        line.return_number,
        line.bill_number,
        colomboDate(line.created_at),
        line.product_id,
        line.product_name,
        line.quantity_thousandths / 1000,
        line.refund_cents,
        rupees(line.refund_cents),
        line.restock === 1,
        bills(line.sale_cancelled),
      ];
      if (canViewCost) {
        row.push(
          rupees(line.cost_cents),
          line.restock === 1 ? costRupees(line.cost_cents, line.quantity_thousandths) : 0,
        );
      }
      return row;
    });

    const cashMovements = this.db
      .prepare(
        `SELECT m.*, u.name AS recorded_by_name FROM cash_movements m JOIN users u ON u.id = m.user_id
         WHERE m.at >= ? AND m.at < ? ORDER BY m.at, m.id`,
      )
      .all(utc.startIso, utc.endIso) as {
      business_day_id: number;
      at: string;
      direction: string;
      amount_cents: number;
      reason: string;
      recorded_by_name: string;
    }[];
    const cashRows: CsvCell[][] = cashMovements.map((item) => [
      item.business_day_id,
      colomboDate(item.at),
      item.at,
      colomboDateTime(item.at),
      item.direction,
      item.amount_cents,
      rupees(item.amount_cents),
      item.reason,
      item.recorded_by_name,
    ]);

    const stockMovements = this.db
      .prepare(
        `SELECT m.id, m.at, m.movement_type, m.quantity_change_thousandths, m.reason, p.name AS product_name,
                p.id AS product_id, u.name AS recorded_by_name
         FROM stock_movements m JOIN products p ON p.id = m.product_id JOIN users u ON u.id = m.user_id
         WHERE m.at >= ? AND m.at < ? ORDER BY m.at, m.id`,
      )
      .all(utc.startIso, utc.endIso) as {
      id: number;
      at: string;
      movement_type: string;
      quantity_change_thousandths: number;
      reason: string;
      product_name: string;
      product_id: number;
      recorded_by_name: string;
    }[];
    const stockRows: CsvCell[][] = stockMovements.map((item) => [
      item.id,
      item.at,
      colomboDateTime(item.at),
      colomboDate(item.at),
      item.product_id,
      item.product_name,
      item.movement_type,
      item.quantity_change_thousandths / 1000,
      item.reason,
      item.recorded_by_name,
    ]);

    const products = this.db
      .prepare(
        `SELECT p.id, p.name, p.receipt_name, p.barcode, p.unit, p.weighed, p.price_cents, p.vat_exempt,
                p.active, p.low_stock_level_thousandths, p.cost_cents, c.name AS category_name,
                COALESCE((SELECT SUM(m.quantity_change_thousandths) FROM stock_movements m
                          WHERE m.product_id = p.id), 0) AS stock
         FROM products p JOIN categories c ON c.id = p.category_id ORDER BY p.name COLLATE NOCASE`,
      )
      .all() as {
      id: number;
      name: string;
      receipt_name: string;
      barcode: string;
      unit: string;
      weighed: number;
      price_cents: number;
      vat_exempt: number;
      active: number;
      low_stock_level_thousandths: number;
      cost_cents: number;
      category_name: string;
      stock: number;
    }[];
    const productRows: CsvCell[][] = products.map((item) => {
      const row: CsvCell[] = [
        item.id,
        item.name,
        item.receipt_name,
        item.barcode,
        item.category_name,
        item.unit,
        item.weighed === 1,
        rupees(item.price_cents),
        item.vat_exempt === 1,
        item.active === 1,
        item.low_stock_level_thousandths / 1000,
        item.stock / 1000,
      ];
      if (canViewCost) {
        row.push(rupees(item.cost_cents), costRupees(item.cost_cents, item.stock));
      }
      return row;
    });

    const days = this.db
      .prepare(
        `SELECT d.*, ou.name AS opened_by_name, cu.name AS closed_by_name,
                (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p
                 JOIN sales s ON s.id = p.sale_id WHERE s.business_day_id = d.id AND p.method = 'cash') AS cash_sales,
                (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p
                 JOIN sales s ON s.id = p.sale_id WHERE s.business_day_id = d.id AND p.method = 'card') AS card_sales
         FROM business_days d JOIN users ou ON ou.id = d.opened_by LEFT JOIN users cu ON cu.id = d.closed_by
         WHERE d.business_date >= ? AND d.business_date <= ? ORDER BY d.business_date, d.id`,
      )
      .all(range.from, range.to) as {
      id: number;
      business_date: string;
      opened_at: string;
      closed_at: string | null;
      opened_by_name: string;
      closed_by_name: string | null;
      opening_cash_cents: number;
      cash_sales: number;
      card_sales: number;
      paid_in_cents: number | null;
      paid_out_cents: number | null;
      cash_refunds_cents: number;
      expected_cash_cents: number | null;
      counted_cash_cents: number | null;
      difference_cents: number | null;
      close_note: string;
    }[];
    const dayRows: CsvCell[][] = days.map((item) => [
      item.id,
      item.business_date,
      item.opened_at,
      item.closed_at,
      item.opened_by_name,
      item.closed_by_name,
      rupees(item.opening_cash_cents),
      rupees(item.cash_sales),
      rupees(item.card_sales),
      rupees(item.paid_in_cents ?? 0),
      rupees(item.paid_out_cents ?? 0),
      rupees(item.cash_refunds_cents),
      item.expected_cash_cents === null ? null : rupees(item.expected_cash_cents),
      item.counted_cash_cents === null ? null : rupees(item.counted_cash_cents),
      item.difference_cents === null ? null : rupees(item.difference_cents),
      item.close_note,
    ]);

    const tables: ReportTable[] = [
      table('sales', ['sale_id', 'bill_number', 'status', 'sold_at_utc', 'sold_at_colombo', 'business_date', 'hour', 'cashier_name', 'vat_enabled', 'vat_rate_percent', 'gross_cents', 'gross_rs', 'discount_cents', 'discount_rs', 'vat_cents', 'vat_rs', 'value_excl_vat_cents', 'value_excl_vat_rs', 'total_cents', 'total_rs', 'cash_paid_cents', 'cash_paid_rs', 'card_paid_cents', 'card_paid_rs', 'change_cents', 'change_rs'], saleRows),
      table('sale_lines', ['sale_id', 'bill_number', 'status', 'business_date', 'line_no', 'product_id', 'product_name', 'unit', 'quantity', 'list_price_rs', 'paid_unit_price_rs', 'line_total_cents', 'line_total_rs', 'value_excl_vat_rs', 'vat_rs', 'vat_exempt', ...(canViewCost ? ['unit_cost_rs', 'cost_of_goods_rs'] : [])], saleLineRows),
      table('payments', ['sale_id', 'bill_number', 'business_date', 'method', 'amount_cents', 'amount_rs', 'tendered_rs', 'change_rs'], paymentRows),
      table('returns', ['return_id', 'return_number', 'bill_number', 'bill_status', 'created_utc', 'created_colombo', 'business_date', 'recorded_by', 'reason', 'cancels_bill', 'refund_cents', 'refund_rs', 'refund_vat_rs', 'refund_value_excl_vat_rs'], returnRows),
      table('return_lines', ['return_id', 'return_number', 'bill_number', 'business_date', 'product_id', 'product_name', 'quantity', 'refund_cents', 'refund_rs', 'restocked', 'bill_status', ...(canViewCost ? ['unit_cost_rs', 'cost_restocked_rs'] : [])], returnLineRows),
      table('cash_movements', ['business_day_id', 'business_date', 'at_utc', 'at_colombo', 'direction', 'amount_cents', 'amount_rs', 'reason', 'recorded_by'], cashRows),
      table('stock_movements', ['movement_id', 'at_utc', 'at_colombo', 'business_date', 'product_id', 'product_name', 'movement_type', 'quantity', 'reason', 'recorded_by'], stockRows),
      table('products', ['product_id', 'name', 'receipt_name', 'barcode', 'category', 'unit', 'weighed', 'price_rs', 'vat_exempt', 'active', 'low_stock_level', 'stock_on_hand', ...(canViewCost ? ['cost_rs', 'stock_value_rs'] : [])], productRows),
      table('business_days', ['business_day_id', 'business_date', 'opened_utc', 'closed_utc', 'opened_by', 'closed_by', 'opening_cash_rs', 'cash_sales_rs', 'card_sales_rs', 'paid_in_rs', 'paid_out_rs', 'cash_refunds_rs', 'expected_cash_rs', 'counted_cash_rs', 'difference_rs', 'close_note'], dayRows),
    ];
    tables.push(dictionaryTable(tables));
    return tables;
  }

  /** Writes one UTF-8 CSV (with a byte-order mark) per table into the folder. */
  writeTables(folder: string, prefix: string, tables: readonly ReportTable[]): string[] {
    fs.mkdirSync(folder, { recursive: true });
    return tables.map((item) => {
      const file = path.join(folder, `${prefix}_${item.name}.csv`);
      fs.writeFileSync(file, tableToCsv(item), 'utf8');
      return file;
    });
  }

  exportPowerBi(range: DateRange, canViewCost: boolean, folder: string): string[] {
    const tables = this.powerBiTables(range, canViewCost);
    return this.writeTables(folder, `powerbi_${range.from}_${range.to}`, tables);
  }

  exportReportCsv(selection: ReportSelection, canViewCost: boolean, folder: string): string[] {
    const range = this.rangeOf(selection);
    const prefix = `${selection.kind}_${range.from}_${range.to}`;
    return this.writeTables(folder, prefix, this.reportTables(selection, canViewCost));
  }
}

/** The dictionary lists only the columns that are written in this export, so it never goes stale. */
function dictionaryTable(tables: readonly ReportTable[]): ReportTable {
  const headers = new Map(tables.map((item) => [item.name, item.headers]));
  headers.set('data_dictionary', ['table', 'column', 'description']);
  const rows = DATA_DICTIONARY.filter((entry) => headers.get(entry.table)?.includes(entry.column) ?? false).map(
    (entry): CsvCell[] => [entry.table, entry.column, entry.description],
  );
  return table('data_dictionary', ['table', 'column', 'description'], rows);
}

function table(name: string, headers: string[], rows: CsvCell[][]): ReportTable {
  return { name, title: name, headers, formats: headers.map(() => 'text'), rows };
}

function sum<T>(items: readonly T[], value: (item: T) => number): number {
  return items.reduce((total, item) => total + value(item), 0);
}

