import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { DiscountApprover, Principal } from '../../shared/auth';
import type { ReceiptShop } from '../../shared/receipt';
import {
  heldBillItemSchema,
  type BillingState,
  type BillLineView,
  type BillView,
  type CreateSaleData,
  type DiscardResult,
  type HeldBillIdInput,
  type HeldBillItem,
  type HeldBillSummary,
  type HoldBillData,
  type LookupProductsData,
  type PaymentInput,
  type ReceiptSearchData,
  type RecentSale,
  type SaleHistory,
  type SaleLineView,
  type SalePaymentView,
  type SaleResult,
  type SaveOpenBillData,
  type SellableProduct,
} from '../../shared/billing';
import {
  calculateBill,
  formatCents,
  formatQuantity,
  lineTotalCents,
  roundHalfUpRatio,
  type CalculatedBill,
  type CalculatedBillLine,
  type VatPriceMode,
} from '../../shared/money';
import { AppError } from '../errors';
import { writeAudit } from './audit';
import { failedAttemptDelaySeconds } from './authService';
import { argon2idHasher, type SecretHasher } from './hasher';

export const CHECK_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CHECK_CODE_PATTERN = /^[2-9A-HJ-KM-NP-Z]{4}$/;
const MAX_APPROVAL_FAILURES = 5;
const RECENT_SALES_LIMIT = 200;
const CANCEL_REASON_SQL = "(SELECT r.reason FROM returns r WHERE r.sale_id = s.id AND r.cancels_sale = 1 ORDER BY r.id DESC LIMIT 1)";

interface RecentSaleRow {
  readonly id: number;
  readonly bill_number: string;
  readonly sold_at: string;
  readonly cashier_name: string;
  readonly total_cents: number;
  readonly cancel_reason: string | null;
}

/** The price the bill charges for one unit: the owner or admin's price if they set one, else the list price. */
function effectiveUnitPrice(item: HeldBillItem, product: { readonly price_cents: number }): number {
  return item.unitPriceCents ?? product.price_cents;
}

interface ProductSaleRow {
  readonly id: number;
  readonly name: string;
  readonly receipt_name: string;
  readonly unit: string;
  readonly weighed: number;
  readonly cost_cents: number;
  readonly price_cents: number;
  readonly vat_exempt: number;
  readonly active: number;
  readonly stock_thousandths: number;
}

interface ShopRow {
  readonly shop_name: string;
  readonly address_line_1: string;
  readonly address_line_2: string;
  readonly address_line_3: string;
  readonly telephone_1: string;
  readonly telephone_2: string;
  readonly email_1: string;
  readonly email_2: string;
  readonly receipt_footer: string;
  readonly vat_enabled: number;
  readonly vat_rate_bps: number;
  readonly vat_price_mode: VatPriceMode;
  readonly vat_tin: string;
  readonly vat_branch_code: string;
}

interface OpenBillRow {
  readonly id: number;
  readonly label: string;
  readonly items_json: string;
  readonly bill_discount_cents: number;
  readonly created_by: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly held_at: string | null;
}

interface HeldBillRow extends OpenBillRow {
  readonly cashier_name: string;
}

interface ProductLookupRow {
  readonly id: number;
  readonly name: string;
  readonly receipt_name: string;
  readonly barcode: string | null;
  readonly unit: string;
  readonly weighed: number;
  readonly price_cents: number;
  readonly vat_exempt: number;
  readonly stock_thousandths: number;
}

interface ApproverRow {
  readonly id: number;
  readonly name: string;
  readonly username: string;
  readonly role: 'owner' | 'admin' | 'user';
  readonly pin_hash: string;
  readonly discount_limit_percent: number | null;
}

interface SaleRow {
  readonly id: number;
  readonly bill_number: string;
  readonly check_code: string;
  readonly sold_at: string;
  readonly cashier_name: string;
  readonly shop_snapshot: string;
  readonly vat_tin: string;
  readonly vat_enabled: number;
  readonly vat_rate_bps: number;
  readonly vat_price_mode: VatPriceMode;
  readonly gross_cents: number;
  readonly item_discount_cents: number;
  readonly bill_discount_cents: number;
  readonly discount_total_cents: number;
  readonly net_cents: number;
  readonly taxable_net_cents: number;
  readonly vat_cents: number;
  readonly total_cents: number;
  readonly value_excluding_vat_cents: number;
}

export interface ReceiptSource {
  readonly sale: SaleResult;
  readonly shop: ReceiptShop;
  readonly vatTin: string;
}

function parseShopSnapshot(raw: string): ReceiptShop {
  const empty: ReceiptShop = {
    shopName: '',
    addressLines: [],
    telephones: [],
    emails: [],
    receiptFooter: '',
  };
  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof ReceiptShop, unknown>>;
    const strings = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
    return {
      shopName: typeof parsed.shopName === 'string' ? parsed.shopName : empty.shopName,
      addressLines: strings(parsed.addressLines),
      telephones: strings(parsed.telephones),
      emails: strings(parsed.emails),
      receiptFooter: typeof parsed.receiptFooter === 'string' ? parsed.receiptFooter : '',
    };
  } catch {
    return empty;
  }
}

interface SaleLineRow {
  readonly product_id: number;
  readonly product_name: string;
  readonly receipt_name: string;
  readonly unit: string;
  readonly weighed: number;
  readonly quantity_thousandths: number;
  readonly list_price_cents: number;
  readonly paid_unit_price_cents: number;
  readonly item_discount_cents: number;
  readonly bill_discount_cents: number;
  readonly net_cents: number;
  readonly vat_exempt: number;
  readonly vat_cents: number;
  readonly total_cents: number;
  readonly value_excluding_vat_cents: number;
}

interface PaymentRow {
  readonly method: 'cash' | 'card';
  readonly amount_cents: number;
  readonly tendered_cents: number | null;
  readonly change_cents: number;
}

interface PreparedLine {
  readonly item: HeldBillItem;
  readonly product: ProductSaleRow;
  readonly billLine: CalculatedBillLine;
  readonly paidUnitPriceCents: number;
}

interface PreparedBill {
  readonly bill: CalculatedBill;
  readonly lines: readonly PreparedLine[];
  readonly vatEnabled: boolean;
  readonly vatRateBps: number;
  readonly vatPriceMode: VatPriceMode;
}

export interface BillingServiceOptions {
  readonly now?: () => Date;
  readonly hasher?: SecretHasher;
  readonly generateCheckCode?: () => string;
}

const draftItemsSchema = z.array(heldBillItemSchema);

function defaultGenerateCheckCode(): string {
  let code = '';
  for (let index = 0; index < 4; index += 1) {
    code += CHECK_CODE_ALPHABET.charAt(crypto.randomInt(CHECK_CODE_ALPHABET.length));
  }
  return code;
}

function parseDraftItems(raw: string): HeldBillItem[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = draftItemsSchema.safeParse(parsed);
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

function actorDiscountLimit(actor: Principal): number {
  if (actor.role === 'owner') {
    return 100;
  }
  return actor.discountLimitPercent ?? 0;
}

/** True when discountCents is at most limitPercent of grossCents, without floating point. */
export function withinDiscountLimit(
  discountCents: number,
  grossCents: number,
  limitPercent: number,
): boolean {
  if (discountCents <= 0) {
    return true;
  }
  if (limitPercent >= 100) {
    return true;
  }
  if (limitPercent <= 0 || grossCents <= 0) {
    return false;
  }
  return BigInt(discountCents) * 100n <= BigInt(grossCents) * BigInt(limitPercent);
}

export class BillingService {
  private readonly db: Database.Database;
  private readonly now: () => Date;
  private readonly hasher: SecretHasher;
  private readonly generateCheckCode: () => string;
  private approvalFailures = 0;
  private approvalLockedUntil = 0;

  constructor(db: Database.Database, options: BillingServiceOptions = {}) {
    this.db = db;
    this.now = options.now ?? (() => new Date());
    this.hasher = options.hasher ?? argon2idHasher;
    this.generateCheckCode = options.generateCheckCode ?? defaultGenerateCheckCode;
  }

  private runTransaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.inTransaction) {
        this.db.exec('ROLLBACK');
      }
      throw error;
    }
  }

  private getShopRow(): ShopRow {
    const row = this.db.prepare('SELECT * FROM shop_settings WHERE id = 1').get() as
      | ShopRow
      | undefined;
    if (!row) {
      throw new AppError('NOT_FOUND', 'Shop details have not been set up yet.');
    }
    return row;
  }

  private getProductRow(productId: number): ProductSaleRow | undefined {
    return this.db
      .prepare(
        `SELECT p.id, p.name, p.receipt_name, p.unit, p.weighed, p.cost_cents, p.price_cents,
                p.vat_exempt, p.active,
                COALESCE((
                  SELECT SUM(m.quantity_change_thousandths)
                  FROM stock_movements m
                  WHERE m.product_id = p.id
                ), 0) AS stock_thousandths
         FROM products p
         WHERE p.id = ?`,
      )
      .get(productId) as ProductSaleRow | undefined;
  }

  private getOpenBillRow(): OpenBillRow | undefined {
    return this.db.prepare('SELECT * FROM held_bills WHERE open_slot = 1').get() as
      | OpenBillRow
      | undefined;
  }

  private getHeldBillRow(heldBillId: number): HeldBillRow | undefined {
    return this.db
      .prepare(
        `SELECT h.*, u.name AS cashier_name
         FROM held_bills h
         JOIN users u ON u.id = h.created_by
         WHERE h.id = ? AND h.held_at IS NOT NULL`,
      )
      .get(heldBillId) as HeldBillRow | undefined;
  }

  private getOpenDayId(): number | null {
    const row = this.db.prepare('SELECT id FROM business_days WHERE is_open = 1').get() as
      | { id: number }
      | undefined;
    return row?.id ?? null;
  }

  private prepareBill(
    items: readonly HeldBillItem[],
    billDiscountCents: number,
    options: { readonly requireActive: boolean; readonly clampBillDiscount?: boolean },
  ): PreparedBill {
    const shop = this.getShopRow();
    const products: ProductSaleRow[] = [];
    for (const item of items) {
      const product = this.getProductRow(item.productId);
      if (!product) {
        throw new AppError('NOT_FOUND', 'One of the products on this bill was not found.');
      }
      if (options.requireActive && product.active !== 1) {
        throw new AppError(
          'NOT_ALLOWED',
          `"${product.name}" is inactive and cannot be sold.`,
        );
      }
      if (product.weighed !== 1 && item.quantityThousandths % 1000 !== 0) {
        throw new AppError('INVALID_INPUT', `Enter a whole quantity for "${product.name}".`);
      }
      products.push(product);
    }

    let effectiveBillDiscount = billDiscountCents;
    if (options.clampBillDiscount === true && billDiscountCents > 0) {
      let available = 0;
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index] as HeldBillItem;
        const product = products[index] as ProductSaleRow;
        const gross = lineTotalCents(effectiveUnitPrice(item, product), item.quantityThousandths);
        const itemDiscount = item.itemDiscountCents;
        if (itemDiscount < 0 || itemDiscount > gross) {
          throw new AppError(
            'INVALID_INPUT',
            `Item discount cannot be more than the line total for "${product.name}".`,
          );
        }
        available += gross - itemDiscount;
      }
      effectiveBillDiscount = Math.min(billDiscountCents, available);
    }

    const vatEnabled = shop.vat_enabled === 1;
    let calculated: CalculatedBill;
    try {
      calculated = calculateBill({
        lines: items.map((item, index) => {
          const product = products[index] as ProductSaleRow;
          return {
            listPriceCents: effectiveUnitPrice(item, product),
            quantityThousandths: item.quantityThousandths,
            itemDiscountCents: item.itemDiscountCents,
            vatExempt: product.vat_exempt === 1,
          };
        }),
        billDiscountCents: effectiveBillDiscount,
        vat: {
          enabled: vatEnabled,
          rateBps: shop.vat_rate_bps,
          priceMode: shop.vat_price_mode,
        },
      });
    } catch (error) {
      if (error instanceof RangeError) {
        throw new AppError('INVALID_INPUT', error.message);
      }
      throw error;
    }

    const lines: PreparedLine[] = items.map((item, index) => {
      const product = products[index] as ProductSaleRow;
      const billLine = calculated.lines[index] as CalculatedBillLine;
      // Unit price actually charged after the item discount, per single unit.
      const netAfterItemDiscount = billLine.netCents + billLine.billDiscountCents;
      const paidUnitPriceCents = roundHalfUpRatio(
        BigInt(netAfterItemDiscount) * 1000n,
        BigInt(item.quantityThousandths),
      );
      return { item, product, billLine, paidUnitPriceCents };
    });

    return {
      bill: calculated,
      lines,
      vatEnabled,
      vatRateBps: shop.vat_rate_bps,
      vatPriceMode: shop.vat_price_mode,
    };
  }

  private toBillView(prepared: PreparedBill): BillView {
    const lines: BillLineView[] = prepared.lines.map(({ item, product, billLine }) => ({
      productId: product.id,
      name: product.name,
      receiptName: product.receipt_name,
      unit: product.unit,
      weighed: product.weighed === 1,
      quantityThousandths: item.quantityThousandths,
      listPriceCents: effectiveUnitPrice(item, product),
      listPriceOverridden: item.unitPriceCents !== undefined && item.unitPriceCents !== product.price_cents,
      itemDiscountCents: billLine.itemDiscountCents,
      billDiscountCents: billLine.billDiscountCents,
      netCents: billLine.netCents,
      vatExempt: product.vat_exempt === 1,
      vatCents: billLine.vatCents,
      totalCents: billLine.totalCents,
      valueExcludingVatCents: billLine.valueExcludingVatCents,
      stockThousandths: product.stock_thousandths,
      active: product.active === 1,
    }));
    return {
      lines,
      grossCents: prepared.bill.grossCents,
      itemDiscountTotalCents: prepared.bill.itemDiscountTotalCents,
      billDiscountCents: prepared.bill.billDiscountCents,
      discountTotalCents: prepared.bill.discountTotalCents,
      netCents: prepared.bill.netCents,
      taxableNetCents: prepared.bill.taxableNetCents,
      vatCents: prepared.bill.vatCents,
      totalCents: prepared.bill.totalCents,
      valueExcludingVatCents: prepared.bill.valueExcludingVatCents,
      vatEnabled: prepared.vatEnabled,
      vatRateBps: prepared.vatRateBps,
      vatPriceMode: prepared.vatPriceMode,
    };
  }

  /**
   * Keeps a stored draft usable after prices or products change: missing
   * products are dropped, duplicates ignored and over-large item discounts
   * clamped to the current line total before recalculating.
   */
  private sanitizeDraftItems(items: readonly HeldBillItem[]): HeldBillItem[] {
    const sanitized: HeldBillItem[] = [];
    const seen = new Set<number>();
    for (const item of items) {
      if (seen.has(item.productId)) {
        continue;
      }
      const product = this.getProductRow(item.productId);
      if (!product) {
        continue;
      }
      const gross = lineTotalCents(effectiveUnitPrice(item, product), item.quantityThousandths);
      seen.add(item.productId);
      sanitized.push({
        productId: item.productId,
        quantityThousandths: item.quantityThousandths,
        itemDiscountCents: Math.min(Math.max(0, item.itemDiscountCents), gross),
        ...(item.unitPriceCents === undefined ? {} : { unitPriceCents: item.unitPriceCents }),
      });
    }
    return sanitized;
  }

  private buildDraftView(items: readonly HeldBillItem[], billDiscountCents: number): BillView | null {
    try {
      const sanitized = this.sanitizeDraftItems(items);
      if (sanitized.length === 0) {
        return null;
      }
      const prepared = this.prepareBill(sanitized, billDiscountCents, {
        requireActive: false,
        clampBillDiscount: true,
      });
      return this.toBillView(prepared);
    } catch {
      // A draft that can no longer be calculated is left untouched in storage
      // and is not shown; the cashier can clear it.
      return null;
    }
  }

  private validatePayments(totalCents: number, payments: readonly PaymentInput[]): void {
    const seen = new Set<string>();
    let paid = 0;
    for (const payment of payments) {
      if (seen.has(payment.method)) {
        throw new AppError('INVALID_INPUT', 'Each payment method can appear only once.');
      }
      seen.add(payment.method);
      if (payment.method === 'cash') {
        if (payment.tenderedCents < payment.amountCents) {
          throw new AppError('INVALID_INPUT', 'Cash received must cover the cash part.');
        }
      }
      paid += payment.amountCents;
      if (!Number.isSafeInteger(paid)) {
        throw new AppError('INVALID_INPUT', 'Payment amount is too large.');
      }
    }
    if (paid !== totalCents) {
      if (paid < totalCents) {
        throw new AppError(
          'INVALID_INPUT',
          `Payments are short by ${formatCents(totalCents - paid)}.`,
        );
      }
      throw new AppError(
        'INVALID_INPUT',
        `Payments are more than the bill total by ${formatCents(paid - totalCents)}.`,
      );
    }
  }

  private assertStock(prepared: PreparedBill): void {
    for (const line of prepared.lines) {
      if (line.item.quantityThousandths > line.product.stock_thousandths) {
        throw new AppError(
          'INSUFFICIENT_STOCK',
          `Not enough stock for "${line.product.name}". On hand: ${formatQuantity(
            line.product.stock_thousandths,
          )}.`,
        );
      }
    }
  }

  private assertApprovalNotRateLimited(now: Date): void {
    const remainingMs = this.approvalLockedUntil - now.getTime();
    if (remainingMs > 0) {
      const seconds = Math.ceil(remainingMs / 1000);
      throw new AppError(
        'RATE_LIMITED',
        `Too many wrong approval PINs. Try again in ${seconds} seconds.`,
      );
    }
  }

  private async findApprover(
    pin: string,
    discountCents: number,
    grossCents: number,
  ): Promise<DiscountApprover | null> {
    const rows = this.db
      .prepare(
        `SELECT u.id, u.name, u.username, u.role, u.pin_hash, up.discount_limit_percent
         FROM users u
         LEFT JOIN user_permissions up
           ON up.user_id = u.id AND up.permission_key = 'sales.discount'
         WHERE u.active = 1
         ORDER BY CASE u.role WHEN 'owner' THEN 0 ELSE 1 END, u.id`,
      )
      .all() as ApproverRow[];

    const eligible = rows.filter((row) => {
      const limit = row.role === 'owner' ? 100 : row.discount_limit_percent;
      return limit !== null && withinDiscountLimit(discountCents, grossCents, limit);
    });

    let approver: DiscountApprover | null = null;
    for (const row of eligible) {
      const valid = await this.hasher.verify(row.pin_hash, pin);
      if (valid && approver === null) {
        const limit = row.role === 'owner' ? 100 : (row.discount_limit_percent as number);
        approver = {
          id: row.id,
          name: row.name,
          username: row.username,
          discountLimitPercent: limit,
        };
      }
    }
    return approver;
  }

  private registerApprovalFailure(
    now: Date,
    actor: Principal,
    bill: CalculatedBill,
  ): never {
    this.approvalFailures += 1;
    const attempts = this.approvalFailures;
    writeAudit(this.db, now.toISOString(), actor.id, 'discount.approval_failed', {
      attempts,
      grossCents: bill.grossCents,
      discountTotalCents: bill.discountTotalCents,
    });
    if (attempts >= MAX_APPROVAL_FAILURES) {
      const delaySeconds = failedAttemptDelaySeconds(attempts);
      this.approvalLockedUntil = now.getTime() + delaySeconds * 1000;
      throw new AppError(
        'RATE_LIMITED',
        `Too many wrong approval PINs. Try again in ${delaySeconds} seconds.`,
      );
    }
    throw new AppError('INVALID_CREDENTIALS', 'The approval PIN is not valid.');
  }

  getState(): BillingState {
    const openRow = this.getOpenBillRow();
    const bill = openRow
      ? this.buildDraftView(parseDraftItems(openRow.items_json), openRow.bill_discount_cents)
      : null;
    const dayOpen = this.getOpenDayId() !== null;
    const held = this.db
      .prepare('SELECT COUNT(*) AS count FROM held_bills WHERE held_at IS NOT NULL')
      .get() as { count: number };
    return { bill, dayOpen, heldBillsCount: held.count };
  }

  saveOpenBill(actor: Principal, input: SaveOpenBillData): BillingState {
    this.assertPriceChangesAllowed(actor, input.items);
    this.runTransaction(() => {
      if (input.items.length === 0) {
        this.db.prepare('DELETE FROM held_bills WHERE open_slot = 1').run();
        return;
      }
      this.prepareBill(input.items, input.billDiscountCents, { requireActive: false });
      const nowIso = this.now().toISOString();
      const itemsJson = JSON.stringify(input.items);
      const existing = this.getOpenBillRow();
      if (existing) {
        this.db
          .prepare(
            `UPDATE held_bills
             SET items_json = ?, bill_discount_cents = ?, created_by = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(itemsJson, input.billDiscountCents, actor.id, nowIso, existing.id);
      } else {
        this.db
          .prepare(
            `INSERT INTO held_bills
              (open_slot, label, items_json, bill_discount_cents, created_by, created_at, updated_at, held_at)
             VALUES (1, '', ?, ?, ?, ?, ?, NULL)`,
          )
          .run(itemsJson, input.billDiscountCents, actor.id, nowIso, nowIso);
      }
    });
    return this.getState();
  }

  holdBill(actor: Principal, input: HoldBillData): BillingState {
    this.runTransaction(() => {
      const open = this.getOpenBillRow();
      if (!open) {
        throw new AppError('NOT_ALLOWED', 'There is no open bill to hold.');
      }
      const rawItems = parseDraftItems(open.items_json);
      if (rawItems.length === 0) {
        throw new AppError('NOT_ALLOWED', 'There is no open bill to hold.');
      }
      let prepared: PreparedBill;
      let items: HeldBillItem[];
      try {
        items = this.sanitizeDraftItems(rawItems);
        if (items.length === 0) {
          throw new AppError('NOT_ALLOWED', 'There is no open bill to hold.');
        }
        prepared = this.prepareBill(items, open.bill_discount_cents, {
          requireActive: false,
          clampBillDiscount: true,
        });
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        throw new AppError('NOT_ALLOWED', 'This bill can no longer be calculated. Clear it instead.');
      }
      const nowIso = this.now().toISOString();
      this.db
        .prepare(
          `UPDATE held_bills
           SET open_slot = NULL, held_at = ?, label = ?, created_by = ?, updated_at = ?,
               items_json = ?, bill_discount_cents = ?
           WHERE id = ?`,
        )
        .run(
          nowIso,
          input.label.trim(),
          actor.id,
          nowIso,
          JSON.stringify(items),
          prepared.bill.billDiscountCents,
          open.id,
        );
      writeAudit(this.db, nowIso, actor.id, 'bill.held', {
        heldBillId: open.id,
        label: input.label.trim(),
        itemCount: items.length,
        totalCents: prepared.bill.totalCents,
      });
    });
    return this.getState();
  }

  lookupProducts(input: LookupProductsData): SellableProduct[] {
    const query = input.query.trim();
    if (query === '') {
      return [];
    }
    const rows = this.db
      .prepare(
        `SELECT p.id, p.name, p.receipt_name, p.barcode, p.unit, p.weighed, p.price_cents,
                p.vat_exempt,
                COALESCE((
                  SELECT SUM(m.quantity_change_thousandths)
                  FROM stock_movements m
                  WHERE m.product_id = p.id
                ), 0) AS stock_thousandths
         FROM products p
         WHERE p.active = 1
           AND (
             COALESCE(p.barcode, '') = ?
             OR instr(COALESCE(p.barcode, ''), ?) > 0
             OR instr(lower(p.name), lower(?)) > 0
             OR instr(lower(p.receipt_name), lower(?)) > 0
           )
         ORDER BY CASE WHEN COALESCE(p.barcode, '') = ? THEN 0 ELSE 1 END,
                  p.name COLLATE NOCASE ASC
         LIMIT 50`,
      )
      .all(query, query, query, query, query) as ProductLookupRow[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      receiptName: row.receipt_name,
      barcode: row.barcode ?? '',
      unit: row.unit,
      weighed: row.weighed === 1,
      priceCents: row.price_cents,
      vatExempt: row.vat_exempt === 1,
      stockThousandths: row.stock_thousandths,
    }));
  }

  listHeldBills(): HeldBillSummary[] {
    const rows = this.db
      .prepare(
        `SELECT h.*, u.name AS cashier_name
         FROM held_bills h
         JOIN users u ON u.id = h.created_by
         WHERE h.held_at IS NOT NULL
         ORDER BY h.held_at ASC, h.id ASC`,
      )
      .all() as HeldBillRow[];
    return rows.map((row) => {
      const items = parseDraftItems(row.items_json);
      let totalCents: number;
      try {
        const prepared = this.prepareBill(items, row.bill_discount_cents, {
          requireActive: false,
          clampBillDiscount: true,
        });
        totalCents = prepared.bill.totalCents;
      } catch {
        totalCents = 0;
      }
      return {
        id: row.id,
        label: row.label,
        itemCount: items.length,
        totalCents,
        heldAt: row.held_at as string,
        cashierName: row.cashier_name,
      };
    });
  }

  resumeHeldBill(actor: Principal, input: HeldBillIdInput): BillingState {
    this.runTransaction(() => {
      const held = this.getHeldBillRow(input.heldBillId);
      if (!held) {
        throw new AppError('NOT_FOUND', 'Held bill not found.');
      }
      const nowIso = this.now().toISOString();
      const open = this.getOpenBillRow();
      let swapped = false;
      if (open) {
        const openItems = parseDraftItems(open.items_json);
        if (openItems.length > 0) {
          this.db
            .prepare(
              `UPDATE held_bills
               SET open_slot = NULL, held_at = ?, label = '', created_by = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(nowIso, actor.id, nowIso, open.id);
          swapped = true;
        } else {
          this.db.prepare('DELETE FROM held_bills WHERE id = ?').run(open.id);
        }
      }
      this.db
        .prepare(
          `UPDATE held_bills
           SET open_slot = 1, held_at = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(nowIso, held.id);
      writeAudit(this.db, nowIso, actor.id, 'bill.resumed', {
        heldBillId: held.id,
        label: held.label,
        swapped,
      });
    });
    return this.getState();
  }

  discardOpenBill(actor: Principal): DiscardResult {
    return this.runTransaction(() => {
      const open = this.getOpenBillRow();
      if (!open) {
        return { discarded: false };
      }
      const items = parseDraftItems(open.items_json);
      this.db.prepare('DELETE FROM held_bills WHERE id = ?').run(open.id);
      if (items.length > 0) {
        writeAudit(this.db, this.now().toISOString(), actor.id, 'bill.discarded', {
          source: 'open',
          itemCount: items.length,
          billDiscountCents: open.bill_discount_cents,
        });
      }
      return { discarded: true };
    });
  }

  discardHeldBill(actor: Principal, input: HeldBillIdInput): DiscardResult {
    return this.runTransaction(() => {
      const held = this.getHeldBillRow(input.heldBillId);
      if (!held) {
        throw new AppError('NOT_FOUND', 'Held bill not found.');
      }
      const items = parseDraftItems(held.items_json);
      this.db.prepare('DELETE FROM held_bills WHERE id = ?').run(held.id);
      writeAudit(this.db, this.now().toISOString(), actor.id, 'bill.discarded', {
        source: 'held',
        heldBillId: held.id,
        label: held.label,
        itemCount: items.length,
        billDiscountCents: held.bill_discount_cents,
      });
      return { discarded: true };
    });
  }

  private getSaleRowByRequestId(clientRequestId: string): SaleRow | undefined {
    return this.db
      .prepare('SELECT * FROM sales WHERE client_request_id = ?')
      .get(clientRequestId) as SaleRow | undefined;
  }

  private loadSaleResult(row: SaleRow): SaleResult {
    const lineRows = this.db
      .prepare('SELECT * FROM sale_lines WHERE sale_id = ? ORDER BY line_number ASC')
      .all(row.id) as SaleLineRow[];
    const paymentRows = this.db
      .prepare('SELECT * FROM payments WHERE sale_id = ? ORDER BY id ASC')
      .all(row.id) as PaymentRow[];
    const lines: SaleLineView[] = lineRows.map((line) => ({
      productId: line.product_id,
      productName: line.product_name,
      receiptName: line.receipt_name,
      unit: line.unit,
      weighed: line.weighed === 1,
      quantityThousandths: line.quantity_thousandths,
      listPriceCents: line.list_price_cents,
      paidUnitPriceCents: line.paid_unit_price_cents,
      itemDiscountCents: line.item_discount_cents,
      billDiscountCents: line.bill_discount_cents,
      netCents: line.net_cents,
      vatExempt: line.vat_exempt === 1,
      vatCents: line.vat_cents,
      totalCents: line.total_cents,
      valueExcludingVatCents: line.value_excluding_vat_cents,
    }));
    const payments: SalePaymentView[] = paymentRows.map((payment) => ({
      method: payment.method,
      amountCents: payment.amount_cents,
      tenderedCents: payment.tendered_cents,
      changeCents: payment.change_cents,
    }));
    const changeCents = payments.reduce((sum, payment) => sum + payment.changeCents, 0);
    return {
      saleId: row.id,
      billNumber: row.bill_number,
      checkCode: row.check_code,
      soldAt: row.sold_at,
      cashierName: row.cashier_name,
      lines,
      grossCents: row.gross_cents,
      itemDiscountTotalCents: row.item_discount_cents,
      billDiscountCents: row.bill_discount_cents,
      discountTotalCents: row.discount_total_cents,
      netCents: row.net_cents,
      taxableNetCents: row.taxable_net_cents,
      vatCents: row.vat_cents,
      totalCents: row.total_cents,
      valueExcludingVatCents: row.value_excluding_vat_cents,
      vatEnabled: row.vat_enabled === 1,
      vatRateBps: row.vat_rate_bps,
      vatPriceMode: row.vat_price_mode,
      payments,
      changeCents,
    };
  }

  private assertPriceChangesAllowed(actor: Principal, items: readonly HeldBillItem[]): void {
    if (actor.role === 'owner' || actor.role === 'admin') {
      return;
    }
    const open = this.db.prepare('SELECT items_json FROM held_bills WHERE open_slot = 1').get() as
      | { items_json: string }
      | undefined;
    const kept = new Map<number, number | undefined>(
      (open === undefined ? [] : parseDraftItems(open.items_json)).map((item) => [
        item.productId,
        item.unitPriceCents,
      ]),
    );
    for (const item of items) {
      if (item.unitPriceCents === undefined || kept.get(item.productId) === item.unitPriceCents) {
        continue;
      }
      const row = this.db
        .prepare('SELECT price_cents FROM products WHERE id = ?')
        .get(item.productId) as { price_cents: number } | undefined;
      if (row !== undefined && row.price_cents !== item.unitPriceCents) {
        throw new AppError('FORBIDDEN', 'Only the owner or an admin can change a price.');
      }
    }
  }

  /** Past bills, newest first. Without a search, the latest 200; with one, every matching bill. */
  listRecentSales(search?: ReceiptSearchData): RecentSale[] {
    const filters: string[] = [];
    const params: (string | number)[] = [];
    if (search !== undefined && search.billNumber !== '') {
      filters.push('instr(upper(s.bill_number), upper(?)) > 0');
      params.push(search.billNumber);
    }
    if (search !== undefined && search.date !== '') {
      filters.push(`date(s.sold_at, '+5 hours', '+30 minutes') = ?`);
      params.push(search.date);
    }
    if (search !== undefined && search.fromTime !== '') {
      filters.push(`strftime('%H:%M', s.sold_at, '+5 hours', '+30 minutes') >= ?`);
      params.push(search.fromTime);
    }
    if (search !== undefined && search.toTime !== '') {
      filters.push(`strftime('%H:%M', s.sold_at, '+5 hours', '+30 minutes') <= ?`);
      params.push(search.toTime);
    }
    const searching = filters.length > 0;
    const where = searching ? `WHERE ${filters.join(' AND ')}` : '';
    if (!searching) {
      params.push(RECENT_SALES_LIMIT);
    }
    const rows = this.db
      .prepare(
        `SELECT s.id, s.bill_number, s.sold_at, s.cashier_name, s.total_cents,
                ${CANCEL_REASON_SQL} AS cancel_reason
         FROM sales s
         ${where}
         ORDER BY s.id DESC
         ${searching ? '' : 'LIMIT ?'}`,
      )
      .all(...params) as RecentSaleRow[];
    return rows.map((row) => ({
      saleId: row.id,
      billNumber: row.bill_number,
      soldAt: row.sold_at,
      cashierName: row.cashier_name,
      totalCents: row.total_cents,
      cancelReason: row.cancel_reason,
    }));
  }

  /** A saved bill with when it was started and finished, for the receipt history. */
  getSaleHistory(saleId: number): SaleHistory | null {
    const row = this.db
      .prepare(
        `SELECT s.bill_started_at, s.sold_at, ${CANCEL_REASON_SQL} AS cancel_reason
         FROM sales s WHERE s.id = ?`,
      )
      .get(saleId) as
      | { bill_started_at: string | null; sold_at: string; cancel_reason: string | null }
      | undefined;
    const source = row === undefined ? null : this.getReceiptSource(saleId);
    if (row === undefined || source === null) {
      return null;
    }
    return {
      sale: source.sale,
      startedAt: row.bill_started_at,
      endedAt: row.sold_at,
      cancelReason: row.cancel_reason,
    };
  }
  /** The saved sale plus the shop details it was made with, for printing. */
  getReceiptSource(saleId: number): ReceiptSource | null {
    const row = this.db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId) as SaleRow | undefined;
    if (!row) {
      return null;
    }
    return {
      sale: this.loadSaleResult(row),
      shop: parseShopSnapshot(row.shop_snapshot),
      vatTin: row.vat_tin,
    };
  }

  private findExistingSale(clientRequestId: string): SaleResult | null {
    const row = this.getSaleRowByRequestId(clientRequestId);
    return row ? this.loadSaleResult(row) : null;
  }

  async createSale(actor: Principal, input: CreateSaleData): Promise<SaleResult> {
    const existing = this.findExistingSale(input.clientRequestId);
    if (existing) {
      return existing;
    }

    if (this.getOpenDayId() === null) {
      throw new AppError('DAY_NOT_OPEN', 'Open the business day before making a sale.');
    }

    this.assertPriceChangesAllowed(actor, input.items);
    const preBill = this.prepareBill(input.items, input.billDiscountCents, {
      requireActive: true,
    });
    this.assertStock(preBill);
    this.validatePayments(preBill.bill.totalCents, input.payments);

    const cashierLimit = actorDiscountLimit(actor);
    let approver: DiscountApprover | null = null;
    if (!withinDiscountLimit(preBill.bill.discountTotalCents, preBill.bill.grossCents, cashierLimit)) {
      if (input.discountApprovalPin === undefined) {
        throw new AppError(
          'DISCOUNT_APPROVAL_REQUIRED',
          'This discount is above your limit. Ask someone who can approve it to enter their PIN.',
        );
      }
      const now = this.now();
      this.assertApprovalNotRateLimited(now);
      approver = await this.findApprover(
        input.discountApprovalPin,
        preBill.bill.discountTotalCents,
        preBill.bill.grossCents,
      );
      if (!approver) {
        this.registerApprovalFailure(now, actor, preBill.bill);
      }
      this.approvalFailures = 0;
      this.approvalLockedUntil = 0;
    }

    return this.runTransaction(() => {
      const raced = this.findExistingSale(input.clientRequestId);
      if (raced) {
        return raced;
      }
      const dayId = this.getOpenDayId();
      if (dayId === null) {
        throw new AppError('DAY_NOT_OPEN', 'Open the business day before making a sale.');
      }
      const prepared = this.prepareBill(input.items, input.billDiscountCents, {
        requireActive: true,
      });
      this.assertStock(prepared);
      this.validatePayments(prepared.bill.totalCents, input.payments);

      const stillOverLimit = !withinDiscountLimit(
        prepared.bill.discountTotalCents,
        prepared.bill.grossCents,
        cashierLimit,
      );
      if (
        stillOverLimit &&
        (approver === null ||
          !withinDiscountLimit(
            prepared.bill.discountTotalCents,
            prepared.bill.grossCents,
            approver.discountLimitPercent,
          ))
      ) {
        throw new AppError(
          'CONFLICT',
          'Product prices changed while the discount was being approved. Please try again.',
        );
      }

      const now = this.now();
      const nowIso = now.toISOString();
      const shop = this.getShopRow();
      const counter = this.db
        .prepare("UPDATE counters SET value = value + 1 WHERE name = 'bill' RETURNING value")
        .get() as { value: number };
      const billNumber = `B-${String(counter.value).padStart(6, '0')}`;
      const checkCode = this.generateCheckCode();
      if (!CHECK_CODE_PATTERN.test(checkCode)) {
        throw new Error('The check code generator returned an invalid code.');
      }
      const shopSnapshot = {
        shopName: shop.shop_name,
        addressLines: [shop.address_line_1, shop.address_line_2, shop.address_line_3].filter(Boolean),
        telephones: [shop.telephone_1, shop.telephone_2].filter(Boolean),
        emails: [shop.email_1, shop.email_2].filter(Boolean),
        receiptFooter: shop.receipt_footer,
      };

      const openBill = this.db
        .prepare('SELECT created_at FROM held_bills WHERE open_slot = 1')
        .get() as { created_at: string } | undefined;
      const saleResult = this.db
        .prepare(
          `INSERT INTO sales
            (bill_number, check_code, client_request_id, business_day_id, cashier_id,
             cashier_name, sold_at, shop_snapshot, vat_enabled, vat_rate_bps, vat_price_mode,
             vat_tin, vat_branch_code, gross_cents, item_discount_cents, bill_discount_cents,
             discount_total_cents, net_cents, taxable_net_cents, vat_cents, total_cents,
             value_excluding_vat_cents, bill_started_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          billNumber,
          checkCode,
          input.clientRequestId,
          dayId,
          actor.id,
          actor.name,
          nowIso,
          JSON.stringify(shopSnapshot),
          prepared.vatEnabled ? 1 : 0,
          prepared.vatRateBps,
          prepared.vatPriceMode,
          shop.vat_tin,
          shop.vat_branch_code,
          prepared.bill.grossCents,
          prepared.bill.itemDiscountTotalCents,
          prepared.bill.billDiscountCents,
          prepared.bill.discountTotalCents,
          prepared.bill.netCents,
          prepared.bill.taxableNetCents,
          prepared.bill.vatCents,
          prepared.bill.totalCents,
          prepared.bill.valueExcludingVatCents,
          openBill?.created_at ?? null,
        );
      const saleId = Number(saleResult.lastInsertRowid);

      const insertLine = this.db.prepare(
        `INSERT INTO sale_lines
          (sale_id, line_number, product_id, product_name, receipt_name, unit, weighed,
           quantity_thousandths, list_price_cents, paid_unit_price_cents, cost_cents,
           gross_cents, item_discount_cents, bill_discount_cents, net_cents, vat_exempt,
           vat_cents, total_cents, value_excluding_vat_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertMovement = this.db.prepare(
        `INSERT INTO stock_movements
          (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
           goods_receipt_line_id, reason, user_id)
         VALUES (?, ?, 'sale', ?, NULL, NULL, '', ?)`,
      );
      const saleLines: SaleLineView[] = [];
      prepared.lines.forEach((line, index) => {
        const lineNumber = index + 1;
        const product = line.product;
        const billLine = line.billLine;
        insertLine.run(
          saleId,
          lineNumber,
          product.id,
          product.name,
          product.receipt_name,
          product.unit,
          product.weighed,
          line.item.quantityThousandths,
          effectiveUnitPrice(line.item, product),
          line.paidUnitPriceCents,
          product.cost_cents,
          billLine.grossCents,
          billLine.itemDiscountCents,
          billLine.billDiscountCents,
          billLine.netCents,
          product.vat_exempt,
          billLine.vatCents,
          billLine.totalCents,
          billLine.valueExcludingVatCents,
        );
        insertMovement.run(product.id, nowIso, -line.item.quantityThousandths, actor.id);
        if (effectiveUnitPrice(line.item, product) !== product.price_cents) {
          writeAudit(this.db, nowIso, actor.id, 'price.changed', {
            saleId,
            billNumber,
            productId: product.id,
            productName: product.name,
            listPriceCents: product.price_cents,
            chargedPriceCents: effectiveUnitPrice(line.item, product),
          });
        }
        saleLines.push({
          productId: product.id,
          productName: product.name,
          receiptName: product.receipt_name,
          unit: product.unit,
          weighed: product.weighed === 1,
          quantityThousandths: line.item.quantityThousandths,
          listPriceCents: effectiveUnitPrice(line.item, product),
          paidUnitPriceCents: line.paidUnitPriceCents,
          itemDiscountCents: billLine.itemDiscountCents,
          billDiscountCents: billLine.billDiscountCents,
          netCents: billLine.netCents,
          vatExempt: product.vat_exempt === 1,
          vatCents: billLine.vatCents,
          totalCents: billLine.totalCents,
          valueExcludingVatCents: billLine.valueExcludingVatCents,
        });
      });

      const insertPayment = this.db.prepare(
        `INSERT INTO payments (sale_id, method, amount_cents, tendered_cents, change_cents, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const salePayments: SalePaymentView[] = [];
      for (const payment of input.payments) {
        if (payment.method === 'cash') {
          const changeCents = payment.tenderedCents - payment.amountCents;
          insertPayment.run(
            saleId,
            'cash',
            payment.amountCents,
            payment.tenderedCents,
            changeCents,
            nowIso,
          );
          salePayments.push({
            method: 'cash',
            amountCents: payment.amountCents,
            tenderedCents: payment.tenderedCents,
            changeCents,
          });
        } else {
          insertPayment.run(saleId, 'card', payment.amountCents, null, 0, nowIso);
          salePayments.push({
            method: 'card',
            amountCents: payment.amountCents,
            tenderedCents: null,
            changeCents: 0,
          });
        }
      }

      this.db.prepare('DELETE FROM held_bills WHERE open_slot = 1').run();

      if (approver !== null) {
        writeAudit(this.db, nowIso, approver.id, 'discount.approved', {
          saleId,
          billNumber,
          cashierId: actor.id,
          cashierName: actor.name,
          approverId: approver.id,
          approverName: approver.name,
          grossCents: prepared.bill.grossCents,
          discountTotalCents: prepared.bill.discountTotalCents,
          itemDiscountTotalCents: prepared.bill.itemDiscountTotalCents,
          billDiscountCents: prepared.bill.billDiscountCents,
        });
      }

      const cashCents = salePayments
        .filter((payment) => payment.method === 'cash')
        .reduce((sum, payment) => sum + payment.amountCents, 0);
      const cardCents = salePayments
        .filter((payment) => payment.method === 'card')
        .reduce((sum, payment) => sum + payment.amountCents, 0);
      const changeCents = salePayments.reduce((sum, payment) => sum + payment.changeCents, 0);
      writeAudit(this.db, nowIso, actor.id, 'sale.completed', {
        saleId,
        billNumber,
        totalCents: prepared.bill.totalCents,
        vatCents: prepared.bill.vatCents,
        discountTotalCents: prepared.bill.discountTotalCents,
        lineCount: saleLines.length,
        cashCents,
        cardCents,
        changeCents,
      });

      return {
        saleId,
        billNumber,
        checkCode,
        soldAt: nowIso,
        cashierName: actor.name,
        lines: saleLines,
        grossCents: prepared.bill.grossCents,
        itemDiscountTotalCents: prepared.bill.itemDiscountTotalCents,
        billDiscountCents: prepared.bill.billDiscountCents,
        discountTotalCents: prepared.bill.discountTotalCents,
        netCents: prepared.bill.netCents,
        taxableNetCents: prepared.bill.taxableNetCents,
        vatCents: prepared.bill.vatCents,
        totalCents: prepared.bill.totalCents,
        valueExcludingVatCents: prepared.bill.valueExcludingVatCents,
        vatEnabled: prepared.vatEnabled,
        vatRateBps: prepared.vatRateBps,
        vatPriceMode: prepared.vatPriceMode,
        payments: salePayments,
        changeCents,
      };
    });
  }
}
