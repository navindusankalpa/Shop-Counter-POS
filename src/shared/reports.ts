import { z } from 'zod';
import { formatBusinessDate } from './day';

/** A date range in Sri Lanka time. Both ends are calendar dates, inclusive. */
export interface DateRange {
  readonly from: string;
  readonly to: string;
}

export interface UtcRange {
  /** Inclusive start, as an ISO UTC timestamp. */
  readonly startIso: string;
  /** Exclusive end, as an ISO UTC timestamp. */
  readonly endIso: string;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_PATTERN = /^\d{4}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export const dateSchema = z
  .string()
  .regex(DATE_PATTERN, 'Enter a date as YYYY-MM-DD.')
  .refine((value) => isRealDate(value), 'Enter a real date.');

export const monthSchema = z
  .string()
  .regex(MONTH_PATTERN, 'Enter a month as YYYY-MM.')
  .refine((value) => Number(value.slice(5)) >= 1 && Number(value.slice(5)) <= 12, 'Enter a real month.');

export function isRealDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  const probe = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  return (
    probe.getUTCFullYear() === year && probe.getUTCMonth() === (month ?? 1) - 1 && probe.getUTCDate() === day
  );
}

/** Calendar date arithmetic in Sri Lanka time (no daylight saving, so a fixed offset is exact). */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const probe = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (day ?? 1) + days));
  return probe.toISOString().slice(0, 10);
}

/** Monday is the first day of the week (docs/07). */
export function weekRange(date: string): DateRange {
  const [year, month, day] = date.split('-').map(Number);
  const weekday = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1)).getUTCDay();
  const offsetToMonday = (weekday + 6) % 7;
  const from = addDays(date, -offsetToMonday);
  return { from, to: addDays(from, 6) };
}

export function monthRange(month: string): DateRange {
  const [year, monthNumber] = month.split('-').map(Number);
  const from = `${String(year).padStart(4, '0')}-${String(monthNumber).padStart(2, '0')}-01`;
  const next = new Date(Date.UTC(year ?? 0, monthNumber ?? 1, 1));
  return { from, to: addDays(next.toISOString().slice(0, 10), -1) };
}

export function previousMonth(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year ?? 0, (monthNumber ?? 1) - 2, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Converts a Sri Lanka date range into the UTC timestamps stored with each record. */
export function utcRangeOf(range: DateRange): UtcRange {
  const start = Date.parse(`${range.from}T00:00:00+05:30`);
  const end = Date.parse(`${range.to}T00:00:00+05:30`) + DAY_MS;
  return { startIso: new Date(start).toISOString(), endIso: new Date(end).toISOString() };
}

/** The Sri Lanka calendar date of a stored UTC timestamp. */
export function colomboDate(iso: string): string {
  return formatBusinessDate(new Date(iso));
}

/** Hour of the day (0 to 23) in Sri Lanka time. */
export function colomboHour(iso: string): number {
  const parts = COLOMBO_HOUR.formatToParts(new Date(iso));
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0');
  return hour === 24 ? 0 : hour;
}

const COLOMBO_HOUR = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo',
  hour: '2-digit',
  hourCycle: 'h23',
});

/** Integer cents to rupees as a number for exports (Power BI reads plain decimals). */
export function rupees(cents: number): number {
  return Number((cents / 100).toFixed(2));
}

export type CsvCell = string | number | boolean | null;

/**
 * One CSV cell. Text starting with = + - @ (or a tab or carriage return) gets a leading
 * apostrophe so a spreadsheet cannot run it as a formula. Numbers are never changed.
 */
export function csvCell(value: CsvCell): string {
  if (value === null) {
    return '';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new RangeError('CSV numbers must be finite.');
    }
    return String(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  const protectedText = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(protectedText)) {
    return `"${protectedText.replace(/"/g, '""')}"`;
  }
  return protectedText;
}

export const CSV_BOM = '\uFEFF';

/** A UTF-8 CSV document with a byte-order mark, so Excel and Power BI read the text correctly. */
export function toCsv(headers: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  const lines = [headers.map((header) => csvCell(header)).join(',')];
  for (const row of rows) {
    if (row.length !== headers.length) {
      throw new RangeError('Every CSV row must have one cell per header.');
    }
    lines.push(row.map((cell) => csvCell(cell)).join(','));
  }
  return `${CSV_BOM}${lines.join('\r\n')}\r\n`;
}

/** The result of an export. Cancelled means the user closed the folder or save dialog. */
export type ExportResult =
  | { readonly cancelled: true }
  | { readonly cancelled: false; readonly paths: readonly string[] };

export const dashboardPeriodSchema = z.object({ period: z.enum(['today', 'week', 'month']) }).strict();
export type DashboardPeriodData = z.output<typeof dashboardPeriodSchema>;

export const reportKindSchema = z.enum(['daily', 'weekly', 'monthly', 'products', 'vat', 'stock']);

/**
 * What to show or export. Daily and weekly take a date, monthly takes YYYY-MM,
 * and products and VAT take a date range. Stock ignores the dates.
 */
export const reportSelectionSchema = z
  .object({
    kind: reportKindSchema,
    date: z.string().max(10),
    to: z.string().max(10).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.kind === 'monthly') {
      if (!monthSchema.safeParse(value.date).success) {
        context.addIssue({ code: 'custom', path: ['date'], message: 'Enter a month as YYYY-MM.' });
      }
      return;
    }
    if (value.kind === 'stock') {
      return;
    }
    if (!dateSchema.safeParse(value.date).success) {
      context.addIssue({ code: 'custom', path: ['date'], message: 'Enter a date as YYYY-MM-DD.' });
    }
    if (value.kind === 'products' || value.kind === 'vat') {
      const to = value.to ?? value.date;
      if (!dateSchema.safeParse(to).success || to < value.date) {
        context.addIssue({ code: 'custom', path: ['to'], message: 'The end date must be a date on or after the start.' });
      }
    }
  });
export type ReportSelectionInput = z.input<typeof reportSelectionSchema>;
export type ReportSelectionData = z.output<typeof reportSelectionSchema>;

/** A Power BI export covers a date range; the end date is inclusive. */
export const powerBiRangeSchema = z
  .object({
    from: dateSchema,
    to: dateSchema,
  })
  .strict()
  .refine((value) => value.to >= value.from, { message: 'The end date must be on or after the start date.', path: ['to'] });
export type PowerBiRangeData = z.output<typeof powerBiRangeSchema>;

/** A projection needs at least this share of the period to have passed; before that it is guesswork. */
export const PROJECTION_MIN_SHARE = 0.1;

/**
 * Scales the sales so far to the whole period, for example a day or a month. Returns null before a tenth
 * of the period has passed, when the estimate would not mean much.
 */
export function projectTotal(soFarCents: number, elapsedMs: number, periodMs: number): number | null {
  if (periodMs <= 0 || elapsedMs <= 0 || elapsedMs / periodMs < PROJECTION_MIN_SHARE) {
    return null;
  }
  return Math.round((soFarCents * periodMs) / elapsedMs);
}
