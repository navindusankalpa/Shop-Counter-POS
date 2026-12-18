import { afterEach, describe, expect, it } from 'vitest';
import { ReportService, type PeriodFigures } from '../../src/main/services/reportService';
import { createReportWorld, type ReportWorld } from './reportSeed';

let world: ReportWorld | null = null;

afterEach(() => {
  world?.db.close();
  world = null;
});

async function seeded(): Promise<ReportWorld> {
  world = await createReportWorld();
  return world;
}

function pick(figures: PeriodFigures, keys: (keyof PeriodFigures)[]): Partial<PeriodFigures> {
  return Object.fromEntries(keys.map((key) => [key, figures[key]])) as Partial<PeriodFigures>;
}

const MONEY_KEYS: (keyof PeriodFigures)[] = [
  'bills',
  'salesCents',
  'salesVatCents',
  'salesTaxableExcludingVatCents',
  'salesExemptCents',
  'discountCents',
  'returnsCount',
  'returnsCents',
  'returnsVatCents',
  'returnsTaxableExcludingVatCents',
  'returnsExemptCents',
  'netSalesCents',
  'netVatCents',
  'netTaxableExcludingVatCents',
  'netExemptCents',
  'netExcludingVatCents',
  'averageBillCents',
  'cashSalesCents',
  'cashRefundsCents',
  'cashAfterRefundsCents',
  'cardSalesCents',
  'cardAfterRefundsCents',
  'cancelledBills',
  'cancelledValueCents',
  'cancelledRefundsCashCents',
  'cogsCents',
  'grossProfitCents',
];

describe('seeded figures, day by day (hand-calculated)', () => {
  it('14 December: two bills, the 11:59 PM sale stays on the 14th', async () => {
    const { reports } = await seeded();
    const day = reports.dailyReport('2026-12-14', true);
    expect(pick(day, MONEY_KEYS)).toEqual({
      bills: 2,
      salesCents: 486_000,
      salesVatCents: 0,
      salesTaxableExcludingVatCents: 486_000,
      salesExemptCents: 0,
      discountCents: 0,
      returnsCount: 0,
      returnsCents: 0,
      returnsVatCents: 0,
      returnsTaxableExcludingVatCents: 0,
      returnsExemptCents: 0,
      netSalesCents: 486_000,
      netVatCents: 0,
      netTaxableExcludingVatCents: 486_000,
      netExemptCents: 0,
      netExcludingVatCents: 486_000,
      averageBillCents: 243_000,
      cashSalesCents: 236_000,
      cashRefundsCents: 0,
      cashAfterRefundsCents: 236_000,
      cardSalesCents: 250_000,
      cardAfterRefundsCents: 250_000,
      cancelledBills: 0,
      cancelledValueCents: 0,
      cancelledRefundsCashCents: 0,
      cogsCents: 380_000,
      grossProfitCents: 106_000,
    });
    expect(day.byHour.find((hour) => hour.bills > 0)).toEqual({ hour: 9, bills: 1, salesCents: 250_000 });
    expect(day.byHour.filter((hour) => hour.bills > 0).map((hour) => hour.hour)).toEqual([9, 23]);
    expect(day.closedDays).toEqual([
      {
        businessDate: '2026-12-14',
        expectedCashCents: 336_000,
        countedCashCents: 336_000,
        differenceCents: 0,
        closeNote: '',
        closedByName: 'Nimal Perera',
      },
    ]);
  });

  it('15 December: exempt fresh milk is kept apart from taxable sales', async () => {
    const { reports } = await seeded();
    const day = reports.dailyReport('2026-12-15', true);
    expect(pick(day, MONEY_KEYS)).toEqual({
      bills: 2,
      salesCents: 168_000,
      salesVatCents: 0,
      salesTaxableExcludingVatCents: 118_000,
      salesExemptCents: 50_000,
      discountCents: 0,
      returnsCount: 0,
      returnsCents: 0,
      returnsVatCents: 0,
      returnsTaxableExcludingVatCents: 0,
      returnsExemptCents: 0,
      netSalesCents: 168_000,
      netVatCents: 0,
      netTaxableExcludingVatCents: 118_000,
      netExemptCents: 50_000,
      netExcludingVatCents: 168_000,
      averageBillCents: 84_000,
      cashSalesCents: 50_000,
      cashRefundsCents: 0,
      cashAfterRefundsCents: 50_000,
      cardSalesCents: 118_000,
      cardAfterRefundsCents: 118_000,
      cancelledBills: 0,
      cancelledValueCents: 0,
      cancelledRefundsCashCents: 0,
      cogsCents: 120_000,
      grossProfitCents: 48_000,
    });
    expect(day.closedDays[0]).toMatchObject({ expectedCashCents: 150_000, differenceCents: 0 });
  });

  it('16 December: VAT switched on at noon, a refund from an earlier sale, and a bill cancelled later', async () => {
    const { reports } = await seeded();
    const day = reports.dailyReport('2026-12-16', true);
    expect(pick(day, MONEY_KEYS)).toEqual({
      bills: 2,
      salesCents: 368_000,
      salesVatCents: 56_136,
      salesTaxableExcludingVatCents: 311_864,
      salesExemptCents: 0,
      discountCents: 0,
      returnsCount: 1,
      returnsCents: 125_000,
      returnsVatCents: 0,
      returnsTaxableExcludingVatCents: 125_000,
      returnsExemptCents: 0,
      netSalesCents: 243_000,
      netVatCents: 56_136,
      netTaxableExcludingVatCents: 186_864,
      netExemptCents: 0,
      netExcludingVatCents: 186_864,
      averageBillCents: 184_000,
      cashSalesCents: 368_000,
      cashRefundsCents: 125_000,
      cashAfterRefundsCents: 243_000,
      cardSalesCents: 0,
      cardAfterRefundsCents: 0,
      // The fresh milk bill was sold today and cancelled on the 17th.
      cancelledBills: 1,
      cancelledValueCents: 50_000,
      cancelledRefundsCashCents: 0,
      cogsCents: 190_000,
      grossProfitCents: -3_136,
    });
    expect(day.byHour.filter((hour) => hour.bills > 0)).toEqual([
      { hour: 13, bills: 1, salesCents: 250_000 },
      { hour: 16, bills: 1, salesCents: 118_000 },
    ]);
    expect(day.closedDays[0]).toMatchObject({
      expectedCashCents: 343_000,
      countedCashCents: 342_000,
      differenceCents: -1_000,
      closeNote: 'Short Rs 10 (test)',
    });
  });

  it('17 December: a bill cancelled today returns its cash, and the drawer still reconciles', async () => {
    const { reports } = await seeded();
    const day = reports.dailyReport('2026-12-17', true);
    expect(pick(day, MONEY_KEYS)).toEqual({
      bills: 0,
      salesCents: 0,
      salesVatCents: 0,
      salesTaxableExcludingVatCents: 0,
      salesExemptCents: 0,
      discountCents: 0,
      returnsCount: 1,
      returnsCents: 118_000,
      returnsVatCents: 0,
      returnsTaxableExcludingVatCents: 118_000,
      returnsExemptCents: 0,
      netSalesCents: -118_000,
      netVatCents: 0,
      netTaxableExcludingVatCents: -118_000,
      netExemptCents: 0,
      netExcludingVatCents: -118_000,
      averageBillCents: 0,
      cashSalesCents: 0,
      cashRefundsCents: 118_000,
      cashAfterRefundsCents: -168_000,
      cardSalesCents: 0,
      cardAfterRefundsCents: 0,
      cancelledBills: 0,
      cancelledValueCents: 0,
      cancelledRefundsCashCents: 50_000,
      cogsCents: 0,
      grossProfitCents: -118_000,
    });
    // Opening 2,000.00 - 1,180.00 - 500.00 cash refunds = 320.00 counted, no difference.
    expect(day.closedDays[0]).toMatchObject({ expectedCashCents: 32_000, countedCashCents: 32_000, differenceCents: 0 });
  });

  it('keeps net sales equal to cash after refunds, card sales and cash refunded on cancelled bills', async () => {
    const { reports } = await seeded();
    for (const date of ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']) {
      const day = reports.dailyReport(date, false);
      expect(day.cashAfterRefundsCents + day.cardAfterRefundsCents + day.cancelledRefundsCashCents).toBe(
        day.netSalesCents,
      );
    }
  });
});

describe('seeded figures, the week and the month', () => {
  it('week 14 to 20 December', async () => {
    const { reports } = await seeded();
    const week = reports.weeklyReport('2026-12-16', true);
    expect(week.range).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    expect(pick(week, MONEY_KEYS)).toEqual({
      bills: 6,
      salesCents: 1_022_000,
      salesVatCents: 56_136,
      salesTaxableExcludingVatCents: 915_864,
      salesExemptCents: 50_000,
      discountCents: 0,
      returnsCount: 2,
      returnsCents: 243_000,
      returnsVatCents: 0,
      returnsTaxableExcludingVatCents: 243_000,
      returnsExemptCents: 0,
      netSalesCents: 779_000,
      netVatCents: 56_136,
      netTaxableExcludingVatCents: 672_864,
      netExemptCents: 50_000,
      netExcludingVatCents: 722_864,
      averageBillCents: 170_333,
      cashSalesCents: 654_000,
      cashRefundsCents: 243_000,
      cashAfterRefundsCents: 361_000,
      cardSalesCents: 368_000,
      cardAfterRefundsCents: 368_000,
      cancelledBills: 1,
      cancelledValueCents: 50_000,
      cancelledRefundsCashCents: 50_000,
      cogsCents: 690_000,
      grossProfitCents: 32_864,
    });
    expect(week.closedDays.map((day) => day.businessDate)).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
    ]);
    expect(week.closedDays.reduce((sum, day) => sum + day.differenceCents, 0)).toBe(-1_000);
  });

  it('daily figures add up to the week', async () => {
    const { reports } = await seeded();
    const days = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'].map((date) =>
      reports.dailyReport(date, true),
    );
    const week = reports.weeklyReport('2026-12-16', true);
    const total = (key: 'salesCents' | 'returnsCents' | 'netSalesCents' | 'netVatCents' | 'cogsCents') =>
      days.reduce((sum, day) => sum + (day[key] ?? 0), 0);
    expect(total('salesCents')).toBe(week.salesCents);
    expect(total('returnsCents')).toBe(week.returnsCents);
    expect(total('netSalesCents')).toBe(week.netSalesCents);
    expect(total('netVatCents')).toBe(week.netVatCents);
    expect(total('cogsCents')).toBe(week.cogsCents);
  });

  it('December matches the week, because all the seeded trading is in those four days', async () => {
    const { reports } = await seeded();
    const month = reports.monthlyReport('2026-12', true);
    const week = reports.weeklyReport('2026-12-16', true);
    expect(month.current.range).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(pick(month.current, MONEY_KEYS)).toEqual(pick(week, MONEY_KEYS));
  });

  it('November has no trading, so the comparison shows December against nothing', async () => {
    const { reports } = await seeded();
    const month = reports.monthlyReport('2026-12', true);
    expect(month.previous.range).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(month.previous.salesCents).toBe(0);
    expect(month.previous.bills).toBe(0);
    expect(month.previous.grossProfitCents).toBe(0);
  });
});

describe('seeded figures, products, VAT, stock and cashiers', () => {
  it('product lines for the week, with cost of goods net of restocked returns', async () => {
    const { reports } = await seeded();
    const products = reports.productsReport({ from: '2026-12-14', to: '2026-12-20' }, true);
    expect(products.map((product) => product.name)).toEqual(['Samba Rice 5kg', 'Milk Powder 400g', 'Fresh Milk 1L']);
    expect(products[0]).toMatchObject({
      unitsSoldThousandths: 4_000,
      salesCents: 500_000,
      unitsReturnedThousandths: 1_000,
      returnsCents: 125_000,
      netUnitsThousandths: 3_000,
      netSalesCents: 375_000,
      netExcludingVatCents: 336_864,
      cogsCents: 300_000,
      grossProfitCents: 36_864,
    });
    expect(products[1]).toMatchObject({
      unitsSoldThousandths: 4_000,
      salesCents: 472_000,
      unitsReturnedThousandths: 1_000,
      returnsCents: 118_000,
      netSalesCents: 354_000,
      netExcludingVatCents: 336_000,
      cogsCents: 360_000,
      grossProfitCents: -24_000,
    });
    expect(products[2]).toMatchObject({
      unitsSoldThousandths: 1_000,
      salesCents: 50_000,
      netSalesCents: 50_000,
      cogsCents: 30_000,
      grossProfitCents: 20_000,
    });
    const gross = products.reduce((sum, product) => sum + (product.grossProfitCents ?? 0), 0);
    expect(gross).toBe(week().grossProfitCents);
    function week(): PeriodFigures {
      return reports.weeklyReport('2026-12-16', true);
    }
  });

  it('VAT report for the week: taxable excluding VAT, VAT, exempt and total', async () => {
    const { reports } = await seeded();
    const vat = reports.vatReport({ from: '2026-12-14', to: '2026-12-20' });
    expect(vat).toMatchObject({
      taxableExcludingVatCents: 672_864,
      vatCents: 56_136,
      exemptCents: 50_000,
      totalCents: 779_000,
    });
    expect(vat.taxableExcludingVatCents + vat.vatCents + vat.exemptCents).toBe(vat.totalCents);
  });

  it('VAT report for the 16th: the VAT on today is only from the sales after noon', async () => {
    const { reports } = await seeded();
    expect(reports.vatReport({ from: '2026-12-16', to: '2026-12-16' })).toMatchObject({
      taxableExcludingVatCents: 186_864,
      vatCents: 56_136,
      exemptCents: 0,
      totalCents: 243_000,
    });
  });

  it('stock on hand and its value at cost, with the low-stock flag', async () => {
    const { reports } = await seeded();
    const stock = reports.stock(true);
    const byName = new Map(stock.lines.map((line) => [line.name, line]));
    expect(byName.get('Samba Rice 5kg')).toMatchObject({ stockThousandths: 7_000, valueCents: 700_000, low: false });
    expect(byName.get('Milk Powder 400g')).toMatchObject({ stockThousandths: 6_000, valueCents: 540_000, low: false });
    expect(byName.get('Fresh Milk 1L')).toMatchObject({ stockThousandths: 4_000, valueCents: 120_000, low: true });
    expect(stock.totalValueCents).toBe(1_360_000);
    expect(stock.lowStockCount).toBe(1);
  });

  it('cashier totals list the sales by who took them, with cash and card split', async () => {
    const { reports } = await seeded();
    const week = reports.weeklyReport('2026-12-16', true);
    expect(week.cashiers).toEqual([
      { name: 'Kamala Silva', bills: 6, salesCents: 1_022_000, cashCents: 654_000, cardCents: 368_000 },
    ]);
    expect(week.returners).toEqual([{ name: 'Nimal Perera', returns: 2, refundCents: 243_000 }]);
  });
});

describe('dashboard uses the same figures as the reports', () => {
  it('today, this week and this month agree with the matching report', async () => {
    const { db, reports } = await seeded();
    const atNoonOnThe16th = new ReportService(db, { now: () => new Date('2026-12-16T09:30:00.000Z') });
    const today = atNoonOnThe16th.dashboard('today', true);
    expect(today.figures).toEqual(reports.dailyReport('2026-12-16', true));
    expect(today.topProducts.map((product) => [product.name, product.netSalesCents])).toEqual([
      ['Samba Rice 5kg', 125_000],
      ['Milk Powder 400g', 118_000],
    ]);

    const week = atNoonOnThe16th.dashboard('week', true);
    expect(week.figures).toEqual(reports.weeklyReport('2026-12-16', true));
    expect(week.topProducts.map((product) => [product.name, product.netSalesCents])).toEqual([
      ['Samba Rice 5kg', 375_000],
      ['Milk Powder 400g', 354_000],
      ['Fresh Milk 1L', 50_000],
    ]);

    const month = atNoonOnThe16th.dashboard('month', true);
    expect(month.figures.salesCents).toBe(reports.monthlyReport('2026-12', true).current.salesCents);
    expect(month.stock.totalValueCents).toBe(1_360_000);
  });

  it('hides gross profit, cost of goods and stock value from users without cost.view', async () => {
    const { db, reports } = await seeded();
    const hidden = new ReportService(db, { now: () => new Date('2026-12-16T09:30:00.000Z') });
    const today = hidden.dashboard('today', false);
    expect(today.figures.grossProfitCents).toBeNull();
    expect(today.figures.cogsCents).toBeNull();
    expect(today.figures.netSalesCents).toBe(243_000);
    expect(today.stock.totalValueCents).toBeNull();
    expect(today.stock.lines[0]?.costCents).toBeNull();
    expect(reports.weeklyReport('2026-12-16', false).grossProfitCents).toBeNull();
  });
});

describe('dashboard compares with the same elapsed time in the previous period', () => {
  // Now is 16 December 16:30 Sri Lanka time (11:00 UTC). Sales on 16 December so far are 368,000 cents.
  // On 15 December up to 16:30 there were two bills, 500.00 and 1,180.00, so 168,000 cents.
  const NOON_LIKE = new Date('2026-12-16T11:00:00.000Z');

  it('compares today with yesterday up to the same time, not the whole of yesterday', async () => {
    const { db } = await seeded();
    const at = new ReportService(db, { now: () => NOON_LIKE });
    const today = at.dashboard('today', true);
    expect(today.comparison.label).toBe('Same time yesterday');
    expect(today.comparison.previousStartIso).toBe('2026-12-14T18:30:00.000Z');
    expect(today.comparison.previousEndIso).toBe('2026-12-15T11:00:00.000Z');
    expect(today.figures.bills).toBe(2);
    expect(today.figures.salesCents).toBe(368_000);
    expect(today.comparison.previous).toMatchObject({ bills: 2, salesCents: 168_000 });
  });

  it('projects the day from the sales so far, and only once a tenth of the period has passed', async () => {
    const { db } = await seeded();
    const at = new ReportService(db, { now: () => NOON_LIKE });
    const today = at.dashboard('today', true);
    // Net sales 243,000 cents over 16.5 of 24 hours: 243,000 x 24 / 16.5 = 353,454.5, rounded to 353,455.
    expect(today.projectedNetSalesCents).toBe(353_455);

    const early = new ReportService(db, { now: () => new Date('2026-12-15T20:00:00.000Z') });
    expect(early.dashboard('today', true).projectedNetSalesCents).toBeNull();
  });

  it('compares the week with the same point last week, and shows zero when there is nothing to compare', async () => {
    const { db } = await seeded();
    const at = new ReportService(db, { now: () => NOON_LIKE });
    const week = at.dashboard('week', true);
    expect(week.comparison.label).toBe('Same point last week');
    expect(week.comparison.previousStartIso).toBe('2026-12-06T18:30:00.000Z');
    expect(week.comparison.previous).toMatchObject({ bills: 0, salesCents: 0 });
  });

  it('compares the month with the same point last month, using the length of that month', async () => {
    const { db } = await seeded();
    const at = new ReportService(db, { now: () => NOON_LIKE });
    const month = at.dashboard('month', true);
    expect(month.comparison.label).toBe('Same point last month');
    expect(month.comparison.previousStartIso).toBe('2026-10-31T18:30:00.000Z');
    expect(month.comparison.previous).toMatchObject({ bills: 0, salesCents: 0 });
  });
});