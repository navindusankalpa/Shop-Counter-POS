export const QUANTITY_SCALE = 1000;
export const BASIS_POINTS_SCALE = 10000;

export type VatPriceMode = 'inclusive' | 'exclusive';

export interface VatSettings {
  readonly enabled: boolean;
  readonly rateBps: number;
  readonly priceMode: VatPriceMode;
}

export interface BillLineInput {
  readonly listPriceCents: number;
  readonly quantityThousandths: number;
  readonly itemDiscountCents?: number;
  readonly vatExempt?: boolean;
}

export interface BillInput {
  readonly lines: readonly BillLineInput[];
  readonly billDiscountCents?: number;
  readonly vat: VatSettings;
}

export interface CalculatedBillLine {
  /** List price x quantity, rounded half up to the cent. */
  readonly grossCents: number;
  readonly itemDiscountCents: number;
  /** This line's share of the bill discount. */
  readonly billDiscountCents: number;
  /** Line amount after item and bill discounts, before adding exclusive VAT. */
  readonly netCents: number;
  readonly vatCents: number;
  /** Line amount including VAT when prices exclude VAT, otherwise netCents. */
  readonly totalCents: number;
  /** Line amount excluding VAT. */
  readonly valueExcludingVatCents: number;
}

export interface CalculatedBill {
  readonly lines: readonly CalculatedBillLine[];
  readonly grossCents: number;
  readonly itemDiscountTotalCents: number;
  readonly billDiscountCents: number;
  readonly discountTotalCents: number;
  /** Total after discounts, before adding exclusive VAT. */
  readonly netCents: number;
  readonly taxableNetCents: number;
  readonly vatCents: number;
  readonly totalCents: number;
  readonly valueExcludingVatCents: number;
}

function assertNonNegativeSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative whole number.`);
  }
}

function assertPositiveSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive whole number.`);
  }
}

/** Rounds a non-negative fraction to the nearest integer, half up, without floats. */
export function roundHalfUpRatio(numerator: bigint, denominator: bigint): number {
  if (numerator < 0n) {
    throw new RangeError('Cannot round a negative value half up.');
  }
  if (denominator <= 0n) {
    throw new RangeError('Denominator must be positive.');
  }
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Amount is too large.');
  }
  return Number(rounded);
}

/** Line list total = list price x quantity, rounded half up to the cent. */
export function lineTotalCents(unitPriceCents: number, quantityThousandths: number): number {
  assertNonNegativeSafeInteger(unitPriceCents, 'Unit price');
  assertNonNegativeSafeInteger(quantityThousandths, 'Quantity');
  return roundHalfUpRatio(
    BigInt(unitPriceCents) * BigInt(quantityThousandths),
    BigInt(QUANTITY_SCALE),
  );
}

/** Percent of an amount in basis points, rounded half up to the cent. */
export function percentOfCents(cents: number, rateBps: number): number {
  assertNonNegativeSafeInteger(cents, 'Amount');
  assertNonNegativeSafeInteger(rateBps, 'Rate');
  if (rateBps > BASIS_POINTS_SCALE) {
    throw new RangeError('Rate cannot be more than 100%.');
  }
  return roundHalfUpRatio(BigInt(cents) * BigInt(rateBps), BigInt(BASIS_POINTS_SCALE));
}

/** Weighted average cost after receiving addedQuantity at addedUnitCost. */
export function weightedAverageCostCents(
  oldQuantityThousandths: number,
  oldCostCents: number,
  addedQuantityThousandths: number,
  addedUnitCostCents: number,
): number {
  assertNonNegativeSafeInteger(oldQuantityThousandths, 'Old quantity');
  assertNonNegativeSafeInteger(oldCostCents, 'Old cost');
  assertPositiveSafeInteger(addedQuantityThousandths, 'Added quantity');
  assertNonNegativeSafeInteger(addedUnitCostCents, 'Added unit cost');
  if (oldQuantityThousandths === 0) {
    return addedUnitCostCents;
  }
  const numerator =
    BigInt(oldQuantityThousandths) * BigInt(oldCostCents) +
    BigInt(addedQuantityThousandths) * BigInt(addedUnitCostCents);
  const denominator = BigInt(oldQuantityThousandths) + BigInt(addedQuantityThousandths);
  return roundHalfUpRatio(numerator, denominator);
}

/**
 * Splits totalCents across weights in proportion to their size using the
 * largest remainder method, so the parts always add up exactly to totalCents.
 */
export function allocateProportional(
  totalCents: number,
  weights: readonly number[],
): number[] {
  assertNonNegativeSafeInteger(totalCents, 'Total');
  let weightTotal = 0;
  const weightBig: bigint[] = [];
  for (const weight of weights) {
    assertNonNegativeSafeInteger(weight, 'Weight');
    weightTotal += weight;
    weightBig.push(BigInt(weight));
  }
  if (totalCents === 0) {
    return weights.map(() => 0);
  }
  if (weightTotal === 0) {
    throw new RangeError('Cannot allocate an amount across zero weights.');
  }

  const totalBig = BigInt(totalCents);
  const weightTotalBig = BigInt(weightTotal);
  const shares: number[] = [];
  const remainders: bigint[] = [];
  let allocated = 0;
  for (const weight of weightBig) {
    const numerator = totalBig * weight;
    const share = numerator / weightTotalBig;
    const remainder = numerator % weightTotalBig;
    const shareNumber = Number(share);
    if (!Number.isSafeInteger(shareNumber)) {
      throw new RangeError('Allocated amount is too large.');
    }
    shares.push(shareNumber);
    remainders.push(remainder);
    allocated += shareNumber;
  }

  let leftover = totalCents - allocated;
  const order = weights
    .map((weight, index) => ({ index, weight, remainder: remainders[index] as bigint }))
    .filter((item) => item.weight > 0)
    .sort((a, b) => {
      if (a.remainder === b.remainder) {
        return a.index - b.index;
      }
      return a.remainder > b.remainder ? -1 : 1;
    });
  let cursor = 0;
  while (leftover > 0 && order.length > 0) {
    const item = order[cursor % order.length] as { index: number };
    shares[item.index] = (shares[item.index] as number) + 1;
    leftover -= 1;
    cursor += 1;
  }
  if (leftover !== 0) {
    throw new RangeError('Could not allocate the amount exactly.');
  }
  return shares;
}

export function calculateBill(input: BillInput): CalculatedBill {
  if (
    typeof input.vat.rateBps !== 'number' ||
    !Number.isInteger(input.vat.rateBps) ||
    input.vat.rateBps < 0 ||
    input.vat.rateBps > BASIS_POINTS_SCALE
  ) {
    throw new RangeError('VAT rate must be between 0 and 10000 basis points.');
  }
  if (input.vat.priceMode !== 'inclusive' && input.vat.priceMode !== 'exclusive') {
    throw new RangeError('VAT price mode must be inclusive or exclusive.');
  }

  const billDiscountCents = input.billDiscountCents ?? 0;
  assertNonNegativeSafeInteger(billDiscountCents, 'Bill discount');

  const gross: number[] = [];
  const itemDiscounts: number[] = [];
  const itemNets: number[] = [];
  for (const line of input.lines) {
    assertNonNegativeSafeInteger(line.listPriceCents, 'List price');
    assertPositiveSafeInteger(line.quantityThousandths, 'Quantity');
    const grossCents = lineTotalCents(line.listPriceCents, line.quantityThousandths);
    const itemDiscountCents = line.itemDiscountCents ?? 0;
    assertNonNegativeSafeInteger(itemDiscountCents, 'Item discount');
    if (itemDiscountCents > grossCents) {
      throw new RangeError('Item discount cannot be more than the line total.');
    }
    gross.push(grossCents);
    itemDiscounts.push(itemDiscountCents);
    itemNets.push(grossCents - itemDiscountCents);
  }

  const itemNetTotal = itemNets.reduce((sum, value) => sum + value, 0);
  if (billDiscountCents > itemNetTotal) {
    throw new RangeError('Bill discount cannot be more than the bill subtotal.');
  }

  const billDiscountShares =
    billDiscountCents === 0
      ? itemNets.map(() => 0)
      : allocateProportional(billDiscountCents, itemNets);

  const nets = itemNets.map((value, index) => value - (billDiscountShares[index] as number));

  const taxable = input.lines.map((line) => input.vat.enabled && line.vatExempt !== true);
  const taxableNetCents = nets.reduce(
    (sum, value, index) => (taxable[index] ? sum + value : sum),
    0,
  );

  let vatCents = 0;
  if (input.vat.enabled && input.vat.rateBps > 0 && taxableNetCents > 0) {
    if (input.vat.priceMode === 'inclusive') {
      vatCents = roundHalfUpRatio(
        BigInt(taxableNetCents) * BigInt(input.vat.rateBps),
        BigInt(BASIS_POINTS_SCALE) + BigInt(input.vat.rateBps),
      );
    } else {
      vatCents = roundHalfUpRatio(
        BigInt(taxableNetCents) * BigInt(input.vat.rateBps),
        BigInt(BASIS_POINTS_SCALE),
      );
    }
  }

  const taxableWeights = nets.map((value, index) => (taxable[index] ? value : 0));
  const vatShares =
    vatCents === 0
      ? nets.map(() => 0)
      : allocateProportional(vatCents, taxableWeights);

  const lines: CalculatedBillLine[] = nets.map((netCents, index) => {
    const lineVat = vatShares[index] as number;
    const exclusive = input.vat.enabled && input.vat.priceMode === 'exclusive';
    const totalCents = exclusive ? netCents + lineVat : netCents;
    return {
      grossCents: gross[index] as number,
      itemDiscountCents: itemDiscounts[index] as number,
      billDiscountCents: billDiscountShares[index] as number,
      netCents,
      vatCents: lineVat,
      totalCents,
      valueExcludingVatCents: totalCents - lineVat,
    };
  });

  const grossCents = gross.reduce((sum, value) => sum + value, 0);
  const itemDiscountTotalCents = itemDiscounts.reduce((sum, value) => sum + value, 0);
  const netCents = nets.reduce((sum, value) => sum + value, 0);
  const totalCents = lines.reduce((sum, line) => sum + line.totalCents, 0);
  const valueExcludingVatCents = totalCents - vatCents;

  return {
    lines,
    grossCents,
    itemDiscountTotalCents,
    billDiscountCents,
    discountTotalCents: itemDiscountTotalCents + billDiscountCents,
    netCents,
    taxableNetCents,
    vatCents,
    totalCents,
    valueExcludingVatCents,
  };
}

/** Formats integer cents as "Rs. 1,250.00" (negative as "-Rs. 1,250.00"). */
export function formatCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError('Amount must be a whole number of cents.');
  }
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const fraction = abs % 100;
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}Rs. ${grouped}.${String(fraction).padStart(2, '0')}`;
}

/** Parses a non-negative rupee amount typed by a person into integer cents. */
export function parseRupeesToCents(input: string): number | null {
  const cleaned = input.trim().replace(/,/g, '');
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  const [whole = '0', fraction = ''] = cleaned.split('.');
  const cents =
    Number.parseInt(whole, 10) * 100 + Number.parseInt(fraction.padEnd(2, '0'), 10);
  return Number.isSafeInteger(cents) && cents <= Number.MAX_SAFE_INTEGER ? cents : null;
}

/** Formats integer thousandths without trailing zeros, e.g. 1500 -> "1.5". */
export function formatQuantity(thousandths: number): string {
  if (!Number.isSafeInteger(thousandths)) {
    throw new RangeError('Quantity must be a whole number of thousandths.');
  }
  const negative = thousandths < 0;
  const abs = Math.abs(thousandths);
  const whole = Math.floor(abs / QUANTITY_SCALE);
  const fraction = abs % QUANTITY_SCALE;
  if (fraction === 0) {
    return `${negative ? '-' : ''}${whole}`;
  }
  const digits = String(fraction).padStart(3, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}.${digits}`;
}

/**
 * Parses a non-negative quantity into integer thousandths.
 * Unit products allow whole numbers only; weighed products allow up to 3 decimals.
 */
export function parseQuantity(input: string, allowDecimals: boolean): number | null {
  const trimmed = input.trim();
  const pattern = allowDecimals ? /^\d{1,9}(\.\d{1,3})?$/ : /^\d{1,9}$/;
  if (!pattern.test(trimmed)) {
    return null;
  }
  const [whole = '0', fraction = ''] = trimmed.split('.');
  const thousandths =
    Number.parseInt(whole, 10) * QUANTITY_SCALE +
    Number.parseInt(fraction.padEnd(3, '0'), 10);
  return Number.isSafeInteger(thousandths) ? thousandths : null;
}

/**
 * Parses a signed quantity change into integer thousandths.
 * Unit products allow whole numbers only; weighed products allow up to 3 decimals.
 */
export function parseSignedQuantity(input: string, allowDecimals: boolean): number | null {
  const trimmed = input.trim();
  const negative = trimmed.startsWith('-');
  const magnitude = negative ? trimmed.slice(1) : trimmed;
  if (magnitude.startsWith('+')) {
    return null;
  }
  const parsed = parseQuantity(magnitude, allowDecimals);
  if (parsed === null) {
    return null;
  }
  return negative ? -parsed : parsed;
}
