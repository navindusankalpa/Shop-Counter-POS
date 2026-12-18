import { describe, expect, it } from 'vitest';
import {
  buildReceiptDocument,
  type ReceiptInput,
} from '../../src/shared/receipt';
import {
  barcodeBytes,
  cutBytes,
  drawerPulseBytes,
  encodeReceiptBytes,
  initBytes,
  textBytes,
} from '../../src/main/printing/escpos';

const ESC = 0x1b;
const GS = 0x1d;

function ascii(text: string): number[] {
  return Array.from(Buffer.from(text, 'ascii'));
}

function contains(haystack: Uint8Array, needle: readonly number[]): boolean {
  return indexOf(haystack, needle) !== -1;
}

function indexOf(haystack: Uint8Array, needle: readonly number[]): number {
  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    let matches = true;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[start + offset] !== needle[offset]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return start;
    }
  }
  return -1;
}

const SHOP = {
  shopName: 'Perera Stores',
  addressLines: ['12 Temple Street', 'Kandy'],
  telephones: ['081 222 3344'],
  emails: ['shop@example.com'],
  receiptFooter: 'Thank you',
};

function receipt(overrides: Partial<ReceiptInput> = {}): ReceiptInput {
  return {
    shop: SHOP,
    vatTin: '',
    billNumber: 'B-000482',
    checkCode: '7Q4K',
    soldAt: '2026-12-16T09:05:00.000Z',
    cashierName: 'Kamala Silva',
    lines: [
      {
        receiptName: 'Samba rice 5 kg',
        quantityThousandths: 1000,
        unit: 'pcs',
        weighed: false,
        paidUnitPriceCents: 125_000,
        itemDiscountCents: 0,
        totalCents: 125_000,
      },
    ],
    grossCents: 125_000,
    itemDiscountTotalCents: 0,
    billDiscountCents: 0,
    discountTotalCents: 0,
    totalCents: 125_000,
    vatEnabled: false,
    vatRateBps: 1800,
    vatPriceMode: 'inclusive',
    vatCents: 0,
    payments: [{ method: 'card', amountCents: 125_000, tenderedCents: null, changeCents: 0 }],
    changeCents: 0,
    copy: false,
    ...overrides,
  };
}

describe('ESC/POS commands (docs/06)', () => {
  it('initialises the printer with ESC @', () => {
    expect(Array.from(initBytes())).toEqual([ESC, 0x40]);
  });

  it('sets bold with ESC E n', () => {
    expect(Array.from(textBytes('TOTAL', { bold: true, align: 'left' }))).toEqual([
      ESC, 0x61, 0,
      ESC, 0x45, 1,
      ...ascii('TOTAL'),
      0x0a,
      ESC, 0x45, 0,
    ]);
  });

  it('aligns centre with ESC a 1 and returns to the left', () => {
    const bytes = Array.from(textBytes('Thank you', { bold: false, align: 'center' }));
    expect(bytes.slice(0, 3)).toEqual([ESC, 0x61, 1]);
    expect(bytes.slice(-3)).toEqual([ESC, 0x61, 0]);
  });

  it('prints a Code 128 set B barcode with the docs/06 parameters', () => {
    const data = '000482-7Q4K';
    const bytes = Array.from(barcodeBytes(data));
    const payload = [0x7b, 0x42, ...ascii(data)];
    expect(bytes).toEqual([
      GS, 0x68, 80, // height 80 dots
      GS, 0x77, 2, // module width 2
      GS, 0x48, 0, // no human readable text (printed as text instead)
      GS, 0x6b, 73, payload.length, // Code 128
      ...payload,
    ]);
    expect(payload.length).toBe(13);
  });

  it('cuts with GS V 66 0 after feeding paper', () => {
    expect(Array.from(cutBytes())).toEqual([ESC, 0x64, 4, GS, 0x56, 66, 0]);
  });

  it('pulses the drawer with ESC p m t1 t2 using configurable timing', () => {
    expect(Array.from(drawerPulseBytes({ pin: 0, pulseOn: 25, pulseOff: 250 }))).toEqual([
      ESC, 0x70, 0, 25, 250,
    ]);
    expect(Array.from(drawerPulseBytes({ pin: 1, pulseOn: 50, pulseOff: 100 }))).toEqual([
      ESC, 0x70, 1, 50, 100,
    ]);
  });

  it('replaces characters outside printable ASCII with a question mark', () => {
    expect(Array.from(textBytes('Kandy \u0dc3', { bold: false, align: 'left' }))).toContain(0x3f);
  });
});

describe('receipt byte stream', () => {
  it('starts with init, prints the barcode, the credit line and ends with a cut', () => {
    const doc = buildReceiptDocument(receipt(), 80);
    const bytes = encodeReceiptBytes(doc);
    expect(Array.from(bytes.slice(0, 2))).toEqual([ESC, 0x40]);
    expect(contains(bytes, [0x7b, 0x42, ...ascii('000482-7Q4K')])).toBe(true);
    const credit = indexOf(bytes, ascii('github.com/navindusankalpa'));
    const barcode = indexOf(bytes, [GS, 0x6b]);
    expect(credit).toBeGreaterThan(barcode);
    expect(Array.from(bytes.slice(-7))).toEqual([ESC, 0x64, 4, GS, 0x56, 66, 0]);
  });

  it('keeps the same text content as the plain layout', () => {
    const doc = buildReceiptDocument(receipt({ copy: true }), 58);
    const text = Buffer.from(encodeReceiptBytes(doc)).toString('ascii');
    expect(text).toContain('COPY');
    expect(text).toContain('Samba rice 5 kg');
    expect(text).toContain('1 x 1,250.00');
  });
});
