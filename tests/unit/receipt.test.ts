import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildDaySummaryDocument,
  buildReceiptDocument,
  buildReturnSlipDocument,
  renderDocumentText,
  renderLineItemsText,
  type ReceiptInput,
  type ReceiptLine,
} from '../../src/shared/receipt';
import type { ClosedDaySummary } from '../../src/shared/day';

function golden(name: string): string {
  return fs.readFileSync(path.resolve('tests/golden', name), 'utf8');
}

/** Matches a line whose label is at the left and whose value ends at the right edge. */
function rightAligned(label: string, value: string): RegExp {
  return new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} +${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm');
}

const SHOP = {
  shopName: 'Perera Stores',
  addressLines: ['12 Temple Street', 'Kandy'],
  telephones: ['081 222 3344'],
  emails: ['shop@example.com'],
  receiptFooter: 'Thank you',
};

const WORKED_LINES: ReceiptLine[] = [
  {
    receiptName: 'Samba rice 5 kg',
    quantityThousandths: 1000,
    unit: 'pcs',
    weighed: false,
    paidUnitPriceCents: 125_000,
    itemDiscountCents: 0,
    totalCents: 125_000,
  },
  {
    receiptName: 'Milk powder 400 g',
    quantityThousandths: 2000,
    unit: 'pcs',
    weighed: false,
    paidUnitPriceCents: 113_000,
    itemDiscountCents: 10_000,
    totalCents: 226_000,
  },
  {
    receiptName: 'Ceylon tea 200 g',
    quantityThousandths: 1000,
    unit: 'pcs',
    weighed: false,
    paidUnitPriceCents: 54_000,
    itemDiscountCents: 0,
    totalCents: 54_000,
  },
  {
    receiptName: 'Bath soap 100 g',
    quantityThousandths: 3000,
    unit: 'pcs',
    weighed: false,
    paidUnitPriceCents: 15_000,
    itemDiscountCents: 0,
    totalCents: 45_000,
  },
];

function workedReceipt(overrides: Partial<ReceiptInput> = {}): ReceiptInput {
  return {
    shop: SHOP,
    vatTin: '123456789',
    billNumber: 'B-000482',
    checkCode: '7Q4K',
    soldAt: '2026-12-16T09:05:00.000Z',
    cashierName: 'Kamala Silva',
    lines: WORKED_LINES,
    grossCents: 460_000,
    itemDiscountTotalCents: 10_000,
    billDiscountCents: 0,
    discountTotalCents: 10_000,
    totalCents: 450_000,
    vatEnabled: true,
    vatRateBps: 1800,
    vatPriceMode: 'inclusive',
    vatCents: 68_644,
    payments: [{ method: 'cash', amountCents: 450_000, tenderedCents: 500_000, changeCents: 50_000 }],
    changeCents: 50_000,
    copy: false,
    ...overrides,
  };
}

describe('receipt golden layouts (docs/06)', () => {
  it('matches the 80 mm golden receipt exactly', () => {
    const text = renderDocumentText(buildReceiptDocument(workedReceipt(), 80));
    expect(text).toBe(golden('receipt-80mm.txt'));
  });

  it('matches the 58 mm golden receipt exactly', () => {
    const text = renderDocumentText(buildReceiptDocument(workedReceipt(), 58));
    expect(text).toBe(golden('receipt-58mm.txt'));
  });

  it('wraps a long name on 58 mm exactly as the golden example', () => {
    const lines = renderLineItemsText(
      [
        {
          receiptName: 'Fortified malted milk drink 400 g pack',
          quantityThousandths: 1000,
          unit: 'pcs',
          weighed: false,
          paidUnitPriceCents: 99_000,
          itemDiscountCents: 1_000,
          totalCents: 99_000,
        },
      ],
      32,
    );
    expect(lines.join('\n') + '\n').toBe(golden('receipt-58mm-long-name.txt'));
  });
});

describe('receipt layout rules', () => {
  it('hides discount, star and VAT lines that do not apply', () => {
    const text = renderDocumentText(
      buildReceiptDocument(
        workedReceipt({
          lines: [WORKED_LINES[0]!],
          grossCents: 125_000,
          itemDiscountTotalCents: 0,
          discountTotalCents: 0,
          totalCents: 125_000,
          vatEnabled: false,
          vatCents: 0,
          payments: [{ method: 'card', amountCents: 125_000, tenderedCents: null, changeCents: 0 }],
          changeCents: 0,
        }),
        80,
      ),
    );
    expect(text).not.toContain('Item discounts');
    expect(text).not.toContain('Discounted item');
    expect(text).not.toContain('You saved');
    expect(text).not.toContain('VAT');
    expect(text).not.toContain('Change');
    expect(text).not.toMatch(/^Cash /m);
    expect(text).toMatch(rightAligned('Card', '1,250.00'));
    expect(text).toMatch(rightAligned('TOTAL Rs.', '1,250.00'));
  });

  it('prints a bill discount on its own line and counts it in the savings', () => {
    const text = renderDocumentText(
      buildReceiptDocument(
        workedReceipt({
          billDiscountCents: 5_000,
          discountTotalCents: 15_000,
          totalCents: 445_000,
          payments: [{ method: 'card', amountCents: 445_000, tenderedCents: null, changeCents: 0 }],
          changeCents: 0,
        }),
        80,
      ),
    );
    expect(text).toMatch(rightAligned('Item discounts', '-100.00'));
    expect(text).toMatch(rightAligned('Bill discount', '-50.00'));
    expect(text).toContain('You saved Rs. 150.00');
  });

  it('shows VAT added for exclusive prices', () => {
    const text = renderDocumentText(
      buildReceiptDocument(
        workedReceipt({
          vatPriceMode: 'exclusive',
          vatCents: 81_000,
          totalCents: 531_000,
          payments: [{ method: 'cash', amountCents: 531_000, tenderedCents: 531_000, changeCents: 0 }],
          changeCents: 0,
        }),
        80,
      ),
    );
    expect(text).toMatch(rightAligned('VAT 18% added', '810.00'));
    expect(text).toMatch(rightAligned('TOTAL Rs.', '5,310.00'));
    expect(text).not.toContain('Change');
  });

  it('prints split payments line by line and cash as tendered', () => {
    const text = renderDocumentText(
      buildReceiptDocument(
        workedReceipt({
          payments: [
            { method: 'card', amountCents: 300_000, tenderedCents: null, changeCents: 0 },
            { method: 'cash', amountCents: 150_000, tenderedCents: 200_000, changeCents: 50_000 },
          ],
          changeCents: 50_000,
        }),
        80,
      ),
    );
    expect(text).toMatch(rightAligned('Card', '3,000.00'));
    expect(text).toMatch(rightAligned('Cash', '2,000.00'));
    expect(text).toMatch(rightAligned('Change', '500.00'));
  });

  it('marks reprints with COPY and leaves originals unmarked', () => {
    const original = renderDocumentText(buildReceiptDocument(workedReceipt(), 80));
    const copy = renderDocumentText(buildReceiptDocument(workedReceipt({ copy: true }), 80));
    expect(original).not.toContain('COPY');
    expect(copy).toContain('COPY');
  });

  it('ends with the bold credit line as the very last thing', () => {
    const doc = buildReceiptDocument(workedReceipt(), 80);
    expect(doc.elements.slice(-2)).toEqual([
      { kind: 'text', text: '** Free POS software by **', align: 'center', bold: true },
      { kind: 'text', text: 'github.com/navindusankalpa', align: 'center', bold: true },
    ]);
  });

  it('prints the barcode data as bill digits, hyphen and check code', () => {
    const doc = buildReceiptDocument(workedReceipt(), 80);
    expect(doc.elements).toContainEqual({ kind: 'barcode', data: '000482-7Q4K' });
  });

  it('prints the cashier first name as the golden receipt does', () => {
    const text = renderDocumentText(buildReceiptDocument(workedReceipt(), 80));
    expect(text).toContain('Cashier: Kamala\n');
    expect(text).not.toContain('Silva');
  });

  it('keeps every printed line within the paper width', () => {
    for (const width of [58, 80] as const) {
      const text = renderDocumentText(buildReceiptDocument(workedReceipt(), width));
      for (const line of text.split('\n')) {
        expect(line.length).toBeLessThanOrEqual(width === 58 ? 32 : 48);
      }
    }
  });

  it('wraps a name to two lines and cuts a longer name with ..', () => {
    const lines = renderLineItemsText(
      [
        {
          receiptName:
            'Extremely long receipt name that keeps going well past two printed lines on a small roll',
          quantityThousandths: 1000,
          unit: 'pcs',
          weighed: false,
          paidUnitPriceCents: 100,
          itemDiscountCents: 0,
          totalCents: 100,
        },
      ],
      32,
    );
    expect(lines).toHaveLength(3);
    expect(lines[0]?.startsWith('  Extremely long receipt')).toBe(true);
    expect(lines[1]?.startsWith('  ')).toBe(true);
    expect(lines[1]?.endsWith('..')).toBe(true);
    expect(lines[2]?.endsWith('1.00')).toBe(true);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
  });

  it('moves the amount to its own right-aligned line when it cannot fit beside the text', () => {
    const lines = renderLineItemsText(
      [
        {
          receiptName: 'Rice',
          quantityThousandths: 12_345,
          unit: 'kg',
          weighed: true,
          paidUnitPriceCents: 123_456_789,
          itemDiscountCents: 0,
          totalCents: 9_999_999_999,
        },
      ],
      32,
    );
    expect(lines[lines.length - 1]).toBe('99,999,999.99'.padStart(32));
    expect(lines[lines.length - 2]?.includes(' x ')).toBe(true);
  });
});

describe('day summary layout', () => {
  const summary: ClosedDaySummary = {
    id: 3,
    businessDate: '2026-12-16',
    openedAt: '2026-12-16T04:30:00.000Z',
    openedByName: 'Nimal Perera',
    openingCashCents: 500_000,
    closedAt: '2026-12-16T12:00:00.000Z',
    closedByName: 'Nimal Perera',
    salesCount: 2,
    totalSalesCents: 375_000,
    cashSalesCents: 250_000,
    cardSalesCents: 125_000,
    paidInCents: 10_000,
    paidOutCents: 5_000,
    cashRefundsCents: 0,
    expectedCashCents: 755_000,
    countedCashCents: 754_900,
    differenceCents: -100,
    closeNote: 'Short by Rs. 1',
  };

  it('prints the totals, the difference and the reason', () => {
    const text = renderDocumentText(buildDaySummaryDocument(summary, SHOP, 80));
    expect(text).toContain('DAY SUMMARY');
    expect(text).toContain('Business date: 2026-12-16');
    expect(text).toMatch(rightAligned('Bills', '2'));
    expect(text).toMatch(rightAligned('Total sales', '3,750.00'));
    expect(text).toMatch(rightAligned('Expected cash', '7,550.00'));
    expect(text).toMatch(rightAligned('Counted cash', '7,549.00'));
    expect(text).toMatch(rightAligned('Difference', '-1.00'));
    expect(text).toContain('Reason: Short by Rs. 1');
  });

  it('omits the reason line when counts match and fits 58 mm', () => {
    const text = renderDocumentText(
      buildDaySummaryDocument({ ...summary, differenceCents: 0, closeNote: '' }, SHOP, 58),
    );
    expect(text).not.toContain('Reason');
    for (const line of text.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
  });
});

describe('return slip layout', () => {
  const slip = {
    shop: SHOP,
    returnNumber: 'R-000001',
    billNumber: 'B-000001',
    createdAt: '2026-12-16T09:05:00.000Z',
    processedByName: 'Dilani Perera',
    reason: 'Damaged packet',
    cancelsSale: false,
    refundCents: 113_000,
    lines: [
      {
        productName: 'Milk Powder 400g',
        quantityThousandths: 1000,
        refundCents: 113_000,
        restock: true,
      },
      {
        productName: 'Samba Rice 5kg',
        quantityThousandths: 1000,
        refundCents: 125_000,
        restock: false,
      },
    ],
  };

  it('shows the return number, the bill, the cash refund and whether goods went back into stock', () => {
    const text = renderDocumentText(buildReturnSlipDocument(slip, 80));
    expect(text).toContain('RETURN');
    expect(text).toContain('Return: R-000001');
    expect(text).toContain('Against bill: B-000001');
    expect(text).toContain('Processed by: Dilani');
    expect(text).toMatch(rightAligned('Cash refund', '1,130.00'));
    expect(text).toContain('(not restocked)');
    expect(text).not.toContain('cancelled the bill');
  });

  it('says when the return cancelled the whole bill and fits 58 mm', () => {
    const text = renderDocumentText(buildReturnSlipDocument({ ...slip, cancelsSale: true }, 58));
    expect(text).toContain('This return cancelled the bill.');
    for (const line of text.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
  });
});
