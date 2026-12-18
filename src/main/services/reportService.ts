import type Database from 'better-sqlite3';
import { roundHalfUpRatio } from '../../shared/money';
import {
  addDays,
  projectTotal,
  colomboDate,
  colomboHour,
  monthRange,
  previousMonth,
  utcRangeOf,
  weekRange,
  type DateRange,
} from '../../shared/reports';
import { formatBusinessDate } from '../../shared/day';

import type {
  DashboardComparison,
  CashierFigures,
  ClosedDayFigures,
  DashboardView,
  DayFigures,
  HourFigures,
  MonthlyReport,
  PeriodFigures,
  ProductFigures,
  ReturnerFigures,
  StockFigures,
  StockLine,
  VatFigures,
} from '../../shared/reportFigures';

export type {
  CashierFigures,
  ClosedDayFigures,
  DashboardView,
  DayFigures,
  HourFigures,
  MonthlyReport,
  PeriodFigures,
  ProductFigures,
  ReturnerFigures,
  StockFigures,
  StockLine,
  VatFigures,
} from '../../shared/reportFigures';

export interface ReportServiceOptions {
  readonly now?: () => Date;
}

interface SaleRow {
  readonly id: number;
  readonly bill_number: string;
  readonly sold_at: string;
  readonly cashier_name: string;
  readonly discount_total_cents: number;
  readonly vat_cents: number;
  readonly total_cents: number;
}

interface SaleLineRow {
  readonly sale_id: number;
  readonly product_id: number;
  readonly product_name: string;
  readonly quantity_thousandths: number;
  readonly total_cents: number;
  readonly value_excluding_vat_cents: number;
  readonly vat_cents: number;
  readonly vat_exempt: number;
  readonly cost_cents: number;
}

interface PaymentRow {
  readonly sale_id: number;
  readonly method: 'cash' | 'card';
  readonly amount_cents: number;
}

interface ReturnRow {
  readonly id: number;
  readonly sale_id: number;
  readonly created_at: string;
  readonly processed_by_name: string;
  readonly refund_cents: number;
}

interface ReturnLineRow {
  readonly return_id: number;
  readonly sale_id: number;
  readonly product_id: number;
  readonly product_name: string;
  readonly quantity_thousandths: number;
  readonly refund_cents: number;
  readonly refund_vat_cents: number;
  readonly restock: number;
  readonly vat_exempt: number;
  readonly cost_cents: number;
}

/** Cost of goods for a quantity, using the unit cost recorded on the sale line. */
function costFor(unitCostCents: number, quantityThousandths: number): number {
  return roundHalfUpRatio(BigInt(unitCostCents) * BigInt(quantityThousandths), 1000n);
}

export class ReportService {
  private readonly db: Database.Database;
  private readonly now: () => Date;

  constructor(db: Database.Database, options: ReportServiceOptions = {}) {
    this.db = db;
    this.now = options.now ?? (() => new Date());
  }

  /** Date of "today" in Sri Lanka time. */
  today(): string {
    return formatBusinessDate(this.now());
  }

  figures(
    range: DateRange,
    canViewCost: boolean,
    window?: { readonly startIso: string; readonly endIso: string },
  ): PeriodFigures {
    const utc = window ?? utcRangeOf(range);
    const cancelledSaleIds = new Set(
      (
        this.db.prepare('SELECT DISTINCT sale_id FROM returns WHERE cancels_sale = 1').all() as {
          sale_id: number;
        }[]
      ).map((row) => row.sale_id),
    );

    const sales = this.db
      .prepare('SELECT * FROM sales WHERE sold_at >= ? AND sold_at < ? ORDER BY sold_at, id')
      .all(utc.startIso, utc.endIso) as SaleRow[];
    const liveSales = sales.filter((sale) => !cancelledSaleIds.has(sale.id));
    const cancelledSales = sales.filter((sale) => cancelledSaleIds.has(sale.id));
    const liveSaleIds = new Set(liveSales.map((sale) => sale.id));

    const saleLines = this.db
      .prepare(
        `SELECT sl.sale_id, sl.product_id, sl.product_name, sl.quantity_thousandths, sl.total_cents,
                sl.value_excluding_vat_cents, sl.vat_cents, sl.vat_exempt, sl.cost_cents
         FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
         WHERE s.sold_at >= ? AND s.sold_at < ?`,
      )
      .all(utc.startIso, utc.endIso) as SaleLineRow[];
    const liveLines = saleLines.filter((line) => liveSaleIds.has(line.sale_id));

    const payments = this.db
      .prepare(
        `SELECT p.sale_id, p.method, p.amount_cents FROM payments p
         JOIN sales s ON s.id = p.sale_id WHERE s.sold_at >= ? AND s.sold_at < ?`,
      )
      .all(utc.startIso, utc.endIso) as PaymentRow[];

    const returns = this.db
      .prepare('SELECT id, sale_id, created_at, processed_by_name, refund_cents FROM returns WHERE created_at >= ? AND created_at < ? ORDER BY created_at, id')
      .all(utc.startIso, utc.endIso) as ReturnRow[];
    const liveReturnIds = new Set(
      returns.filter((item) => !cancelledSaleIds.has(item.sale_id)).map((item) => item.id),
    );
    const liveReturns = returns.filter((item) => liveReturnIds.has(item.id));
    const cancelledReturns = returns.filter((item) => !liveReturnIds.has(item.id));

    const returnLines = this.db
      .prepare(
        `SELECT rl.return_id, r.sale_id, rl.product_id, sl.product_name, rl.quantity_thousandths,
                rl.refund_cents, rl.refund_vat_cents, rl.restock, sl.vat_exempt, sl.cost_cents
         FROM return_lines rl
         JOIN returns r ON r.id = rl.return_id
         JOIN sale_lines sl ON sl.id = rl.sale_line_id
         WHERE r.created_at >= ? AND r.created_at < ?`,
      )
      .all(utc.startIso, utc.endIso) as ReturnLineRow[];
    const liveReturnLines = returnLines.filter((line) => liveReturnIds.has(line.return_id));

    // Sales.
    const salesCents = sum(liveSales, (sale) => sale.total_cents);
    const salesVatCents = sum(liveLines, (line) => line.vat_cents);
    const salesTaxableExcludingVatCents = sum(
      liveLines.filter((line) => line.vat_exempt === 0),
      (line) => line.value_excluding_vat_cents,
    );
    const salesExemptCents = sum(
      liveLines.filter((line) => line.vat_exempt === 1),
      (line) => line.total_cents,
    );
    const discountCents = sum(liveSales, (sale) => sale.discount_total_cents);

    // Returns on live bills.
    const returnsCents = sum(liveReturnLines, (line) => line.refund_cents);
    const returnsVatCents = sum(liveReturnLines, (line) => line.refund_vat_cents);
    const returnsTaxableExcludingVatCents = sum(
      liveReturnLines.filter((line) => line.vat_exempt === 0),
      (line) => line.refund_cents - line.refund_vat_cents,
    );
    const returnsExemptCents = sum(
      liveReturnLines.filter((line) => line.vat_exempt === 1),
      (line) => line.refund_cents,
    );

    const netSalesCents = salesCents - returnsCents;
    const netVatCents = salesVatCents - returnsVatCents;
    const netTaxableExcludingVatCents = salesTaxableExcludingVatCents - returnsTaxableExcludingVatCents;
    const netExemptCents = salesExemptCents - returnsExemptCents;
    const netExcludingVatCents = netSalesCents - netVatCents;

    // Payments on live bills and cash refunds.
    const livePayments = payments.filter((payment) => liveSaleIds.has(payment.sale_id));
    const cashSalesCents = sum(
      livePayments.filter((payment) => payment.method === 'cash'),
      (payment) => payment.amount_cents,
    );
    const cardSalesCents = sum(
      livePayments.filter((payment) => payment.method === 'card'),
      (payment) => payment.amount_cents,
    );
    // Every refund is paid in cash (returns: cash only), so refunds come out of the cash drawer.
    const cashRefundsCents = sum(liveReturns, (item) => item.refund_cents);
    const cancelledRefundsCashCents = sum(cancelledReturns, (item) => item.refund_cents);
    const cashAfterRefundsCents = cashSalesCents - cashRefundsCents - cancelledRefundsCashCents;

    // Cost of goods: sold lines, less goods that went back into stock from live bills.
    const cogsSold = sum(liveLines, (line) => costFor(line.cost_cents, line.quantity_thousandths));
    const cogsRestocked = sum(
      liveReturnLines.filter((line) => line.restock === 1),
      (line) => costFor(line.cost_cents, line.quantity_thousandths),
    );
    const cogsCents = cogsSold - cogsRestocked;

    const bills = liveSales.length;
    const cancelledValueCents = sum(cancelledSales, (sale) => sale.total_cents);

    return {
      range,
      bills,
      salesCents,
      salesVatCents,
      salesTaxableExcludingVatCents,
      salesExemptCents,
      discountCents,
      returnsCount: liveReturns.length,
      returnsCents,
      returnsVatCents,
      returnsTaxableExcludingVatCents,
      returnsExemptCents,
      netSalesCents,
      netVatCents,
      netTaxableExcludingVatCents,
      netExemptCents,
      netExcludingVatCents,
      averageBillCents: bills === 0 ? 0 : roundHalfUpRatio(BigInt(salesCents), BigInt(bills)),
      cashSalesCents,
      cashRefundsCents,
      cashAfterRefundsCents,
      cardSalesCents,
      cardAfterRefundsCents: cardSalesCents,
      cancelledBills: cancelledSales.length,
      cancelledValueCents,
      cancelledRefundsCashCents,
      cogsCents: canViewCost ? cogsCents : null,
      grossProfitCents: canViewCost ? netExcludingVatCents - cogsCents : null,
      byHour: hourBuckets(liveSales),
      byDay: dayBuckets(range, liveSales, liveReturns),
      products: productRows(liveLines, liveReturnLines, canViewCost),
      cashiers: cashierRows(liveSales, livePayments),
      returners: returnerRows(liveReturns),
      closedDays: this.closedDays(range),
    };
  }

  dashboard(period: 'today' | 'week' | 'month', canViewCost: boolean): DashboardView {
    const today = this.today();
    const range =
      period === 'today'
        ? { from: today, to: today }
        : period === 'week'
          ? weekRange(today)
          : monthRange(today.slice(0, 7));
    const figures = this.figures(range, canViewCost);
    const now = this.now();
    const currentUtc = utcRangeOf(range);
    const currentStart = Date.parse(currentUtc.startIso);
    const elapsedMs = Math.max(0, now.getTime() - currentStart);
    return {
      period,
      figures,
      topProducts: topProducts(figures.products),
      stock: this.stock(canViewCost),
      comparison: this.comparisonFor(period, today, elapsedMs, canViewCost),
      projectedNetSalesCents: projectTotal(
        figures.netSalesCents,
        elapsedMs,
        Date.parse(currentUtc.endIso) - currentStart,
      ),
    };
  }

  /** The previous day, week or month, cut at the same elapsed time as the current one. */
  private comparisonFor(
    period: 'today' | 'week' | 'month',
    today: string,
    elapsedMs: number,
    canViewCost: boolean,
  ): DashboardComparison {
    const previousRange: DateRange =
      period === 'today'
        ? { from: addDays(today, -1), to: addDays(today, -1) }
        : period === 'week'
          ? (() => {
              const start = addDays(weekRange(today).from, -7);
              return { from: start, to: addDays(start, 6) };
            })()
          : monthRange(previousMonth(today.slice(0, 7)));
    const label =
      period === 'today'
        ? 'Same time yesterday'
        : period === 'week'
          ? 'Same point last week'
          : 'Same point last month';
    const previousUtc = utcRangeOf(previousRange);
    const previousStart = Date.parse(previousUtc.startIso);
    const previousLength = Date.parse(previousUtc.endIso) - previousStart;
    const previousEndIso = new Date(previousStart + Math.min(elapsedMs, previousLength)).toISOString();
    return {
      label,
      previousRange,
      previousStartIso: previousUtc.startIso,
      previousEndIso,
      previous: this.figures(previousRange, canViewCost, {
        startIso: previousUtc.startIso,
        endIso: previousEndIso,
      }),
    };
  }

  dailyReport(date: string, canViewCost: boolean): PeriodFigures {
    return this.figures({ from: date, to: date }, canViewCost);
  }

  weeklyReport(date: string, canViewCost: boolean): PeriodFigures {
    return this.figures(weekRange(date), canViewCost);
  }

  monthlyReport(month: string, canViewCost: boolean): MonthlyReport {
    const current = this.figures(monthRange(month), canViewCost);
    const previous = this.figures(monthRange(previousMonth(month)), canViewCost);
    return { month, current, previous };
  }

  productsReport(range: DateRange, canViewCost: boolean): readonly ProductFigures[] {
    return this.figures(range, canViewCost).products;
  }

  vatReport(range: DateRange): VatFigures {
    const figures = this.figures(range, false);
    return {
      range,
      taxableExcludingVatCents: figures.netTaxableExcludingVatCents,
      vatCents: figures.netVatCents,
      exemptCents: figures.netExemptCents,
      totalCents: figures.netSalesCents,
      salesTaxableExcludingVatCents: figures.salesTaxableExcludingVatCents,
      salesVatCents: figures.salesVatCents,
      salesExemptCents: figures.salesExemptCents,
      salesTotalCents: figures.salesCents,
      returnsTaxableExcludingVatCents: figures.returnsTaxableExcludingVatCents,
      returnsVatCents: figures.returnsVatCents,
      returnsExemptCents: figures.returnsExemptCents,
      returnsTotalCents: figures.returnsCents,
    };
  }

  stock(canViewCost: boolean): StockFigures {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.name, p.unit, p.cost_cents, p.low_stock_level_thousandths,
                COALESCE((SELECT SUM(m.quantity_change_thousandths) FROM stock_movements m
                          WHERE m.product_id = p.id), 0) AS stock
         FROM products p ORDER BY p.name COLLATE NOCASE`,
      )
      .all() as {
      id: number;
      name: string;
      unit: string;
      cost_cents: number;
      low_stock_level_thousandths: number;
      stock: number;
    }[];
    const lines: StockLine[] = rows.map((row) => {
      const low = row.low_stock_level_thousandths > 0 && row.stock <= row.low_stock_level_thousandths;
      const valueCents = canViewCost ? costFor(row.cost_cents, row.stock) : null;
      return {
        productId: row.id,
        name: row.name,
        unit: row.unit,
        stockThousandths: row.stock,
        lowStockLevelThousandths: row.low_stock_level_thousandths,
        low,
        costCents: canViewCost ? row.cost_cents : null,
        valueCents,
      };
    });
    return {
      lines,
      totalValueCents: canViewCost ? sum(lines, (line) => line.valueCents ?? 0) : null,
      lowStockCount: lines.filter((line) => line.low).length,
    };
  }

  private closedDays(range: DateRange): ClosedDayFigures[] {
    return (
      this.db
        .prepare(
          `SELECT d.business_date, d.expected_cash_cents, d.counted_cash_cents, d.difference_cents,
                  d.close_note, u.name AS closed_by_name
           FROM business_days d LEFT JOIN users u ON u.id = d.closed_by
           WHERE d.is_open = 0 AND d.business_date >= ? AND d.business_date <= ?
           ORDER BY d.business_date, d.id`,
        )
        .all(range.from, range.to) as {
        business_date: string;
        expected_cash_cents: number;
        counted_cash_cents: number;
        difference_cents: number;
        close_note: string;
        closed_by_name: string | null;
      }[]
    ).map((row) => ({
      businessDate: row.business_date,
      expectedCashCents: row.expected_cash_cents,
      countedCashCents: row.counted_cash_cents,
      differenceCents: row.difference_cents,
      closeNote: row.close_note,
      closedByName: row.closed_by_name ?? '',
    }));
  }
}

function sum<T>(items: readonly T[], value: (item: T) => number): number {
  let total = 0;
  for (const item of items) {
    total += value(item);
  }
  return total;
}

function hourBuckets(sales: readonly SaleRow[]): HourFigures[] {
  const buckets = Array.from({ length: 24 }, (_, hour) => ({ hour, bills: 0, salesCents: 0 }));
  for (const sale of sales) {
    const bucket = buckets[colomboHour(sale.sold_at)];
    if (bucket) {
      bucket.bills += 1;
      bucket.salesCents += sale.total_cents;
    }
  }
  return buckets;
}

/** One pass over the bills and returns, so a year of trading costs one date conversion per row. */
function dayBuckets(range: DateRange, sales: readonly SaleRow[], returns: readonly ReturnRow[]): DayFigures[] {
  const byDate = new Map<string, { bills: number; salesCents: number; returnsCents: number }>();
  const bucketFor = (date: string) => {
    const existing = byDate.get(date);
    if (existing) {
      return existing;
    }
    const created = { bills: 0, salesCents: 0, returnsCents: 0 };
    byDate.set(date, created);
    return created;
  };
  for (const sale of sales) {
    const bucket = bucketFor(colomboDate(sale.sold_at));
    bucket.bills += 1;
    bucket.salesCents += sale.total_cents;
  }
  for (const item of returns) {
    bucketFor(colomboDate(item.created_at)).returnsCents += item.refund_cents;
  }
  const days: DayFigures[] = [];
  for (let date = range.from; date <= range.to; date = addDays(date, 1)) {
    const bucket = byDate.get(date) ?? { bills: 0, salesCents: 0, returnsCents: 0 };
    days.push({
      date,
      bills: bucket.bills,
      salesCents: bucket.salesCents,
      returnsCents: bucket.returnsCents,
      netSalesCents: bucket.salesCents - bucket.returnsCents,
    });
  }
  return days;
}

function productRows(
  lines: readonly SaleLineRow[],
  returnLines: readonly ReturnLineRow[],
  canViewCost: boolean,
): ProductFigures[] {
  const byProduct = new Map<
    number,
    {
      name: string;
      unitsSold: number;
      sales: number;
      unitsReturned: number;
      returns: number;
      cogsSold: number;
      cogsRestocked: number;
      excludingVatSold: number;
      excludingVatReturned: number;
    }
  >();
  const entry = (productId: number, name: string) => {
    const existing = byProduct.get(productId);
    if (existing) {
      return existing;
    }
    const created = {
      name,
      unitsSold: 0,
      sales: 0,
      unitsReturned: 0,
      returns: 0,
      cogsSold: 0,
      cogsRestocked: 0,
      excludingVatSold: 0,
      excludingVatReturned: 0,
    };
    byProduct.set(productId, created);
    return created;
  };
  for (const line of lines) {
    const item = entry(line.product_id, line.product_name);
    item.unitsSold += line.quantity_thousandths;
    item.sales += line.total_cents;
    item.cogsSold += costFor(line.cost_cents, line.quantity_thousandths);
    item.excludingVatSold += line.value_excluding_vat_cents;
  }
  for (const line of returnLines) {
    const item = entry(line.product_id, line.product_name);
    item.unitsReturned += line.quantity_thousandths;
    item.returns += line.refund_cents;
    item.excludingVatReturned += line.refund_cents - line.refund_vat_cents;
    if (line.restock === 1) {
      item.cogsRestocked += costFor(line.cost_cents, line.quantity_thousandths);
    }
  }
  return [...byProduct.entries()]
    .map(([productId, item]) => {
      const cogs = item.cogsSold - item.cogsRestocked;
      const netSales = item.sales - item.returns;
      const netExcludingVat = item.excludingVatSold - item.excludingVatReturned;
      return {
        productId,
        name: item.name,
        unitsSoldThousandths: item.unitsSold,
        salesCents: item.sales,
        unitsReturnedThousandths: item.unitsReturned,
        returnsCents: item.returns,
        netUnitsThousandths: item.unitsSold - item.unitsReturned,
        netSalesCents: netSales,
        netExcludingVatCents: netExcludingVat,
        cogsCents: canViewCost ? cogs : null,
        grossProfitCents: canViewCost ? netExcludingVat - cogs : null,
      };
    })
    .sort((a, b) => b.netSalesCents - a.netSalesCents || a.name.localeCompare(b.name));
}

function topProducts(products: readonly ProductFigures[]): ProductFigures[] {
  return products.slice(0, 10);
}

function cashierRows(sales: readonly SaleRow[], payments: readonly PaymentRow[]): CashierFigures[] {
  const byName = new Map<string, { bills: number; sales: number; cash: number; card: number }>();
  for (const sale of sales) {
    const item = byName.get(sale.cashier_name) ?? { bills: 0, sales: 0, cash: 0, card: 0 };
    item.bills += 1;
    item.sales += sale.total_cents;
    byName.set(sale.cashier_name, item);
  }
  const cashierBySale = new Map(sales.map((sale) => [sale.id, sale.cashier_name]));
  for (const payment of payments) {
    const name = cashierBySale.get(payment.sale_id);
    if (name === undefined) {
      continue;
    }
    const item = byName.get(name);
    if (!item) {
      continue;
    }
    if (payment.method === 'cash') {
      item.cash += payment.amount_cents;
    } else {
      item.card += payment.amount_cents;
    }
  }
  return [...byName.entries()]
    .map(([name, item]) => ({
      name,
      bills: item.bills,
      salesCents: item.sales,
      cashCents: item.cash,
      cardCents: item.card,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function returnerRows(returns: readonly ReturnRow[]): ReturnerFigures[] {
  const byName = new Map<string, { returns: number; refund: number }>();
  for (const item of returns) {
    const existing = byName.get(item.processed_by_name) ?? { returns: 0, refund: 0 };
    existing.returns += 1;
    existing.refund += item.refund_cents;
    byName.set(item.processed_by_name, existing);
  }
  return [...byName.entries()]
    .map(([name, item]) => ({ name, returns: item.returns, refundCents: item.refund }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

