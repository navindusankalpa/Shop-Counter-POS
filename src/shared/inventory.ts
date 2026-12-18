import { z } from 'zod';

export const RECEIPT_NAME_MAX_LENGTH = 32;
export const RECEIPT_CODE_PATTERN = /^\d{6}-[0-9A-Za-z]{4}$/;
export const GENERATED_BARCODE_PATTERN = /^200\d{9}$/;

export function shortenReceiptName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length <= RECEIPT_NAME_MAX_LENGTH) {
    return trimmed;
  }
  return trimmed.slice(0, RECEIPT_NAME_MAX_LENGTH).trimEnd();
}

export function isValidProductBarcode(value: string): boolean {
  return (
    value.length >= 4 &&
    value.length <= 64 &&
    /^[A-Za-z0-9._-]+$/.test(value) &&
    !RECEIPT_CODE_PATTERN.test(value)
  );
}

const productNameSchema = z
  .string()
  .trim()
  .min(1, 'Product name is required.')
  .max(100, 'Product name is too long.');

export const receiptNameSchema = z
  .string()
  .trim()
  .min(1, 'Receipt name is required.')
  .max(RECEIPT_NAME_MAX_LENGTH, 'Receipt name can be at most 32 characters.');

const barcodeSchema = z
  .string()
  .trim()
  .max(64, 'Barcode is too long.')
  .superRefine((value, context) => {
    if (value === '') {
      return;
    }
    if (RECEIPT_CODE_PATTERN.test(value)) {
      context.addIssue({
        code: 'custom',
        message: 'Product barcode cannot look like a receipt code (000482-7Q4K).',
      });
      return;
    }
    if (!isValidProductBarcode(value)) {
      context.addIssue({
        code: 'custom',
        message: 'Enter a barcode of 4 to 64 printable characters without spaces.',
      });
    }
  });

const categoryNameSchema = z
  .string()
  .trim()
  .min(1, 'Category name is required.')
  .max(60, 'Category name is too long.');

const unitSchema = z
  .string()
  .trim()
  .min(1, 'Unit is required.')
  .max(20, 'Unit is too long.');

const supplierNameSchema = z
  .string()
  .trim()
  .min(1, 'Supplier name is required.')
  .max(100, 'Supplier name is too long.');

const supplierPhoneSchema = z
  .string()
  .trim()
  .max(30, 'Telephone is too long.')
  .regex(/^[0-9+\-() ]*$/, 'Telephone can use digits, spaces, +, - and parentheses.');

const centsSchema = z
  .number()
  .int('Enter a valid amount.')
  .min(0, 'Amount cannot be negative.')
  .max(Number.MAX_SAFE_INTEGER, 'Amount is too large.');

const thousandthsSchema = z
  .number()
  .int('Quantity must be a whole number of thousandths.')
  .min(0, 'Quantity cannot be negative.')
  .max(Number.MAX_SAFE_INTEGER, 'Quantity is too large.');

export interface Category {
  readonly id: number;
  readonly name: string;
}

export interface Supplier {
  readonly id: number;
  readonly name: string;
  readonly phone: string;
}

export interface Unit {
  readonly id: number;
  readonly name: string;
}

export const addUnitSchema = z.object({ name: unitSchema }).strict();
export type AddUnitInput = z.input<typeof addUnitSchema>;
export type AddUnitData = z.output<typeof addUnitSchema>;

export interface ProductSummary {
  readonly id: number;
  readonly name: string;
  readonly receiptName: string;
  readonly barcode: string;
  readonly categoryId: number;
  readonly categoryName: string;
  readonly unit: string;
  readonly weighed: boolean;
  readonly costCents: number | null;
  readonly priceCents: number;
  readonly vatExempt: boolean;
  readonly lowStockLevelThousandths: number;
  readonly active: boolean;
  readonly stockThousandths: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProductListResult {
  readonly items: ProductSummary[];
  readonly total: number;
}

export const createCategorySchema = z.object({ name: categoryNameSchema }).strict();
export type CreateCategoryInput = z.input<typeof createCategorySchema>;
export type CreateCategoryData = z.output<typeof createCategorySchema>;

export const createSupplierSchema = z
  .object({
    name: supplierNameSchema,
    phone: supplierPhoneSchema.default(''),
  })
  .strict();
export type CreateSupplierInput = z.input<typeof createSupplierSchema>;
export type CreateSupplierData = z.output<typeof createSupplierSchema>;

export const createProductSchema = z
  .object({
    name: productNameSchema,
    receiptName: receiptNameSchema.optional(),
    barcode: barcodeSchema.default(''),
    categoryId: z.number().int().positive('Choose a category.'),
    unit: unitSchema.default('pcs'),
    weighed: z.boolean().default(false),
    costCents: centsSchema.default(0),
    priceCents: centsSchema,
    vatExempt: z.boolean().default(false),
    lowStockLevelThousandths: thousandthsSchema.default(0),
    openingStockThousandths: thousandthsSchema.default(0),
    active: z.boolean().default(true),
    generateBarcode: z.boolean().default(false),
  })
  .strict()
  .superRefine((value, context) => {
    if (!value.weighed && value.lowStockLevelThousandths % 1000 !== 0) {
      context.addIssue({
        code: 'custom',
        path: ['lowStockLevelThousandths'],
        message: 'Low-stock level must be a whole number for items sold by unit.',
      });
    }
  });
export type CreateProductInput = z.input<typeof createProductSchema>;
export type CreateProductData = z.output<typeof createProductSchema>;

export const updateProductSchema = z
  .object({
    productId: z.number().int().positive(),
    name: productNameSchema.optional(),
    receiptName: receiptNameSchema.optional(),
    barcode: z.string().trim().max(64, 'Barcode is too long.').optional(),
    categoryId: z.number().int().positive('Choose a category.').optional(),
    unit: unitSchema.optional(),
    weighed: z.boolean().optional(),
    costCents: centsSchema.optional(),
    priceCents: centsSchema.optional(),
    vatExempt: z.boolean().optional(),
    lowStockLevelThousandths: thousandthsSchema.optional(),
    active: z.boolean().optional(),
    generateBarcode: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.barcode !== undefined && value.barcode !== '') {
      if (RECEIPT_CODE_PATTERN.test(value.barcode)) {
        context.addIssue({
          code: 'custom',
          path: ['barcode'],
          message: 'Product barcode cannot look like a receipt code (000482-7Q4K).',
        });
      } else if (!isValidProductBarcode(value.barcode)) {
        context.addIssue({
          code: 'custom',
          path: ['barcode'],
          message: 'Enter a barcode of 4 to 64 printable characters without spaces.',
        });
      }
    }
    if (
      value.weighed === false &&
      value.lowStockLevelThousandths !== undefined &&
      value.lowStockLevelThousandths % 1000 !== 0
    ) {
      context.addIssue({
        code: 'custom',
        path: ['lowStockLevelThousandths'],
        message: 'Low-stock level must be a whole number for items sold by unit.',
      });
    }
    const hasChange =
      value.name !== undefined ||
      value.receiptName !== undefined ||
      value.barcode !== undefined ||
      value.categoryId !== undefined ||
      value.unit !== undefined ||
      value.weighed !== undefined ||
      value.costCents !== undefined ||
      value.priceCents !== undefined ||
      value.vatExempt !== undefined ||
      value.lowStockLevelThousandths !== undefined ||
      value.active !== undefined ||
      value.generateBarcode === true;
    if (!hasChange) {
      context.addIssue({ code: 'custom', message: 'Provide at least one change.' });
    }
  });
export type UpdateProductInput = z.input<typeof updateProductSchema>;
export type UpdateProductData = z.output<typeof updateProductSchema>;

export const listProductsSchema = z
  .object({
    search: z.string().trim().max(100, 'Search text is too long.').default(''),
    includeInactive: z.boolean().default(true),
  })
  .strict();
export type ListProductsInput = z.input<typeof listProductsSchema>;
export type ListProductsData = z.output<typeof listProductsSchema>;

export const receiveStockLineSchema = z
  .object({
    productId: z.number().int().positive(),
    quantityThousandths: z
      .number()
      .int('Quantity must be a whole number of thousandths.')
      .positive('Quantity must be more than zero.')
      .max(Number.MAX_SAFE_INTEGER, 'Quantity is too large.'),
    unitCostCents: centsSchema,
  })
  .strict();
export type ReceiveStockLineInput = z.input<typeof receiveStockLineSchema>;

export const receiveStockSchema = z
  .object({
    supplierId: z.number().int().positive().nullable().optional(),
    reference: z.string().trim().max(60, 'Reference is too long.').default(''),
    note: z.string().trim().max(300, 'Note is too long.').default(''),
    lines: z
      .array(receiveStockLineSchema)
      .min(1, 'Add at least one product to the receipt.')
      .max(200, 'A goods receipt can have at most 200 lines.'),
  })
  .strict()
  .superRefine((value, context) => {
    const seen = new Set<number>();
    value.lines.forEach((line, index) => {
      if (seen.has(line.productId)) {
        context.addIssue({
          code: 'custom',
          path: ['lines', index, 'productId'],
          message: 'Each product can appear only once on a goods receipt.',
        });
      }
      seen.add(line.productId);
    });
  });
export type ReceiveStockInput = z.input<typeof receiveStockSchema>;
export type ReceiveStockData = z.output<typeof receiveStockSchema>;

export const adjustStockSchema = z
  .object({
    productId: z.number().int().positive(),
    quantityChangeThousandths: z
      .number()
      .int('Quantity must be a whole number of thousandths.')
      .refine((value) => value !== 0, 'Quantity change cannot be zero.')
      .refine((value) => Number.isSafeInteger(value), 'Quantity is too large.'),
    reason: z.string().trim().min(1, 'A reason is required.').max(200, 'Reason is too long.'),
  })
  .strict();
export type AdjustStockInput = z.input<typeof adjustStockSchema>;
export type AdjustStockData = z.output<typeof adjustStockSchema>;

export const productImportSchema = z
  .object({
    csvText: z
      .string()
      .min(1, 'Choose a CSV file or paste CSV text.')
      .max(2_000_000, 'CSV file is too large.'),
  })
  .strict();
export type ProductImportInput = z.input<typeof productImportSchema>;
export type ProductImportData = z.output<typeof productImportSchema>;

export interface StockReceiptLineResult {
  readonly productId: number;
  readonly productName: string;
  readonly quantityThousandths: number;
  readonly unitCostCents: number;
  readonly lineTotalCents: number;
  readonly newStockThousandths: number;
  readonly newAverageCostCents: number | null;
}

export interface StockReceiptResult {
  readonly receiptId: number;
  readonly receivedAt: string;
  readonly totalCostCents: number | null;
  readonly lines: StockReceiptLineResult[];
}

export interface StockAdjustmentResult {
  readonly productId: number;
  readonly movementId: number;
  readonly stockThousandths: number;
}

export interface ProductImportRow {
  readonly rowNumber: number;
  readonly name: string;
  readonly receiptName: string;
  readonly barcode: string;
  readonly categoryName: string;
  readonly unit: string;
  readonly costCents: number;
  readonly priceCents: number;
  readonly vatExempt: boolean;
  readonly lowStockLevelThousandths: number;
  readonly active: boolean;
}

export interface ProductImportError {
  readonly row: number;
  readonly message: string;
}

export interface ProductImportPreview {
  readonly rows: ProductImportRow[];
  readonly errors: ProductImportError[];
  readonly valid: boolean;
}

export interface ProductImportResult {
  readonly imported: number;
}
