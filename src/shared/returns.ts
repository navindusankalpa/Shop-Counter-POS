import { z } from 'zod';
import { roundHalfUpRatio } from './money';

/** Same check-code alphabet as the receipt barcode (no I, L, O, 0 or 1). */
const RECEIPT_CODE_PATTERN = /^(\d{6})-([2-9A-HJ-KM-NP-Z]{4})$/;
const BILL_NUMBER_PATTERN = /^(?:B-)?(\d{1,6})$/i;

export type SaleLookup =
  | { readonly kind: 'receipt'; readonly billNumber: string; readonly checkCode: string }
  | { readonly kind: 'bill'; readonly billNumber: string };

/**
 * Reads a scanned receipt barcode (000482-7Q4K) or a typed bill number (B-000482, 482).
 * Returns null when the text is neither.
 */
export function parseSaleLookup(input: string): SaleLookup | null {
  const trimmed = input.trim().toUpperCase();
  const receipt = RECEIPT_CODE_PATTERN.exec(trimmed);
  if (receipt) {
    return {
      kind: 'receipt',
      billNumber: `B-${receipt[1]}`,
      checkCode: receipt[2] ?? '',
    };
  }
  const bill = BILL_NUMBER_PATTERN.exec(trimmed);
  if (bill) {
    return { kind: 'bill', billNumber: `B-${(bill[1] ?? '').padStart(6, '0')}` };
  }
  return null;
}

export interface CumulativeRefundInput {
  /** The amount paid for the whole sale line, after discounts. */
  readonly lineTotalCents: number;
  readonly soldQuantityThousandths: number;
  /** Quantity returned on this line once this return is included. */
  readonly returnedAfterThousandths: number;
  /** Refund already paid for this line by earlier returns. */
  readonly refundedSoFarCents: number;
}

/**
 * Refund for one return, computed as the cumulative refund minus what was already
 * refunded, so partial returns always add up to exactly the amount paid.
 */
export function cumulativeRefund(input: CumulativeRefundInput): number {
  if (!Number.isSafeInteger(input.soldQuantityThousandths) || input.soldQuantityThousandths <= 0) {
    throw new RangeError('Sold quantity must be positive.');
  }
  if (
    !Number.isSafeInteger(input.returnedAfterThousandths) ||
    input.returnedAfterThousandths < 0 ||
    input.returnedAfterThousandths > input.soldQuantityThousandths
  ) {
    throw new RangeError('Returned quantity cannot be more than was sold.');
  }
  const cumulative = roundHalfUpRatio(
    BigInt(input.lineTotalCents) * BigInt(input.returnedAfterThousandths),
    BigInt(input.soldQuantityThousandths),
  );
  const refund = cumulative - input.refundedSoFarCents;
  if (refund < 0) {
    throw new RangeError('Refund cannot be negative.');
  }
  return refund;
}

export const findSaleSchema = z
  .object({
    query: z.string().trim().min(1, 'Scan the receipt or type the bill number.').max(20, 'Search text is too long.'),
    manual: z.boolean().default(false),
  })
  .strict();
export type FindSaleInput = z.input<typeof findSaleSchema>;
export type FindSaleData = z.output<typeof findSaleSchema>;

export const saleIdSchema = z.object({ saleId: z.number().int().positive() }).strict();

export const createReturnSchema = z
  .object({
    saleId: z.number().int().positive(),
    clientRequestId: z
      .string()
      .trim()
      .min(1, 'A return request id is required.')
      .max(100, 'Return request id is too long.'),
    reason: z.string().trim().min(1, 'Enter the reason for the return.').max(200, 'Reason is too long.'),
    lines: z
      .array(
        z
          .object({
            saleLineId: z.number().int().positive(),
            quantityThousandths: z
              .number()
              .int('Quantity must be a whole number of thousandths.')
              .positive('Enter a quantity to return.')
              .max(Number.MAX_SAFE_INTEGER),
            restock: z.boolean(),
          })
          .strict(),
      )
      .min(1, 'Choose at least one item to return.')
      .max(200, 'Too many items on one return.'),
  })
  .strict()
  .superRefine((value, context) => {
    const seen = new Set<number>();
    for (const line of value.lines) {
      if (seen.has(line.saleLineId)) {
        context.addIssue({ code: 'custom', message: 'Each item can appear only once on a return.' });
        return;
      }
      seen.add(line.saleLineId);
    }
  });
export type CreateReturnInput = z.input<typeof createReturnSchema>;
export type CreateReturnData = z.output<typeof createReturnSchema>;

export interface SaleForReturnLine {
  readonly saleLineId: number;
  readonly productId: number;
  readonly productName: string;
  readonly receiptName: string;
  readonly unit: string;
  readonly weighed: boolean;
  readonly soldQuantityThousandths: number;
  readonly returnedQuantityThousandths: number;
  readonly remainingQuantityThousandths: number;
  readonly paidUnitPriceCents: number;
  readonly lineTotalCents: number;
  readonly refundedCents: number;
}

export interface SaleForReturn {
  readonly saleId: number;
  readonly billNumber: string;
  readonly checkCode: string;
  readonly soldAt: string;
  readonly cashierName: string;
  readonly vatEnabled: boolean;
  readonly vatRateBps: number;
  readonly totalCents: number;
  readonly refundedCents: number;
  readonly fullyReturned: boolean;
  /** True when the sale was found by its barcode check code, false for a manual search. */
  readonly codeChecked: boolean;
  readonly taxInvoiceSerial: string | null;
  readonly lines: readonly SaleForReturnLine[];
}

export interface ReturnResult {
  readonly returnId: number;
  readonly returnNumber: string;
  readonly saleId: number;
  readonly billNumber: string;
  readonly createdAt: string;
  readonly reason: string;
  readonly processedByName: string;
  readonly cancelsSale: boolean;
  readonly refundCents: number;
  readonly refundVatCents: number;
  readonly refundValueExcludingVatCents: number;
  readonly lines: readonly {
    readonly productName: string;
    readonly quantityThousandths: number;
    readonly refundCents: number;
    readonly restock: boolean;
  }[];
}

export interface ReturnSummary {
  readonly returnId: number;
  readonly returnNumber: string;
  readonly billNumber: string;
  readonly createdAt: string;
  readonly refundCents: number;
  readonly processedByName: string;
}

export const returnIdSchema = z.object({ returnId: z.number().int().positive() }).strict();
export type ReturnIdData = z.output<typeof returnIdSchema>;
