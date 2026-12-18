import type { DateRange } from './reports';

export interface ProductFigures {
  readonly productId: number;
  readonly name: string;
  readonly unitsSoldThousandths: number;
  readonly salesCents: number;
  readonly unitsReturnedThousandths: number;
  readonly returnsCents: number;
  readonly netUnitsThousandths: number;
  readonly netSalesCents: number;
  readonly netExcludingVatCents: number;
  readonly cogsCents: number | null;
  readonly grossProfitCents: number | null;
}

export interface DayFigures {
  readonly date: string;
  readonly bills: number;
  readonly salesCents: number;
  readonly returnsCents: number;
  readonly netSalesCents: number;
}

export interface HourFigures {
  readonly hour: number;
  readonly bills: number;
  readonly salesCents: number;
}

export interface CashierFigures {
  readonly name: string;
  readonly bills: number;
  readonly salesCents: number;
  readonly cashCents: number;
  readonly cardCents: number;
}

export interface ReturnerFigures {
  readonly name: string;
  readonly returns: number;
  readonly refundCents: number;
}

export interface ClosedDayFigures {
  readonly businessDate: string;
  readonly expectedCashCents: number;
  readonly countedCashCents: number;
  readonly differenceCents: number;
  readonly closeNote: string;
  readonly closedByName: string;
}

/**
 * Every figure on the dashboard, the reports and the exports comes from here, so the
 * three always agree. Money is in integer cents.
 *
 * Definitions (docs/07):
 * - A bill is cancelled when a return took back everything on it. Cancelled bills are left
 *   out of sales and out of returns, and are shown on their own line, together with the cash
 *   refunded on them (that cash has left the drawer, so it still reconciles with day close).
 * - Returns count the refunds dated in the period, even when the sale was earlier.
 * - Net sales = sales - returns. VAT = VAT on sales - VAT on returns.
 * - Gross profit = net sales excluding VAT - cost of goods sold, net of goods put back into stock.
 */
export interface PeriodFigures {
  readonly range: DateRange;
  readonly bills: number;
  readonly salesCents: number;
  readonly salesVatCents: number;
  readonly salesTaxableExcludingVatCents: number;
  readonly salesExemptCents: number;
  readonly discountCents: number;
  readonly returnsCount: number;
  readonly returnsCents: number;
  readonly returnsVatCents: number;
  readonly returnsTaxableExcludingVatCents: number;
  readonly returnsExemptCents: number;
  readonly netSalesCents: number;
  readonly netVatCents: number;
  readonly netTaxableExcludingVatCents: number;
  readonly netExemptCents: number;
  readonly netExcludingVatCents: number;
  readonly averageBillCents: number;
  readonly cashSalesCents: number;
  readonly cashRefundsCents: number;
  readonly cashAfterRefundsCents: number;
  readonly cardSalesCents: number;
  readonly cardAfterRefundsCents: number;
  readonly cancelledBills: number;
  readonly cancelledValueCents: number;
  readonly cancelledRefundsCashCents: number;
  readonly cogsCents: number | null;
  readonly grossProfitCents: number | null;
  readonly byHour: readonly HourFigures[];
  readonly byDay: readonly DayFigures[];
  readonly products: readonly ProductFigures[];
  readonly cashiers: readonly CashierFigures[];
  readonly returners: readonly ReturnerFigures[];
  readonly closedDays: readonly ClosedDayFigures[];
}

export interface StockLine {
  readonly productId: number;
  readonly name: string;
  readonly unit: string;
  readonly stockThousandths: number;
  readonly lowStockLevelThousandths: number;
  readonly low: boolean;
  readonly costCents: number | null;
  readonly valueCents: number | null;
}

export interface StockFigures {
  readonly lines: readonly StockLine[];
  readonly totalValueCents: number | null;
  readonly lowStockCount: number;
}

/** The same elapsed time in the previous period, so the comparison is like for like. */
export interface DashboardComparison {
  readonly label: string;
  readonly previousRange: DateRange;
  readonly previousStartIso: string;
  readonly previousEndIso: string;
  readonly previous: PeriodFigures;
}

export interface DashboardView {
  readonly period: 'today' | 'week' | 'month';
  readonly figures: PeriodFigures;
  readonly topProducts: readonly ProductFigures[];
  readonly stock: StockFigures;
  readonly comparison: DashboardComparison;
  /** Net sales projected to the end of the period, or null before a tenth of the period has passed. */
  readonly projectedNetSalesCents: number | null;
}

export interface MonthlyReport {
  readonly month: string;
  readonly current: PeriodFigures;
  readonly previous: PeriodFigures;
}

export interface VatFigures {
  readonly range: DateRange;
  readonly taxableExcludingVatCents: number;
  readonly vatCents: number;
  readonly exemptCents: number;
  readonly totalCents: number;
  readonly salesTaxableExcludingVatCents: number;
  readonly salesVatCents: number;
  readonly salesExemptCents: number;
  readonly salesTotalCents: number;
  readonly returnsTaxableExcludingVatCents: number;
  readonly returnsVatCents: number;
  readonly returnsExemptCents: number;
  readonly returnsTotalCents: number;
}
