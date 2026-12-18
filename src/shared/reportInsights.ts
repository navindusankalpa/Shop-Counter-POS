import { formatCents } from './money';
import type { DashboardView } from './reportFigures';

/** Returns above this share of sales are called out on the dashboard. */
export const HIGH_RETURNS_SHARE = 0.1;

export type ChangeDirection = 'up' | 'down' | 'level' | 'new' | 'none';

export interface Change {
  readonly direction: ChangeDirection;
  /** Percentage change to one decimal place, or null when there is nothing to compare with. */
  readonly percent: number | null;
}

/**
 * Change from the previous figure to the current one. Shows "new" when the previous period had nothing
 * and "none" when neither period had anything, so a zero never shows as a percentage.
 */
export function changeOf(current: number, previous: number): Change {
  if (previous === 0) {
    return current === 0 ? { direction: 'none', percent: null } : { direction: 'new', percent: null };
  }
  const percent = Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
  if (percent === 0) {
    return { direction: 'level', percent: 0 };
  }
  return { direction: percent > 0 ? 'up' : 'down', percent };
}

/** Short plain sentences about what the figures show. Up to four, most useful first. */
export function dashboardInsights(view: DashboardView): string[] {
  const insights: string[] = [];
  const { figures, comparison } = view;
  const change = changeOf(figures.netSalesCents, comparison.previous.netSalesCents);
  if (change.direction === 'up' || change.direction === 'down') {
    const word = change.direction === 'up' ? 'up' : 'down';
    const basis = comparison.label.toLowerCase();
    const previous = formatCents(comparison.previous.netSalesCents);
    insights.push(`Compared with ${basis} (${previous}), net sales are ${Math.abs(change.percent ?? 0)}% ${word}.`);
  } else if (change.direction === 'level') {
    insights.push('Net sales are level with the same period last time.');
  } else if (change.direction === 'new') {
    insights.push('There were no sales in the same period last time to compare with.');
  }

  const busiest = busiestPeriod(view);
  if (busiest !== null) {
    insights.push(busiest);
  }

  if (view.projectedNetSalesCents !== null && figures.netSalesCents > 0) {
    insights.push(
      `At this pace the ${periodWord(view.period)} will finish near ${formatCents(view.projectedNetSalesCents)} net. This is an estimate from sales so far.`,
    );
  }

  if (figures.salesCents > 0 && figures.returnsCents / figures.salesCents > HIGH_RETURNS_SHARE) {
    insights.push(
      `Returns are ${formatCents(figures.returnsCents)}, more than ${Math.round(HIGH_RETURNS_SHARE * 100)}% of sales. Check the reasons on the Returns screen.`,
    );
  }

  return insights.slice(0, 4);
}

function periodWord(period: DashboardView['period']): string {
  return period === 'today' ? 'day' : period === 'week' ? 'week' : 'month';
}

/** The busiest hour (today) or day (week or month), by sales. Null when nothing was sold. */
function busiestPeriod(view: DashboardView): string | null {
  const { figures } = view;
  if (view.period === 'today') {
    const best = maxBy(figures.byHour, (hour) => hour.salesCents);
    if (best === null || best.salesCents === 0) {
      return null;
    }
    return `Busiest hour so far: ${String(best.hour).padStart(2, '0')}:00, ${formatCents(best.salesCents)} from ${best.bills} bill(s).`;
  }
  const best = maxBy(figures.byDay, (day) => day.netSalesCents);
  if (best === null || best.netSalesCents <= 0) {
    return null;
  }
  return `Best day so far: ${best.date}, ${formatCents(best.netSalesCents)} net from ${best.bills} bill(s).`;
}

function maxBy<T>(items: readonly T[], value: (item: T) => number): T | null {
  let best: T | null = null;
  for (const item of items) {
    if (best === null || value(item) > value(best)) {
      best = item;
    }
  }
  return best;
}
