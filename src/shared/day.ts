import { z } from 'zod';

export interface Denomination {
  readonly cents: number;
  readonly label: string;
}

/** Sri Lankan rupee notes and coins used for the note-by-note cash count. */
export const LKR_DENOMINATIONS: readonly Denomination[] = [
  { cents: 500_000, label: 'Rs. 5,000' },
  { cents: 100_000, label: 'Rs. 1,000' },
  { cents: 50_000, label: 'Rs. 500' },
  { cents: 10_000, label: 'Rs. 100' },
  { cents: 5_000, label: 'Rs. 50' },
  { cents: 2_000, label: 'Rs. 20' },
  { cents: 1_000, label: 'Rs. 10' },
  { cents: 500, label: 'Rs. 5' },
  { cents: 200, label: 'Rs. 2' },
  { cents: 100, label: 'Rs. 1' },
];

const DENOMINATION_CENTS = new Set(LKR_DENOMINATIONS.map((item) => item.cents));

const centsSchema = z
  .number()
  .int('Amount must be a whole number of cents.')
  .min(0, 'Amount cannot be negative.')
  .max(Number.MAX_SAFE_INTEGER, 'Amount is too large.');

export const openDaySchema = z
  .object({
    openingCashCents: centsSchema,
  })
  .strict();
export type OpenDayInput = z.infer<typeof openDaySchema>;

export const cashMovementSchema = z
  .object({
    direction: z.enum(['in', 'out']),
    amountCents: z
      .number()
      .int('Amount must be a whole number of cents.')
      .positive('Amount must be more than zero.')
      .max(Number.MAX_SAFE_INTEGER, 'Amount is too large.'),
    reason: z.string().trim().min(1, 'A reason is required.').max(200, 'Reason is too long.'),
  })
  .strict();
export type CashMovementInput = z.infer<typeof cashMovementSchema>;

export const closeDayCountSchema = z
  .object({
    denominationCents: z
      .number()
      .int('Denomination is not valid.')
      .refine((value) => DENOMINATION_CENTS.has(value), 'Denomination is not valid.'),
    count: z
      .number()
      .int('Count must be a whole number.')
      .min(0, 'Count cannot be negative.')
      .max(1_000_000, 'Count is too large.'),
  })
  .strict();

export const closeDaySchema = z
  .object({
    counts: z
      .array(closeDayCountSchema)
      .max(LKR_DENOMINATIONS.length)
      .superRefine((counts, context) => {
        const seen = new Set<number>();
        for (const item of counts) {
          if (seen.has(item.denominationCents)) {
            context.addIssue({ code: 'custom', message: 'Each denomination can appear only once.' });
            return;
          }
          seen.add(item.denominationCents);
        }
      }),
    closeNote: z.string().trim().max(300, 'Note is too long.').default(''),
  })
  .strict();
export type CloseDayInput = z.input<typeof closeDaySchema>;
export type CloseDayData = z.output<typeof closeDaySchema>;
export type OpenDayData = z.output<typeof openDaySchema>;
export type CashMovementData = z.output<typeof cashMovementSchema>;

export interface CloseCount {
  readonly denominationCents: number;
  readonly count: number;
}

export function countedCashCents(counts: readonly CloseCount[]): number {
  let total = 0;
  for (const item of counts) {
    if (!Number.isSafeInteger(item.denominationCents) || !DENOMINATION_CENTS.has(item.denominationCents)) {
      throw new RangeError('Denomination is not valid.');
    }
    if (!Number.isSafeInteger(item.count) || item.count < 0) {
      throw new RangeError('Count must be a non-negative whole number.');
    }
    total += item.denominationCents * item.count;
    if (!Number.isSafeInteger(total)) {
      throw new RangeError('Counted amount is too large.');
    }
  }
  return total;
}

export function isLkrDenomination(cents: number): boolean {
  return DENOMINATION_CENTS.has(cents);
}

export interface CashMovementView {
  readonly id: number;
  readonly at: string;
  readonly direction: 'in' | 'out';
  readonly amountCents: number;
  readonly reason: string;
  readonly userName: string;
}

export interface BusinessDayView {
  readonly id: number;
  readonly businessDate: string;
  readonly openedAt: string;
  readonly openedByName: string;
  readonly openingCashCents: number;
  readonly salesCount: number;
  readonly totalSalesCents: number;
  readonly cashSalesCents: number;
  readonly cardSalesCents: number;
  readonly paidInCents: number;
  readonly paidOutCents: number;
  readonly cashRefundsCents: number;
  readonly expectedCashCents: number;
  readonly cashMovements: readonly CashMovementView[];
}

export interface ClosedDaySummary {
  readonly id: number;
  readonly businessDate: string;
  readonly openedAt: string;
  readonly openedByName: string;
  readonly openingCashCents: number;
  readonly closedAt: string;
  readonly closedByName: string;
  readonly salesCount: number;
  readonly totalSalesCents: number;
  readonly cashSalesCents: number;
  readonly cardSalesCents: number;
  readonly paidInCents: number;
  readonly paidOutCents: number;
  readonly cashRefundsCents: number;
  readonly expectedCashCents: number;
  readonly countedCashCents: number;
  readonly differenceCents: number;
  readonly closeNote: string;
}

export interface ClosedDayResult extends ClosedDaySummary {
  readonly backupPath: string | null;
}

export interface DayState {
  readonly current: BusinessDayView | null;
  readonly lastClosed: ClosedDaySummary | null;
}

const BUSINESS_DATE_FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Formats the Sri Lanka (Asia/Colombo) calendar date as YYYY-MM-DD. */
export function formatBusinessDate(date: Date): string {
  const parts = BUSINESS_DATE_FORMAT.formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value ?? '0000';
  const month = parts.find((part) => part.type === 'month')?.value ?? '00';
  const day = parts.find((part) => part.type === 'day')?.value ?? '00';
  return `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}
