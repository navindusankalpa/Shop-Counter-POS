import { describe, expect, it } from 'vitest';
import {
  createReturnSchema,
  cumulativeRefund,
  findSaleSchema,
  parseSaleLookup,
} from '../../src/shared/returns';

describe('sale lookup from a receipt barcode or a typed bill number', () => {
  it('reads the receipt barcode into the bill number and check code', () => {
    expect(parseSaleLookup('000482-7Q4K')).toEqual({
      kind: 'receipt',
      billNumber: 'B-000482',
      checkCode: '7Q4K',
    });
    expect(parseSaleLookup('  000482-7q4k ')).toEqual({
      kind: 'receipt',
      billNumber: 'B-000482',
      checkCode: '7Q4K',
    });
  });

  it('reads a typed bill number with or without the B- prefix', () => {
    expect(parseSaleLookup('B-000482')).toEqual({ kind: 'bill', billNumber: 'B-000482' });
    expect(parseSaleLookup('482')).toEqual({ kind: 'bill', billNumber: 'B-000482' });
    expect(parseSaleLookup('b-1')).toEqual({ kind: 'bill', billNumber: 'B-000001' });
  });

  it('refuses text that is neither a receipt barcode nor a bill number', () => {
    expect(parseSaleLookup('hello')).toBeNull();
    expect(parseSaleLookup('0000000')).toBeNull();
    expect(parseSaleLookup('000482-0000')).toBeNull();
    expect(parseSaleLookup('000482-7Q4KX')).toBeNull();
  });
});

describe('cumulative refunds for partial returns', () => {
  it('refunds the paid amount in proportion and never drifts by a cent', () => {
    const base = { lineTotalCents: 100, soldQuantityThousandths: 3000 };
    const first = cumulativeRefund({ ...base, returnedAfterThousandths: 1000, refundedSoFarCents: 0 });
    const second = cumulativeRefund({ ...base, returnedAfterThousandths: 2000, refundedSoFarCents: first });
    const third = cumulativeRefund({
      ...base,
      returnedAfterThousandths: 3000,
      refundedSoFarCents: first + second,
    });
    expect([first, second, third]).toEqual([33, 34, 33]);
    expect(first + second + third).toBe(100);
  });

  it('matches a whole-line refund exactly', () => {
    expect(
      cumulativeRefund({
        lineTotalCents: 226_000,
        soldQuantityThousandths: 2000,
        returnedAfterThousandths: 2000,
        refundedSoFarCents: 113_000,
      }),
    ).toBe(113_000);
    expect(
      cumulativeRefund({
        lineTotalCents: 226_000,
        soldQuantityThousandths: 2000,
        returnedAfterThousandths: 1000,
        refundedSoFarCents: 0,
      }),
    ).toBe(113_000);
  });

  it('refuses quantities that make no sense', () => {
    expect(() =>
      cumulativeRefund({
        lineTotalCents: 100,
        soldQuantityThousandths: 0,
        returnedAfterThousandths: 0,
        refundedSoFarCents: 0,
      }),
    ).toThrow(RangeError);
    expect(() =>
      cumulativeRefund({
        lineTotalCents: 100,
        soldQuantityThousandths: 1000,
        returnedAfterThousandths: 2000,
        refundedSoFarCents: 0,
      }),
    ).toThrow(RangeError);
  });
});

describe('return request rules', () => {
  const valid = {
    saleId: 1,
    clientRequestId: 'return-1',
    reason: 'Damaged packet',
    lines: [{ saleLineId: 5, quantityThousandths: 1000, restock: true }],
  };

  it('accepts a return with a reason and a restock decision for each line', () => {
    expect(createReturnSchema.safeParse(valid).success).toBe(true);
  });

  it('requires a reason, at least one line, and an explicit restock decision', () => {
    expect(createReturnSchema.safeParse({ ...valid, reason: '   ' }).success).toBe(false);
    expect(createReturnSchema.safeParse({ ...valid, lines: [] }).success).toBe(false);
    expect(
      createReturnSchema.safeParse({
        ...valid,
        lines: [{ saleLineId: 5, quantityThousandths: 1000 }],
      }).success,
    ).toBe(false);
  });

  it('refuses zero quantities and the same sale line twice', () => {
    expect(
      createReturnSchema.safeParse({
        ...valid,
        lines: [{ saleLineId: 5, quantityThousandths: 0, restock: true }],
      }).success,
    ).toBe(false);
    expect(
      createReturnSchema.safeParse({
        ...valid,
        lines: [
          { saleLineId: 5, quantityThousandths: 1000, restock: true },
          { saleLineId: 5, quantityThousandths: 1000, restock: false },
        ],
      }).success,
    ).toBe(false);
  });

  it('limits the sale search query and defaults to the barcode-checked search', () => {
    expect(findSaleSchema.parse({ query: '000482-7Q4K' })).toEqual({
      query: '000482-7Q4K',
      manual: false,
    });
    expect(findSaleSchema.safeParse({ query: 'x'.repeat(21) }).success).toBe(false);
  });
});
