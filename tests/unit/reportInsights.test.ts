import { describe, expect, it } from 'vitest';
import { changeOf, dashboardInsights } from '../../src/shared/reportInsights';
import type { DashboardView } from '../../src/shared/reportFigures';

function view(overrides: {
  period?: DashboardView['period'];
  netSalesCents: number;
  salesCents: number;
  returnsCents: number;
  previousNetSalesCents: number;
  projectedNetSalesCents: number | null;
  byHour?: { hour: number; bills: number; salesCents: number }[];
  byDay?: { date: string; bills: number; salesCents: number; returnsCents: number; netSalesCents: number }[];
}): DashboardView {
  return {
    period: overrides.period ?? 'today',
    figures: {
      netSalesCents: overrides.netSalesCents,
      salesCents: overrides.salesCents,
      returnsCents: overrides.returnsCents,
      byHour: overrides.byHour ?? [],
      byDay: overrides.byDay ?? [],
    },
    topProducts: [],
    stock: { lines: [], totalValueCents: null, lowStockCount: 0 },
    comparison: {
      label: 'Same time yesterday',
      previous: { netSalesCents: overrides.previousNetSalesCents },
    },
    projectedNetSalesCents: overrides.projectedNetSalesCents,
  } as unknown as DashboardView;
}

describe('change from the previous period', () => {
  it('gives a percentage to one decimal place, and direction', () => {
    expect(changeOf(243_000, 168_000)).toEqual({ direction: 'up', percent: 44.6 });
    expect(changeOf(90, 100)).toEqual({ direction: 'down', percent: -10 });
    expect(changeOf(100, 100)).toEqual({ direction: 'level', percent: 0 });
  });

  it('never shows a percentage against nothing', () => {
    expect(changeOf(0, 0)).toEqual({ direction: 'none', percent: null });
    expect(changeOf(5_000, 0)).toEqual({ direction: 'new', percent: null });
  });
});

describe('what stands out on the dashboard', () => {
  it('explains a rise, the busiest hour, the projection and high returns, most useful first', () => {
    const insights = dashboardInsights(
      view({
        netSalesCents: 243_000,
        salesCents: 368_000,
        returnsCents: 125_000,
        previousNetSalesCents: 168_000,
        projectedNetSalesCents: 353_455,
        byHour: [
          { hour: 13, bills: 1, salesCents: 250_000 },
          { hour: 16, bills: 1, salesCents: 118_000 },
        ],
      }),
    );
    expect(insights).toEqual([
      'Compared with same time yesterday (Rs. 1,680.00), net sales are 44.6% up.',
      'Busiest hour so far: 13:00, Rs. 2,500.00 from 1 bill(s).',
      'At this pace the day will finish near Rs. 3,534.55 net. This is an estimate from sales so far.',
      'Returns are Rs. 1,250.00, more than 10% of sales. Check the reasons on the Returns screen.',
    ]);
  });

  it('says nothing invented on a quiet day', () => {
    const insights = dashboardInsights(
      view({
        netSalesCents: 0,
        salesCents: 0,
        returnsCents: 0,
        previousNetSalesCents: 0,
        projectedNetSalesCents: null,
      }),
    );
    expect(insights).toEqual([]);
  });

  it('describes the best day for a week or a month', () => {
    const insights = dashboardInsights(
      view({
        period: 'week',
        netSalesCents: 779_000,
        salesCents: 1_022_000,
        returnsCents: 243_000,
        previousNetSalesCents: 0,
        projectedNetSalesCents: null,
        byDay: [
          { date: '2026-12-14', bills: 2, salesCents: 486_000, returnsCents: 0, netSalesCents: 486_000 },
          { date: '2026-12-15', bills: 2, salesCents: 168_000, returnsCents: 0, netSalesCents: 168_000 },
        ],
      }),
    );
    expect(insights[0]).toBe('There were no sales in the same period last time to compare with.');
    expect(insights[1]).toBe('Best day so far: 2026-12-14, Rs. 4,860.00 net from 2 bill(s).');
  });
});
