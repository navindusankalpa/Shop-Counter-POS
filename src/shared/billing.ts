import { z } from 'zod';
import type { VatPriceMode } from './money';

export const MAX_BILL_LINES = 200;
export const MAX_PAYMENTS = 2;

const centsSchema = z
  .number()
  .int('Amount must be a whole number of cents.')
  .min(0, 'Amount cannot be negative.')
  .max(Number.MAX_SAFE_INTEGER, 'Amount is too large.');

const positiveCentsSchema = z
  .number()
  .int('Amount must be a whole number of cents.')
  .positive('Amount must be more than zero.')
  .max(Number.MAX_SAFE_INTEGER, 'Amount is too large.');

export const heldBillItemSchema = z
  .object({
    productId: z.number().int().positive('Choose a product.'),
    quantityThousandths: z
      .number()
      .int('Quantity must be a whole number of thousandths.')
      .positive('Quantity must be more than zero.')
      .max(Number.MAX_SAFE_INTEGER, 'Quantity is too large.'),
    itemDiscountCents: centsSchema.default(0),
    unitPriceCents: positiveCentsSchema.optional(),
  })
  .strict();
export type HeldBillItem = z.output<typeof heldBillItemSchema>;

function noDuplicateProducts(
  items: readonly { readonly productId: number }[],
  context: z.RefinementCtx,
): void {
  const seen = new Set<number>();
  for (const item of items) {
    if (seen.has(item.productId)) {
      context.addIssue({
        code: 'custom',
        message: 'Each product can appear only once on a bill.',
      });
      return;
    }
    seen.add(item.productId);
  }
}

export const saveOpenBillSchema = z
  .object({
    items: z.array(heldBillItemSchema).max(MAX_BILL_LINES, 'Too many items on one bill.'),
    billDiscountCents: centsSchema.default(0),
  })
  .strict()
  .superRefine((value, context) => noDuplicateProducts(value.items, context));
export type SaveOpenBillInput = z.input<typeof saveOpenBillSchema>;
export type SaveOpenBillData = z.output<typeof saveOpenBillSchema>;

export const holdBillSchema = z
  .object({
    label: z.string().trim().max(60, 'Label is too long.').default(''),
  })
  .strict();
export type HoldBillInput = z.input<typeof holdBillSchema>;
export type HoldBillData = z.output<typeof holdBillSchema>;

export const heldBillIdSchema = z
  .object({
    heldBillId: z.number().int().positive(),
  })
  .strict();
export type HeldBillIdInput = z.infer<typeof heldBillIdSchema>;

export const cashPaymentSchema = z
  .object({
    method: z.literal('cash'),
    amountCents: positiveCentsSchema,
    tenderedCents: centsSchema,
  })
  .strict();

export const cardPaymentSchema = z
  .object({
    method: z.literal('card'),
    amountCents: positiveCentsSchema,
  })
  .strict();

export const paymentInputSchema = z.discriminatedUnion('method', [
  cashPaymentSchema,
  cardPaymentSchema,
]);
export type PaymentInput = z.infer<typeof paymentInputSchema>;

export const createSaleSchema = z
  .object({
    clientRequestId: z
      .string()
      .trim()
      .min(1, 'A sale request id is required.')
      .max(100, 'Sale request id is too long.'),
    items: z
      .array(heldBillItemSchema)
      .min(1, 'Add at least one product to the bill.')
      .max(MAX_BILL_LINES, 'Too many items on one bill.'),
    billDiscountCents: centsSchema.default(0),
    payments: z.array(paymentInputSchema).max(MAX_PAYMENTS, 'Too many payments.'),
    discountApprovalPin: z
      .string()
      .regex(/^\d{6}$/, 'PIN must be exactly 6 digits.')
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    noDuplicateProducts(value.items, context);
    const methods = new Set<string>();
    for (const payment of value.payments) {
      if (methods.has(payment.method)) {
        context.addIssue({
          code: 'custom',
          message: 'Each payment method can appear only once.',
        });
        return;
      }
      methods.add(payment.method);
    }
  });
export type CreateSaleInput = z.input<typeof createSaleSchema>;
export type CreateSaleData = z.output<typeof createSaleSchema>;

export const lookupProductsSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1, 'Enter a barcode or product name.')
      .max(64, 'Search text is too long.'),
  })
  .strict();
export type LookupProductsInput = z.infer<typeof lookupProductsSchema>;
export type LookupProductsData = z.output<typeof lookupProductsSchema>;

export interface SellableProduct {
  readonly id: number;
  readonly name: string;
  readonly receiptName: string;
  readonly barcode: string;
  readonly unit: string;
  readonly weighed: boolean;
  readonly priceCents: number;
  readonly vatExempt: boolean;
  readonly stockThousandths: number;
}

export interface BillLineView {
  readonly productId: number;
  readonly name: string;
  readonly receiptName: string;
  readonly unit: string;
  readonly weighed: boolean;
  readonly quantityThousandths: number;
  readonly listPriceCents: number;
  readonly listPriceOverridden: boolean;
  readonly itemDiscountCents: number;
  readonly billDiscountCents: number;
  readonly netCents: number;
  readonly vatExempt: boolean;
  readonly vatCents: number;
  readonly totalCents: number;
  readonly valueExcludingVatCents: number;
  readonly stockThousandths: number;
  readonly active: boolean;
}

export interface BillView {
  readonly lines: readonly BillLineView[];
  readonly grossCents: number;
  readonly itemDiscountTotalCents: number;
  readonly billDiscountCents: number;
  readonly discountTotalCents: number;
  readonly netCents: number;
  readonly taxableNetCents: number;
  readonly vatCents: number;
  readonly totalCents: number;
  readonly valueExcludingVatCents: number;
  readonly vatEnabled: boolean;
  readonly vatRateBps: number;
  readonly vatPriceMode: VatPriceMode;
}

export interface BillingState {
  readonly bill: BillView | null;
  readonly dayOpen: boolean;
  readonly heldBillsCount: number;
}

export interface HeldBillSummary {
  readonly id: number;
  readonly label: string;
  readonly itemCount: number;
  readonly totalCents: number;
  readonly heldAt: string;
  readonly cashierName: string;
}

export interface SaleLineView {
  readonly productId: number;
  readonly productName: string;
  readonly receiptName: string;
  readonly unit: string;
  readonly weighed: boolean;
  readonly quantityThousandths: number;
  readonly listPriceCents: number;
  readonly paidUnitPriceCents: number;
  readonly itemDiscountCents: number;
  readonly billDiscountCents: number;
  readonly netCents: number;
  readonly vatExempt: boolean;
  readonly vatCents: number;
  readonly totalCents: number;
  readonly valueExcludingVatCents: number;
}

export interface SalePaymentView {
  readonly method: 'cash' | 'card';
  readonly amountCents: number;
  readonly tenderedCents: number | null;
  readonly changeCents: number;
}

export interface SaleResult {
  readonly saleId: number;
  readonly billNumber: string;
  readonly checkCode: string;
  readonly soldAt: string;
  readonly cashierName: string;
  readonly lines: readonly SaleLineView[];
  readonly grossCents: number;
  readonly itemDiscountTotalCents: number;
  readonly billDiscountCents: number;
  readonly discountTotalCents: number;
  readonly netCents: number;
  readonly taxableNetCents: number;
  readonly vatCents: number;
  readonly totalCents: number;
  readonly valueExcludingVatCents: number;
  readonly vatEnabled: boolean;
  readonly vatRateBps: number;
  readonly vatPriceMode: VatPriceMode;
  readonly payments: readonly SalePaymentView[];
  readonly changeCents: number;
}

export interface DiscardResult {
  readonly discarded: boolean;
}

export interface RecentSale {
  readonly saleId: number;
  readonly billNumber: string;
  readonly soldAt: string;
  readonly cashierName: string;
  readonly totalCents: number;
  readonly cancelReason: string | null;
}

export interface SaleHistory {
  readonly sale: SaleResult;
  readonly startedAt: string | null;
  readonly endedAt: string;
  readonly cancelReason: string | null;
}

const searchDateSchema = z
  .string()
  .regex(/^(\d{4}-\d{2}-\d{2})?$/, 'Enter a date as year-month-day.');

const searchTimeSchema = z
  .string()
  .regex(/^(\d{2}:\d{2})?$/, 'Enter a time as hours:minutes.');

export const receiptSearchSchema = z
  .object({
    billNumber: z.string().trim().max(20, 'Bill ID is too long.').default(''),
    date: searchDateSchema.default(''),
    fromTime: searchTimeSchema.default(''),
    toTime: searchTimeSchema.default(''),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.fromTime !== '' && value.toTime !== '' && value.fromTime > value.toTime) {
      context.addIssue({
        code: 'custom',
        path: ['toTime'],
        message: 'The end time must be after the start time.',
      });
    }
  });
export type ReceiptSearchInput = z.input<typeof receiptSearchSchema>;
export type ReceiptSearchData = z.output<typeof receiptSearchSchema>;

export const saleHistoryInputSchema = z.object({ saleId: z.number().int().positive() }).strict();
export type SaleHistoryInput = z.input<typeof saleHistoryInputSchema>;
