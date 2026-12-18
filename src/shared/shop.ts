import { z } from 'zod';

const optionalLine = z.string().trim().min(1, 'Line cannot be empty.').max(120, 'Line is too long.');
const phoneSchema = z
  .string()
  .trim()
  .min(1, 'Telephone cannot be empty.')
  .max(30, 'Telephone is too long.')
  .regex(/^[0-9+\-() ]+$/, 'Telephone can use digits, spaces, +, - and parentheses.');
const emailSchema = z.string().trim().min(1).max(254).pipe(z.email('Enter a valid email address.'));

export const shopDetailsSchema = z
  .object({
    shopName: z.string().trim().min(1, 'Shop name is required.').max(100, 'Shop name is too long.'),
    addressLines: z.array(optionalLine).max(3, 'Enter up to 3 address lines.').default([]),
    telephones: z.array(phoneSchema).max(2, 'Enter up to 2 telephone numbers.').default([]),
    emails: z.array(emailSchema).max(2, 'Enter up to 2 email addresses.').default([]),
    receiptFooter: z.string().trim().max(300, 'Receipt footer is too long.').default(''),
  })
  .strict();

export type ShopDetails = z.infer<typeof shopDetailsSchema>;

export const TAX_PRICE_MODES = ['inclusive', 'exclusive'] as const;
export const taxPriceModeSchema = z.enum(TAX_PRICE_MODES);
export type TaxPriceMode = z.infer<typeof taxPriceModeSchema>;

export const taxSettingsSchema = z
  .object({
    vatEnabled: z.boolean(),
    vatRateBps: z
      .number()
      .int('VAT rate must be a whole number of basis points.')
      .min(0, 'VAT rate cannot be negative.')
      .max(10000, 'VAT rate cannot be more than 100%.'),
    vatPriceMode: taxPriceModeSchema,
    vatTin: z
      .string()
      .trim()
      .regex(/^(\d{9})?$/, 'TIN must be 9 digits.')
      .default(''),
    vatBranchCode: z
      .string()
      .trim()
      .max(10, 'Branch code is too long.')
      .regex(/^[A-Za-z0-9-]*$/, 'Branch code can use letters, numbers and dashes.')
      .default(''),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.vatEnabled && value.vatRateBps <= 0) {
      context.addIssue({
        code: 'custom',
        path: ['vatRateBps'],
        message: 'VAT rate must be more than 0% when VAT is on.',
      });
    }
  });

export type TaxSettings = z.infer<typeof taxSettingsSchema>;

/**
 * Parses a percentage typed by a person (for example "18" or "7.5") into
 * integer basis points without floating-point arithmetic. Returns null when
 * the text is not a non-negative percentage with at most two decimals.
 */
export function percentToBps(percent: string): number | null {
  const trimmed = percent.trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(trimmed)) {
    return null;
  }
  const [whole = '0', fraction = ''] = trimmed.split('.');
  const bps = Number.parseInt(whole, 10) * 100 + Number.parseInt(fraction.padEnd(2, '0'), 10);
  return Number.isSafeInteger(bps) ? bps : null;
}

/** Formats integer basis points for an input field, without trailing zeros. */
export function bpsToPercent(bps: number): string {
  const whole = Math.floor(bps / 100);
  const fraction = bps % 100;
  if (fraction === 0) {
    return String(whole);
  }
  return `${whole}.${String(fraction).padStart(2, '0').replace(/0$/, '')}`;
}
