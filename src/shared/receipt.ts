import type { ClosedDaySummary } from './day';
import { formatQuantity } from './money';

export type PaperWidthMm = 58 | 80;

export const PAPER_CHARACTERS: Readonly<Record<PaperWidthMm, number>> = { 58: 32, 80: 48 };

export const CREDIT_LINES = ['** Free POS software by **', 'github.com/navindusankalpa'] as const;

export interface ReceiptShop {
  readonly shopName: string;
  readonly addressLines: readonly string[];
  readonly telephones: readonly string[];
  readonly emails: readonly string[];
  readonly receiptFooter: string;
}

export interface ReceiptLine {
  readonly receiptName: string;
  readonly quantityThousandths: number;
  readonly unit: string;
  readonly weighed: boolean;
  readonly paidUnitPriceCents: number;
  readonly itemDiscountCents: number;
  readonly totalCents: number;
}

export interface ReceiptPayment {
  readonly method: 'cash' | 'card';
  readonly amountCents: number;
  readonly tenderedCents: number | null;
  readonly changeCents: number;
}

export interface ReceiptInput {
  readonly shop: ReceiptShop;
  readonly vatTin: string;
  readonly billNumber: string;
  readonly checkCode: string;
  readonly soldAt: string;
  readonly cashierName: string;
  readonly lines: readonly ReceiptLine[];
  readonly grossCents: number;
  readonly itemDiscountTotalCents: number;
  readonly billDiscountCents: number;
  readonly discountTotalCents: number;
  readonly totalCents: number;
  readonly vatEnabled: boolean;
  readonly vatRateBps: number;
  readonly vatPriceMode: 'inclusive' | 'exclusive';
  readonly vatCents: number;
  readonly payments: readonly ReceiptPayment[];
  readonly changeCents: number;
  readonly copy: boolean;
}

export type ReceiptElement =
  | { readonly kind: 'text'; readonly text: string; readonly align: 'left' | 'center'; readonly bold: boolean }
  | { readonly kind: 'rule' }
  | { readonly kind: 'barcode'; readonly data: string };

export interface ReceiptDocument {
  readonly width: number;
  readonly elements: readonly ReceiptElement[];
}

const RECEIPT_DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

const RECEIPT_TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Colombo',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

/** DD/MM/YYYY and 2:35 PM in Sri Lanka time, as printed on receipts. */
export function formatReceiptDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${RECEIPT_DATE.format(date)} ${RECEIPT_TIME.format(date)}`;
}

/** Integer cents as "1,250.00" or "-100.00", without a currency prefix. */
export function formatAmount(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError('Amount must be a whole number of cents.');
  }
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const fraction = abs % 100;
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}.${String(fraction).padStart(2, '0')}`;
}

function percentLabel(rateBps: number): string {
  return (rateBps / 100).toFixed(2).replace(/\.?0+$/, '');
}

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}

/** Greedy word wrap. Words longer than the width are cut into pieces. */
function wrapWords(text: string, width: number): string[] {
  const out: string[] = [];
  let current = '';
  for (const rawWord of text.split(/\s+/).filter((word) => word.length > 0)) {
    let word = rawWord;
    while (word.length > width) {
      if (current !== '') {
        out.push(current);
        current = '';
      }
      out.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (current === '') {
      current = word;
    } else if (current.length + 1 + word.length <= width) {
      current += ` ${word}`;
    } else {
      out.push(current);
      current = word;
    }
  }
  if (current !== '') {
    out.push(current);
  }
  return out.length > 0 ? out : [''];
}

/** Item names use at most two lines; a longer name is cut and marked with "..". */
function wrapName(name: string, width: number): string[] {
  const wrapped = wrapWords(name, width);
  if (wrapped.length <= 2) {
    return wrapped;
  }
  const second = (wrapped[1] ?? '').slice(0, Math.max(0, width - 2)).trimEnd();
  return [wrapped[0] ?? '', `${second}..`];
}

function leftRight(left: string, right: string, width: number): string[] {
  if (left.length + 1 + right.length <= width) {
    return [`${left}${' '.repeat(width - left.length - right.length)}${right}`];
  }
  return [left, right.padStart(width)];
}

function centered(text: string, width: number): string {
  const pad = Math.max(0, Math.floor((width - text.length) / 2));
  return `${' '.repeat(pad)}${text}`;
}

function formatItemLine(line: ReceiptLine, width: number): string[] {
  const names = wrapName(line.receiptName, width - 2);
  const starred = line.itemDiscountCents > 0;
  const out = names.map((name, index) =>
    index === 0 ? `${starred ? '*' : ' '} ${name}` : `  ${name}`,
  );
  const quantity = formatQuantity(line.quantityThousandths);
  const detail = line.weighed
    ? `${quantity} ${line.unit} x ${formatAmount(line.paidUnitPriceCents)}`
    : `${quantity} x ${formatAmount(line.paidUnitPriceCents)}`;
  out.push(...leftRight(`  ${detail}`, formatAmount(line.totalCents), width));
  return out;
}

/** The item block only, as plain text lines. Used for layout tests and previews. */
export function renderLineItemsText(lines: readonly ReceiptLine[], width: number): string[] {
  return lines.flatMap((line) => formatItemLine(line, width));
}

function shopHeader(shop: ReceiptShop, vatEnabled: boolean, vatTin: string): ReceiptElement[] {
  const elements: ReceiptElement[] = [];
  const pushCentered = (text: string, bold = false): void => {
    elements.push({ kind: 'text', text, align: 'center', bold });
  };
  pushCentered(shop.shopName.toUpperCase());
  if (shop.addressLines.length > 0) {
    pushCentered(shop.addressLines.join(', '));
  }
  if (shop.telephones.length > 0) {
    pushCentered(`Tel: ${shop.telephones.join(' / ')}`);
  }
  for (const email of shop.emails) {
    pushCentered(email);
  }
  if (vatEnabled && vatTin.trim().length > 0) {
    pushCentered(`VAT TIN: ${vatTin}`);
  }
  return elements;
}

function centeredLines(text: string, width: number): string[] {
  return wrapWords(text, width).map((line) => centered(line, width));
}

export function buildReceiptDocument(input: ReceiptInput, paperWidthMm: PaperWidthMm): ReceiptDocument {
  const width = PAPER_CHARACTERS[paperWidthMm];
  const elements: ReceiptElement[] = [];
  const text = (value: string, align: 'left' | 'center' = 'left', bold = false): void => {
    elements.push({ kind: 'text', text: value, align, bold });
  };
  const rule = (): void => {
    elements.push({ kind: 'rule' });
  };
  const pushLines = (lines: readonly string[], bold = false): void => {
    for (const line of lines) {
      text(line, 'left', bold);
    }
  };

  if (input.copy) {
    text('COPY', 'center', true);
  }
  elements.push(...shopHeader(input.shop, input.vatEnabled, input.vatTin));
  rule();
  text(`Bill: ${input.billNumber}`);
  text(`Date: ${formatReceiptDateTime(input.soldAt)}`);
  text(`Cashier: ${firstName(input.cashierName)}`);
  rule();

  for (const line of input.lines) {
    pushLines(formatItemLine(line, width));
  }
  rule();

  pushLines(leftRight('Subtotal', formatAmount(input.grossCents), width));
  if (input.itemDiscountTotalCents > 0) {
    pushLines(leftRight('Item discounts', formatAmount(-input.itemDiscountTotalCents), width));
  }
  if (input.billDiscountCents > 0) {
    pushLines(leftRight('Bill discount', formatAmount(-input.billDiscountCents), width));
  }
  pushLines(leftRight('TOTAL Rs.', formatAmount(input.totalCents), width), true);
  if (input.vatEnabled) {
    const mode = input.vatPriceMode === 'inclusive' ? 'included' : 'added';
    pushLines(
      leftRight(`VAT ${percentLabel(input.vatRateBps)}% ${mode}`, formatAmount(input.vatCents), width),
    );
  }
  for (const payment of input.payments) {
    const label = payment.method === 'cash' ? 'Cash' : 'Card';
    const shown = payment.method === 'cash' ? (payment.tenderedCents ?? payment.amountCents) : payment.amountCents;
    pushLines(leftRight(label, formatAmount(shown), width));
  }
  if (input.changeCents > 0) {
    pushLines(leftRight('Change', formatAmount(input.changeCents), width));
  }
  rule();

  if (input.lines.some((line) => line.itemDiscountCents > 0)) {
    pushLines(centeredLines('* Discounted item', width));
  }
  if (input.discountTotalCents > 0) {
    pushLines(centeredLines(`You saved Rs. ${formatAmount(input.discountTotalCents)}`, width));
  }
  if (input.shop.receiptFooter.trim().length > 0) {
    pushLines(centeredLines(input.shop.receiptFooter, width));
  }

  text('');
  const billDigits = input.billNumber.replace(/^B-/, '');
  const barcodeData = `${billDigits}-${input.checkCode}`;
  elements.push({ kind: 'barcode', data: barcodeData });
  text(barcodeData, 'center');
  text('');
  for (const credit of CREDIT_LINES) {
    text(credit, 'center', true);
  }
  return { width, elements };
}

export function buildDaySummaryDocument(
  summary: ClosedDaySummary,
  shop: ReceiptShop,
  paperWidthMm: PaperWidthMm,
): ReceiptDocument {
  const width = PAPER_CHARACTERS[paperWidthMm];
  const elements: ReceiptElement[] = [];
  const text = (value: string, align: 'left' | 'center' = 'left', bold = false): void => {
    elements.push({ kind: 'text', text: value, align, bold });
  };
  const pushLines = (lines: readonly string[], bold = false): void => {
    for (const line of lines) {
      text(line, 'left', bold);
    }
  };

  elements.push(...shopHeader(shop, false, ''));
  elements.push({ kind: 'rule' });
  text('DAY SUMMARY', 'center', true);
  text(`Business date: ${summary.businessDate}`);
  text(`Opened by ${summary.openedByName}`);
  text(`Opened: ${formatReceiptDateTime(summary.openedAt)}`);
  text(`Closed by ${summary.closedByName}`);
  text(`Closed: ${formatReceiptDateTime(summary.closedAt)}`);
  elements.push({ kind: 'rule' });

  pushLines(leftRight('Opening cash', formatAmount(summary.openingCashCents), width));
  pushLines(leftRight('Bills', String(summary.salesCount), width));
  pushLines(leftRight('Total sales', formatAmount(summary.totalSalesCents), width));
  pushLines(leftRight('Cash sales', formatAmount(summary.cashSalesCents), width));
  pushLines(leftRight('Card sales', formatAmount(summary.cardSalesCents), width));
  pushLines(leftRight('Paid in', formatAmount(summary.paidInCents), width));
  pushLines(leftRight('Paid out', formatAmount(summary.paidOutCents), width));
  pushLines(leftRight('Cash refunds', formatAmount(summary.cashRefundsCents), width));
  pushLines(leftRight('Expected cash', formatAmount(summary.expectedCashCents), width), true);
  pushLines(leftRight('Counted cash', formatAmount(summary.countedCashCents), width));
  pushLines(leftRight('Difference', formatAmount(summary.differenceCents), width), true);
  if (summary.closeNote.length > 0) {
    pushLines(wrapWords(`Reason: ${summary.closeNote}`, width));
  }
  elements.push({ kind: 'rule' });
  return { width, elements };
}

export interface ReturnSlipInput {
  readonly shop: ReceiptShop;
  readonly returnNumber: string;
  readonly billNumber: string;
  readonly createdAt: string;
  readonly processedByName: string;
  readonly reason: string;
  readonly cancelsSale: boolean;
  readonly refundCents: number;
  readonly lines: readonly {
    readonly productName: string;
    readonly quantityThousandths: number;
    readonly refundCents: number;
    readonly restock: boolean;
  }[];
}

/** Paper slip for a return: what came back, whether it went into stock, and the cash refund. */
export function buildReturnSlipDocument(input: ReturnSlipInput, paperWidthMm: PaperWidthMm): ReceiptDocument {
  const width = PAPER_CHARACTERS[paperWidthMm];
  const elements: ReceiptElement[] = [...shopHeader(input.shop, false, '')];
  const text = (value: string, align: 'left' | 'center' = 'left', bold = false): void => {
    elements.push({ kind: 'text', text: value, align, bold });
  };
  const pushLines = (lines: readonly string[], bold = false): void => {
    for (const line of lines) {
      text(line, 'left', bold);
    }
  };

  elements.push({ kind: 'rule' });
  text('RETURN', 'center', true);
  text(`Return: ${input.returnNumber}`);
  text(`Against bill: ${input.billNumber}`);
  text(`Date: ${formatReceiptDateTime(input.createdAt)}`);
  text(`Processed by: ${firstName(input.processedByName)}`);
  elements.push({ kind: 'rule' });
  for (const line of input.lines) {
    for (const part of wrapName(line.productName, width - 2)) {
      text(`  ${part}`);
    }
    const detail = `${formatQuantity(line.quantityThousandths)}${line.restock ? '' : ' (not restocked)'}`;
    pushLines(leftRight(`  ${detail}`, formatAmount(line.refundCents), width));
  }
  elements.push({ kind: 'rule' });
  pushLines(leftRight('Cash refund', formatAmount(input.refundCents), width), true);
  if (input.cancelsSale) {
    text('This return cancelled the bill.', 'center');
  }
  pushLines(wrapWords(`Reason: ${input.reason}`, width));
  elements.push({ kind: 'rule' });
  if (input.shop.receiptFooter.trim().length > 0) {
    pushLines(centeredLines(input.shop.receiptFooter, width));
  }
  for (const credit of CREDIT_LINES) {
    text(credit, 'center', true);
  }
  return { width, elements };
}

export function buildTestPageDocument(
  shop: ReceiptShop,
  paperWidthMm: PaperWidthMm,
  connectionLabel: string,
  printedAt: string,
): ReceiptDocument {
  const width = PAPER_CHARACTERS[paperWidthMm];
  const elements: ReceiptElement[] = [...shopHeader(shop, false, '')];
  elements.push({ kind: 'rule' });
  elements.push({ kind: 'text', text: 'TEST PRINT', align: 'center', bold: true });
  elements.push({ kind: 'text', text: `Paper: ${paperWidthMm} mm`, align: 'left', bold: false });
  elements.push({ kind: 'text', text: `Connection: ${connectionLabel}`, align: 'left', bold: false });
  elements.push({ kind: 'text', text: formatReceiptDateTime(printedAt), align: 'left', bold: false });
  elements.push({ kind: 'rule' });
  elements.push({ kind: 'text', text: '', align: 'left', bold: false });
  elements.push({ kind: 'barcode', data: '000000-TEST' });
  elements.push({ kind: 'text', text: '000000-TEST', align: 'center', bold: false });
  elements.push({ kind: 'text', text: '', align: 'left', bold: false });
  for (const credit of CREDIT_LINES) {
    elements.push({ kind: 'text', text: credit, align: 'center', bold: true });
  }
  return { width, elements };
}

/** Plain text rendering, one line per element, with a trailing newline. */
export function renderDocumentText(document: ReceiptDocument): string {
  const lines = document.elements.map((element) => {
    switch (element.kind) {
      case 'text':
        return element.align === 'center' ? centered(element.text, document.width) : element.text;
      case 'rule':
        return '-'.repeat(document.width);
      case 'barcode':
        return centered('[BARCODE CODE128]', document.width);
    }
  });
  return `${lines.join('\n')}\n`;
}
