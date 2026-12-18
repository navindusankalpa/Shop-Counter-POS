import { z } from 'zod';
import { formatAmount } from './receipt';

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;

const COLOMBO_PARTS = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function colomboParts(date: Date): { year: string; month: number; day: string } {
  const parts = COLOMBO_PARTS.formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value ?? '0000';
  const month = Number(parts.find((part) => part.type === 'month')?.value ?? '1');
  const day = parts.find((part) => part.type === 'day')?.value ?? '01';
  return { year, month, day };
}

export const BRANCH_CODE_PATTERN = /^[A-Z0-9]{4}$/;
export const TIN_PATTERN = /^\d{9}$/;

export const issueTaxInvoiceSchema = z
  .object({
    saleId: z.number().int().positive(),
    purchaser: z
      .object({
        tin: z
          .string()
          .trim()
          .refine(
            (value) => value === '' || TIN_PATTERN.test(value),
            'Purchaser TIN must be 9 digits, or left empty.',
          )
          .default(''),
        name: z.string().trim().min(1, 'Enter the purchaser name.').max(120, 'Name is too long.'),
        address: z.string().trim().min(1, 'Enter the purchaser address.').max(240, 'Address is too long.'),
        phone: z.string().trim().max(30, 'Telephone is too long.').default(''),
      })
      .strict(),
  })
  .strict();
export type IssueTaxInvoiceInput = z.input<typeof issueTaxInvoiceSchema>;
export type IssueTaxInvoiceData = z.output<typeof issueTaxInvoiceSchema>;

/** Invoice period in the serial, for example 26DEC for December 2026. */
export function invoicePeriod(date: Date): string {
  const parts = colomboParts(date);
  return `${parts.year.slice(-2)}${MONTHS[parts.month - 1] ?? 'JAN'}`;
}

/** Serial in the form YYMMM_QQQQ_XXXXX, for example 26DEC_BR01_00042. */
export function formatInvoiceSerial(date: Date, branchCode: string, sequence: number): string {
  if (!BRANCH_CODE_PATTERN.test(branchCode)) {
    throw new RangeError('The branch code must be 4 capital letters or digits.');
  }
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 99_999) {
    throw new RangeError('Invoice sequence must be from 1 to 99999.');
  }
  return `${invoicePeriod(date)}_${branchCode}_${String(sequence).padStart(5, '0')}`;
}

/** MM/DD/YYYY in Sri Lanka time, as printed on tax invoices. */
export function formatInvoiceDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const parts = colomboParts(date);
  return `${String(parts.month).padStart(2, '0')}/${parts.day}/${parts.year}`;
}

export interface TaxInvoiceLine {
  readonly description: string;
  readonly quantity: string;
  readonly unit: string;
  readonly valueExcludingVatCents: number;
  readonly vatCents: number;
  readonly totalCents: number;
}

export interface TaxInvoiceDocument {
  readonly serial: string;
  readonly billNumber: string;
  /** Code 128 barcode as SVG markup, produced by the main process. */
  readonly barcodeSvg: string;
  readonly invoiceDate: string;
  readonly supplyDate: string;
  readonly supplier: {
    readonly name: string;
    readonly tin: string;
    readonly branchCode: string;
    readonly addressLines: readonly string[];
    readonly telephones: readonly string[];
  };
  readonly purchaser: {
    readonly tin: string;
    readonly name: string;
    readonly address: string;
    readonly phone: string;
  };
  readonly lines: readonly TaxInvoiceLine[];
  readonly valueExcludingVatCents: number;
  readonly vatCents: number;
  readonly totalCents: number;
  readonly vatRateBps: number;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function percentLabel(rateBps: number): string {
  return (rateBps / 100).toFixed(2).replace(/\.?0+$/, '');
}

/**
 * Printable A4 tax invoice. The layout follows the draft field list in docs/01.
 * The format is unverified until the Owner confirms it with the accountant.
 */
export function buildTaxInvoiceHtml(document: TaxInvoiceDocument): string {
  const e = escapeHtml;
  const rows = document.lines
    .map(
      (line, index) => `<tr>
        <td>${index + 1}</td>
        <td>${e(line.description)}</td>
        <td class="num">${e(line.quantity)} ${e(line.unit)}</td>
        <td class="num">${formatAmount(line.valueExcludingVatCents)}</td>
        <td class="num">${formatAmount(line.vatCents)}</td>
        <td class="num">${formatAmount(line.totalCents)}</td>
      </tr>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Tax invoice ${e(document.serial)}</title>
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: Arial, sans-serif; color: #111; font-size: 12px; }
  h1 { font-size: 22px; margin: 0 0 6px; letter-spacing: 0.05em; }
  .row { display: flex; justify-content: space-between; gap: 16px; }
  .box { border: 1px solid #555; padding: 8px; flex: 1; }
  table { width: 100%; border-collapse: collapse; margin-top: 12px; }
  th, td { border: 1px solid #555; padding: 4px 6px; text-align: left; }
  th { background: #eee; }
  .num { text-align: right; white-space: nowrap; }
  .totals td { font-weight: bold; }
  .barcode { margin-top: 14px; text-align: center; }
  .barcode svg { width: 60mm; height: auto; }
  .credit { font-size: 8px; color: #555; margin-top: 18px; text-align: center; }
</style>
</head>
<body>
<h1>TAX INVOICE</h1>
<div class="row">
  <div class="box">
    <strong>${e(document.supplier.name)}</strong><br>
    ${document.supplier.addressLines.map(e).join('<br>')}<br>
    ${document.supplier.telephones.map(e).join(' / ')}<br>
    Supplier TIN: ${e(document.supplier.tin)} &nbsp; Branch: ${e(document.supplier.branchCode)}
  </div>
  <div class="box">
    <strong>Serial:</strong> ${e(document.serial)}<br>
    <strong>Invoice date:</strong> ${e(document.invoiceDate)}<br>
    <strong>Supply date:</strong> ${e(document.supplyDate)}<br>
    <strong>Receipt:</strong> ${e(document.billNumber)}
  </div>
</div>
<div class="row" style="margin-top:12px">
  <div class="box">
    <strong>Purchaser</strong><br>
    ${e(document.purchaser.name)}<br>
    ${e(document.purchaser.address)}<br>
    ${document.purchaser.phone.length > 0 ? `${e(document.purchaser.phone)}<br>` : ''}
    ${document.purchaser.tin.length > 0 ? `Purchaser TIN: ${e(document.purchaser.tin)}` : ''}
  </div>
</div>
<table>
  <thead>
    <tr>
      <th>#</th>
      <th>Description</th>
      <th class="num">Quantity</th>
      <th class="num">Value excl. VAT (Rs.)</th>
      <th class="num">VAT ${e(percentLabel(document.vatRateBps))}% (Rs.)</th>
      <th class="num">Total incl. VAT (Rs.)</th>
    </tr>
  </thead>
  <tbody>
${rows}
  </tbody>
  <tfoot>
    <tr class="totals">
      <td colspan="3">Totals</td>
      <td class="num">${formatAmount(document.valueExcludingVatCents)}</td>
      <td class="num">${formatAmount(document.vatCents)}</td>
      <td class="num">${formatAmount(document.totalCents)}</td>
    </tr>
  </tfoot>
</table>
<div class="barcode">${document.barcodeSvg}</div>
<p class="credit">** Free POS software by ** github.com/navindusankalpa</p>
</body>
</html>
`;
}

export const invoiceIdSchema = z.object({ invoiceId: z.number().int().positive() }).strict();
export type InvoiceIdData = z.output<typeof invoiceIdSchema>;

export const setInvoiceFormatSchema = z.object({ confirmed: z.boolean() }).strict();
export type SetInvoiceFormatData = z.output<typeof setInvoiceFormatSchema>;

export interface TaxInvoiceView {
  readonly invoiceId: number;
  readonly serial: string;
  readonly saleId: number;
  readonly billNumber: string;
  readonly invoiceDate: string;
  readonly supplyDate: string;
  readonly purchaser: {
    readonly tin: string;
    readonly name: string;
    readonly address: string;
    readonly phone: string;
  };
  readonly valueExcludingVatCents: number;
  readonly vatCents: number;
  readonly totalCents: number;
  readonly vatRateBps: number;
}

export interface TaxInvoiceFormatStatus {
  readonly confirmed: boolean;
  readonly confirmedAt: string | null;
  readonly confirmedByName: string | null;
}
