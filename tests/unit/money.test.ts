import { describe, expect, it } from 'vitest';
import {
  allocateProportional,
  calculateBill,
  formatCents,
  formatQuantity,
  lineTotalCents,
  parseQuantity,
  parseRupeesToCents,
  parseSignedQuantity,
  percentOfCents,
  roundHalfUpRatio,
  weightedAverageCostCents,
  type BillLineInput,
  type VatPriceMode,
  type VatSettings,
} from '../../src/shared/money';

const VAT_OFF: VatSettings = { enabled: false, rateBps: 1800, priceMode: 'inclusive' };
const VAT_INCLUSIVE: VatSettings = { enabled: true, rateBps: 1800, priceMode: 'inclusive' };
const VAT_EXCLUSIVE: VatSettings = { enabled: true, rateBps: 1800, priceMode: 'exclusive' };

const DOC_EXAMPLE_LINES = [
  { listPriceCents: 125_000, quantityThousandths: 1000 },
  { listPriceCents: 118_000, quantityThousandths: 2000, itemDiscountCents: 10_000 },
  { listPriceCents: 54_000, quantityThousandths: 1000 },
  { listPriceCents: 45_000, quantityThousandths: 1000 },
] as const;

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

describe('integer rounding and line maths', () => {
  it('rounds non-negative fractions to the nearest integer, half up', () => {
    expect(roundHalfUpRatio(0n, 10n)).toBe(0);
    expect(roundHalfUpRatio(4n, 10n)).toBe(0);
    expect(roundHalfUpRatio(5n, 10n)).toBe(1);
    expect(roundHalfUpRatio(15n, 10n)).toBe(2);
    expect(roundHalfUpRatio(25n, 10n)).toBe(3);
    expect(() => roundHalfUpRatio(-1n, 10n)).toThrow(RangeError);
    expect(() => roundHalfUpRatio(1n, 0n)).toThrow(RangeError);
  });

  it('computes line totals from price and thousandths quantity', () => {
    expect(lineTotalCents(118_000, 2000)).toBe(236_000);
    expect(lineTotalCents(1_000, 500)).toBe(500);
    expect(lineTotalCents(1_000, 1)).toBe(1);
    expect(lineTotalCents(333, 500)).toBe(167);
    expect(lineTotalCents(0, 1000)).toBe(0);
  });

  it('computes percentages in basis points without floating point', () => {
    expect(percentOfCents(450_000, 1800)).toBe(81_000);
    expect(percentOfCents(333, 1800)).toBe(60);
    expect(percentOfCents(450_000, 0)).toBe(0);
    expect(() => percentOfCents(-1, 1800)).toThrow(RangeError);
    expect(() => percentOfCents(100, 10001)).toThrow(RangeError);
  });

  it('updates weighted average cost rounded half up', () => {
    expect(weightedAverageCostCents(10_000, 10_000, 10_000, 20_000)).toBe(15_000);
    expect(weightedAverageCostCents(1000, 100, 1000, 101)).toBe(101);
    expect(weightedAverageCostCents(1000, 100, 1000, 100)).toBe(100);
    expect(weightedAverageCostCents(0, 99_999, 2500, 4321)).toBe(4321);
    expect(weightedAverageCostCents(1500, 200, 500, 300)).toBe(225);
    expect(() => weightedAverageCostCents(-1, 100, 1000, 100)).toThrow(RangeError);
    expect(() => weightedAverageCostCents(1000, 100, 0, 100)).toThrow(RangeError);
  });
});

describe('proportional allocation (largest remainder)', () => {
  it('allocates amounts exactly in proportion to weights', () => {
    expect(allocateProportional(0, [10, 20])).toEqual([0, 0]);
    expect(allocateProportional(100, [100])).toEqual([100]);
    expect(allocateProportional(100, [100, 100])).toEqual([50, 50]);
    expect(allocateProportional(10, [1, 1, 1])).toEqual([4, 3, 3]);
    expect(allocateProportional(100, [1, 2, 3])).toEqual([17, 33, 50]);
    expect(allocateProportional(1, [0, 5])).toEqual([0, 1]);
    expect(allocateProportional(1, [5, 0])).toEqual([1, 0]);
  });

  it('breaks remainder ties deterministically by earlier line', () => {
    expect(allocateProportional(2, [1, 1, 1])).toEqual([1, 1, 0]);
    expect(allocateProportional(5, [1, 1, 1, 1])).toEqual([2, 1, 1, 1]);
  });

  it('refuses impossible allocations', () => {
    expect(() => allocateProportional(10, [])).toThrow(RangeError);
    expect(() => allocateProportional(10, [0, 0])).toThrow(RangeError);
    expect(() => allocateProportional(-1, [1])).toThrow(RangeError);
    expect(() => allocateProportional(1, [-1])).toThrow(RangeError);
  });
});

describe('bill and VAT calculation (docs/03 cases)', () => {
  it('document case 1: inclusive VAT at 18% is 686.44 and net 3,813.56', () => {
    const bill = calculateBill({ lines: DOC_EXAMPLE_LINES, vat: VAT_INCLUSIVE });
    expect(bill.grossCents).toBe(460_000);
    expect(bill.itemDiscountTotalCents).toBe(10_000);
    expect(bill.netCents).toBe(450_000);
    expect(bill.totalCents).toBe(450_000);
    expect(bill.vatCents).toBe(68_644);
    expect(bill.valueExcludingVatCents).toBe(381_356);
    expect(formatCents(bill.totalCents)).toBe('Rs. 4,500.00');
    expect(formatCents(bill.vatCents)).toBe('Rs. 686.44');
    expect(formatCents(bill.valueExcludingVatCents)).toBe('Rs. 3,813.56');
    expect(bill.lines.reduce((sum, line) => sum + line.totalCents, 0)).toBe(450_000);
    expect(bill.lines.reduce((sum, line) => sum + line.vatCents, 0)).toBe(68_644);
  });

  it('document case 2: exclusive VAT at 18% adds 810.00 for a total of 5,310.00', () => {
    const bill = calculateBill({ lines: DOC_EXAMPLE_LINES, vat: VAT_EXCLUSIVE });
    expect(bill.totalCents).toBe(531_000);
    expect(bill.vatCents).toBe(81_000);
    expect(bill.valueExcludingVatCents).toBe(450_000);
    expect(bill.lines.reduce((sum, line) => sum + line.vatCents, 0)).toBe(81_000);
    expect(bill.lines.reduce((sum, line) => sum + line.totalCents, 0)).toBe(531_000);
    // Each line's exclusive VAT follows the same largest-remainder split.
    for (const line of bill.lines) {
      expect(line.totalCents).toBe(line.netCents + line.vatCents);
      expect(line.valueExcludingVatCents).toBe(line.netCents);
    }
  });

  it('document case 3: VAT off gives zero VAT and the same total', () => {
    const bill = calculateBill({ lines: DOC_EXAMPLE_LINES, vat: VAT_OFF });
    expect(bill.vatCents).toBe(0);
    expect(bill.totalCents).toBe(450_000);
    expect(bill.valueExcludingVatCents).toBe(450_000);
    expect(bill.lines.every((line) => line.vatCents === 0)).toBe(true);
    expect(bill.lines.every((line) => line.valueExcludingVatCents === line.totalCents)).toBe(true);
  });

  it('spreads a bill discount across lines by largest remainder and then applies VAT', () => {
    const bill = calculateBill({
      lines: [
        { listPriceCents: 333, quantityThousandths: 1000 },
        { listPriceCents: 333, quantityThousandths: 1000 },
        { listPriceCents: 334, quantityThousandths: 1000 },
      ],
      billDiscountCents: 100,
      vat: VAT_INCLUSIVE,
    });
    expect(bill.billDiscountCents).toBe(100);
    expect(bill.lines.map((line) => line.billDiscountCents)).toEqual([33, 33, 34]);
    expect(bill.totalCents).toBe(900);
    expect(bill.lines.reduce((sum, line) => sum + line.vatCents, 0)).toBe(bill.vatCents);
  });

  it('excludes VAT-exempt lines from VAT and gives them no VAT', () => {
    const bill = calculateBill({
      lines: [
        { listPriceCents: 100_000, quantityThousandths: 1000 },
        { listPriceCents: 100_000, quantityThousandths: 1000, vatExempt: true },
      ],
      billDiscountCents: 10_000,
      vat: VAT_INCLUSIVE,
    });
    expect(bill.taxableNetCents).toBe(95_000);
    expect(bill.vatCents).toBe(14_492); // round(95000 * 1800 / 11800)
    expect(bill.lines[1]?.vatCents).toBe(0);
    expect(bill.lines[0]?.vatCents).toBe(bill.vatCents);
    expect(bill.totalCents).toBe(190_000);
  });

  it('handles weighed quantities, zero-total bills and 100% VAT safely', () => {
    const weighed = calculateBill({
      lines: [{ listPriceCents: 1_000, quantityThousandths: 1500 }],
      vat: VAT_EXCLUSIVE,
    });
    expect(weighed.grossCents).toBe(1500);
    expect(weighed.vatCents).toBe(270);
    expect(weighed.totalCents).toBe(1770);

    const empty = calculateBill({ lines: [], vat: VAT_INCLUSIVE });
    expect(empty.totalCents).toBe(0);
    expect(empty.vatCents).toBe(0);
    expect(empty.lines).toEqual([]);

    const free = calculateBill({
      lines: [{ listPriceCents: 0, quantityThousandths: 1000 }],
      vat: VAT_INCLUSIVE,
    });
    expect(free.totalCents).toBe(0);
    expect(free.vatCents).toBe(0);

    const maxRate = calculateBill({
      lines: [{ listPriceCents: 10_000, quantityThousandths: 1000 }],
      vat: { enabled: true, rateBps: 10_000, priceMode: 'inclusive' },
    });
    expect(maxRate.vatCents).toBe(5_000);
    expect(maxRate.totalCents).toBe(10_000);
  });

  it('refuses invalid bill inputs instead of silently producing wrong money', () => {
    expect(() =>
      calculateBill({
        lines: [{ listPriceCents: -1, quantityThousandths: 1000 }],
        vat: VAT_OFF,
      }),
    ).toThrow(RangeError);
    expect(() =>
      calculateBill({
        lines: [{ listPriceCents: 100, quantityThousandths: 0 }],
        vat: VAT_OFF,
      }),
    ).toThrow(RangeError);
    expect(() =>
      calculateBill({
        lines: [{ listPriceCents: 100, quantityThousandths: 1000, itemDiscountCents: 101 }],
        vat: VAT_OFF,
      }),
    ).toThrow(RangeError);
    expect(() =>
      calculateBill({
        lines: [{ listPriceCents: 100, quantityThousandths: 1000 }],
        billDiscountCents: 101,
        vat: VAT_OFF,
      }),
    ).toThrow(RangeError);
    expect(() =>
      calculateBill({
        lines: [{ listPriceCents: 100, quantityThousandths: 1000 }],
        vat: { enabled: true, rateBps: 10_001, priceMode: 'inclusive' },
      }),
    ).toThrow(RangeError);
    expect(() =>
      calculateBill({
        lines: [{ listPriceCents: 100, quantityThousandths: 1000 }],
        vat: { enabled: true, rateBps: 1800, priceMode: 'mixed' as VatPriceMode },
      }),
    ).toThrow(RangeError);
    expect(() =>
      calculateBill({
        lines: [{ listPriceCents: 100, quantityThousandths: 1000 }],
        billDiscountCents: -1,
        vat: VAT_OFF,
      }),
    ).toThrow(RangeError);
  });

  it('property: random bills have exact line totals, discounts and VAT that add up', () => {
    const random = seededRandom(20260303);
    const randomInt = (min: number, max: number): number =>
      min + Math.floor(random() * (max - min + 1));

    for (let run = 0; run < 400; run += 1) {
      const lineCount = randomInt(1, 8);
      const lines: BillLineInput[] = [];
      let itemNetTotal = 0;
      for (let index = 0; index < lineCount; index += 1) {
        const listPriceCents = randomInt(0, 500_000);
        const weighed = random() < 0.3;
        const quantityThousandths = weighed ? randomInt(1, 5_000) : randomInt(1, 20) * 1000;
        const gross = lineTotalCents(listPriceCents, quantityThousandths);
        const itemDiscountCents = gross === 0 ? 0 : randomInt(0, gross);
        itemNetTotal += gross - itemDiscountCents;
        lines.push({
          listPriceCents,
          quantityThousandths,
          itemDiscountCents,
          vatExempt: random() < 0.2,
        });
      }
      const billDiscountCents =
        itemNetTotal === 0 ? 0 : randomInt(0, Math.min(itemNetTotal, 100_000));
      const vat: VatSettings = {
        enabled: random() < 0.75,
        rateBps: randomInt(0, 3000),
        priceMode: random() < 0.5 ? 'inclusive' : 'exclusive',
      };

      const bill = calculateBill({ lines, billDiscountCents, vat });

      expect(bill.lines).toHaveLength(lines.length);
      expect(bill.grossCents).toBe(
        bill.lines.reduce((sum, line) => sum + line.grossCents, 0),
      );
      expect(bill.itemDiscountTotalCents).toBe(
        bill.lines.reduce((sum, line) => sum + line.itemDiscountCents, 0),
      );
      expect(bill.billDiscountCents).toBe(
        bill.lines.reduce((sum, line) => sum + line.billDiscountCents, 0),
      );
      expect(bill.netCents).toBe(bill.lines.reduce((sum, line) => sum + line.netCents, 0));
      expect(bill.totalCents).toBe(bill.lines.reduce((sum, line) => sum + line.totalCents, 0));
      expect(bill.vatCents).toBe(bill.lines.reduce((sum, line) => sum + line.vatCents, 0));
      expect(bill.valueExcludingVatCents).toBe(
        bill.lines.reduce((sum, line) => sum + line.valueExcludingVatCents, 0),
      );
      expect(bill.grossCents - bill.discountTotalCents).toBe(bill.netCents);
      expect(bill.valueExcludingVatCents + bill.vatCents).toBe(bill.totalCents);
      expect(bill.lines.every((line) => line.grossCents >= 0)).toBe(true);
      expect(
        bill.lines.every((line) => line.itemDiscountCents + line.billDiscountCents <= line.grossCents),
      ).toBe(true);
      expect(bill.lines.every((line) => line.netCents >= 0 && line.vatCents >= 0)).toBe(true);
      expect(
        bill.lines.every(
          (line) =>
            line.netCents ===
            line.grossCents - line.itemDiscountCents - line.billDiscountCents,
        ),
      ).toBe(true);
      expect(
        bill.lines.every(
          (line) =>
            line.valueExcludingVatCents + line.vatCents === line.totalCents &&
            line.valueExcludingVatCents >= 0,
        ),
      ).toBe(true);
      if (!vat.enabled) {
        expect(bill.vatCents).toBe(0);
        expect(bill.lines.every((line) => line.vatCents === 0)).toBe(true);
      }
      lines.forEach((line, index) => {
        if (line.vatExempt === true) {
          expect(bill.lines[index]?.vatCents).toBe(0);
        }
      });
      if (vat.enabled && vat.rateBps === 0) {
        expect(bill.vatCents).toBe(0);
      }
    }
  });

  it('property: every proportional allocation sums exactly and never exceeds its weight', () => {
    const random = seededRandom(9127);
    for (let run = 0; run < 300; run += 1) {
      const count = 1 + Math.floor(random() * 10);
      const weights = Array.from({ length: count }, () =>
        Math.floor(random() * 100_000),
      );
      const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
      const totalCents = weightTotal === 0 ? 0 : Math.floor(random() * (weightTotal + 1));
      const shares = allocateProportional(totalCents, weights);
      expect(shares.reduce((sum, share) => sum + share, 0)).toBe(totalCents);
      shares.forEach((share, index) => {
        expect(share).toBeGreaterThanOrEqual(0);
        if (totalCents <= weightTotal) {
          expect(share).toBeLessThanOrEqual(weights[index] as number);
        }
      });
    }
  });
});

describe('display and input parsing helpers', () => {
  it('formats and parses rupee amounts exactly', () => {
    expect(formatCents(0)).toBe('Rs. 0.00');
    expect(formatCents(5)).toBe('Rs. 0.05');
    expect(formatCents(125_000)).toBe('Rs. 1,250.00');
    expect(formatCents(123_456_789)).toBe('Rs. 1,234,567.89');
    expect(formatCents(-2550)).toBe('-Rs. 25.50');
    expect(() => formatCents(1.5)).toThrow(RangeError);

    expect(parseRupeesToCents('1250')).toBe(125_000);
    expect(parseRupeesToCents('1250.5')).toBe(125_050);
    expect(parseRupeesToCents(' 1,250.05 ')).toBe(125_005);
    expect(parseRupeesToCents('0')).toBe(0);
    expect(parseRupeesToCents('0.05')).toBe(5);
    expect(parseRupeesToCents('12.345')).toBeNull();
    expect(parseRupeesToCents('-5')).toBeNull();
    expect(parseRupeesToCents('')).toBeNull();
    expect(parseRupeesToCents('abc')).toBeNull();
  });

  it('formats and parses quantities in thousandths', () => {
    expect(formatQuantity(0)).toBe('0');
    expect(formatQuantity(1000)).toBe('1');
    expect(formatQuantity(1500)).toBe('1.5');
    expect(formatQuantity(1250)).toBe('1.25');
    expect(formatQuantity(1005)).toBe('1.005');
    expect(formatQuantity(-2500)).toBe('-2.5');

    expect(parseQuantity('2', false)).toBe(2000);
    expect(parseQuantity('2.5', false)).toBeNull();
    expect(parseQuantity('2.5', true)).toBe(2500);
    expect(parseQuantity('2.125', true)).toBe(2125);
    expect(parseQuantity('0.005', true)).toBe(5);
    expect(parseQuantity('1.2345', true)).toBeNull();
    expect(parseQuantity('-1', true)).toBeNull();
    expect(parseQuantity('', true)).toBeNull();

    expect(parseSignedQuantity('2', false)).toBe(2000);
    expect(parseSignedQuantity('-2', false)).toBe(-2000);
    expect(parseSignedQuantity('-1.25', true)).toBe(-1250);
    expect(parseSignedQuantity('+1', true)).toBeNull();
    expect(parseSignedQuantity('-1.25', false)).toBeNull();
    expect(parseSignedQuantity('-0.001', true)).toBe(-1);
    expect(parseSignedQuantity('-', true)).toBeNull();
    expect(parseSignedQuantity('', true)).toBeNull();
  });
});
