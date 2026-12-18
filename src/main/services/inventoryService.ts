import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Principal } from '../../shared/auth';
import {
  isValidProductBarcode,
  shortenReceiptName,
  type AdjustStockData,
  type AdjustStockInput,
  type Category,
  type CreateCategoryData,
  type CreateProductData,
  type CreateSupplierData,
  type ListProductsData,
  type ProductImportPreview,
  type ProductImportResult,
  type ProductListResult,
  type ProductSummary,
  type ReceiveStockData,
  type StockAdjustmentResult,
  type StockReceiptResult,
  type Supplier,
  type Unit,
  type UpdateProductData,
} from '../../shared/inventory';
import { formatQuantity, lineTotalCents, weightedAverageCostCents } from '../../shared/money';
import { AppError } from '../errors';
import { writeAudit } from './audit';
import { parseProductImportCsv } from './productImport';

const PRODUCT_LIST_LIMIT = 200;
const GENERATED_BARCODE_ATTEMPTS = 100;

interface CategoryRow {
  readonly id: number;
  readonly name: string;
}

interface SupplierRow {
  readonly id: number;
  readonly name: string;
  readonly phone: string;
}

interface ProductRow {
  readonly id: number;
  readonly name: string;
  readonly receipt_name: string;
  readonly barcode: string | null;
  readonly category_id: number;
  readonly category_name: string;
  readonly unit: string;
  readonly weighed: number;
  readonly cost_cents: number;
  readonly price_cents: number;
  readonly vat_exempt: number;
  readonly low_stock_level_thousandths: number;
  readonly active: number;
  readonly stock_thousandths: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface InventoryServiceOptions {
  readonly now?: () => Date;
  readonly generateBarcode?: () => string;
}

export function canViewCost(actor: Principal): boolean {
  return actor.role === 'owner' || actor.permissions.has('cost.view');
}

function defaultGenerateBarcode(): string {
  const digits = crypto.randomInt(0, 1_000_000_000).toString().padStart(9, '0');
  return `200${digits}`;
}

export class InventoryService {
  private readonly db: Database.Database;
  private readonly now: () => Date;
  private readonly generateBarcode: () => string;

  constructor(db: Database.Database, options: InventoryServiceOptions = {}) {
    this.db = db;
    this.now = options.now ?? (() => new Date());
    this.generateBarcode = options.generateBarcode ?? defaultGenerateBarcode;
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

  private assertCategoryExists(categoryId: number): void {
    const row = this.db.prepare('SELECT 1 FROM categories WHERE id = ?').get(categoryId);
    if (!row) {
      throw new AppError('NOT_FOUND', 'Category not found.');
    }
  }

  private assertBarcodeAvailable(barcode: string, exceptProductId?: number): void {
    const row = (
      exceptProductId === undefined
        ? this.db.prepare('SELECT id FROM products WHERE barcode = ?').get(barcode)
        : this.db
            .prepare('SELECT id FROM products WHERE barcode = ? AND id <> ?')
            .get(barcode, exceptProductId)
    ) as { id: number } | undefined;
    if (row) {
      throw new AppError('CONFLICT', 'That barcode is already used by another product.');
    }
  }

  private nextGeneratedBarcode(): string {
    for (let attempt = 0; attempt < GENERATED_BARCODE_ATTEMPTS; attempt += 1) {
      const candidate = this.generateBarcode();
      if (!isValidProductBarcode(candidate)) {
        throw new Error('The barcode generator returned an invalid barcode.');
      }
      const exists = this.db.prepare('SELECT 1 FROM products WHERE barcode = ?').get(candidate);
      if (!exists) {
        return candidate;
      }
    }
    throw new Error('Could not generate a unique product barcode.');
  }

  private getProductRow(productId: number): ProductRow | undefined {
    return this.db
      .prepare(
        `SELECT p.id, p.name, p.receipt_name, p.barcode, p.category_id, c.name AS category_name,
                p.unit, p.weighed, p.cost_cents, p.price_cents, p.vat_exempt,
                p.low_stock_level_thousandths, p.active, p.created_at, p.updated_at,
                COALESCE((
                  SELECT SUM(m.quantity_change_thousandths)
                  FROM stock_movements m
                  WHERE m.product_id = p.id
                ), 0) AS stock_thousandths
         FROM products p
         JOIN categories c ON c.id = p.category_id
         WHERE p.id = ?`,
      )
      .get(productId) as ProductRow | undefined;
  }

  private toSummary(row: ProductRow, actor: Principal): ProductSummary {
    return {
      id: row.id,
      name: row.name,
      receiptName: row.receipt_name,
      barcode: row.barcode ?? '',
      categoryId: row.category_id,
      categoryName: row.category_name,
      unit: row.unit,
      weighed: row.weighed === 1,
      costCents: canViewCost(actor) ? row.cost_cents : null,
      priceCents: row.price_cents,
      vatExempt: row.vat_exempt === 1,
      lowStockLevelThousandths: row.low_stock_level_thousandths,
      active: row.active === 1,
      stockThousandths: row.stock_thousandths,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listCategories(): Category[] {
    return this.db
      .prepare('SELECT id, name FROM categories ORDER BY name COLLATE NOCASE, id')
      .all() as CategoryRow[];
  }

  createCategory(actor: Principal, input: CreateCategoryData): Category {
    const name = input.name.trim();
    const nowIso = this.now().toISOString();
    return this.runTransaction(() => {
      const existing = this.db
        .prepare('SELECT id FROM categories WHERE name = ? COLLATE NOCASE')
        .get(name);
      if (existing) {
        throw new AppError('CONFLICT', 'That category already exists.');
      }
      const result = this.db
        .prepare('INSERT INTO categories (name, created_at, updated_at) VALUES (?, ?, ?)')
        .run(name, nowIso, nowIso);
      const id = Number(result.lastInsertRowid);
      writeAudit(this.db, nowIso, actor.id, 'category.created', { categoryId: id, name });
      return { id, name };
    });
  }

  listUnits(): Unit[] {
    return this.db
      .prepare('SELECT id, name FROM units ORDER BY id')
      .all() as Unit[];
  }

  addUnit(actor: Principal, rawName: string): Unit {
    const name = rawName.trim();
    if (name === '') {
      throw new AppError('INVALID_INPUT', 'Enter a unit name.');
    }
    if (name.length > 20) {
      throw new AppError('INVALID_INPUT', 'Unit name is too long.');
    }
    const nowIso = this.now().toISOString();
    return this.runTransaction(() => {
      const existing = this.db.prepare('SELECT id FROM units WHERE name = ? COLLATE NOCASE').get(name);
      if (existing) {
        throw new AppError('CONFLICT', 'That unit already exists.');
      }
      const result = this.db
        .prepare('INSERT INTO units (name, created_at) VALUES (?, ?)')
        .run(name, nowIso);
      const id = Number(result.lastInsertRowid);
      writeAudit(this.db, nowIso, actor.id, 'unit.created', { unitId: id, name });
      return { id, name };
    });
  }

  private assertUnitExists(unit: string): void {
    const row = this.db.prepare('SELECT 1 FROM units WHERE name = ? COLLATE NOCASE').get(unit);
    if (!row) {
      throw new AppError('INVALID_INPUT', 'Choose a unit from the list, or add it first.');
    }
  }

  listSuppliers(): Supplier[] {
    return this.db
      .prepare('SELECT id, name, phone FROM suppliers ORDER BY name COLLATE NOCASE, id')
      .all() as SupplierRow[];
  }

  createSupplier(actor: Principal, input: CreateSupplierData): Supplier {
    const name = input.name.trim();
    const phone = input.phone.trim();
    const nowIso = this.now().toISOString();
    return this.runTransaction(() => {
      const existing = this.db
        .prepare('SELECT id FROM suppliers WHERE name = ? COLLATE NOCASE')
        .get(name);
      if (existing) {
        throw new AppError('CONFLICT', 'That supplier already exists.');
      }
      const result = this.db
        .prepare(
          'INSERT INTO suppliers (name, phone, created_at, updated_at) VALUES (?, ?, ?, ?)',
        )
        .run(name, phone, nowIso, nowIso);
      const id = Number(result.lastInsertRowid);
      writeAudit(this.db, nowIso, actor.id, 'supplier.created', { supplierId: id, name });
      return { id, name, phone };
    });
  }

  listProducts(actor: Principal, input: ListProductsData): ProductListResult {
    const search = input.search.trim().toLowerCase();
    const activeClause = input.includeInactive ? '' : 'AND p.active = 1';
    const params: string[] = [];
    let whereSql = '1 = 1';
    if (search !== '') {
      whereSql += ` AND (
        instr(lower(p.name), ?) > 0
        OR instr(lower(p.receipt_name), ?) > 0
        OR instr(lower(COALESCE(p.barcode, '')), ?) > 0
        OR instr(lower(c.name), ?) > 0
      )`;
      params.push(search, search, search, search);
    }
    const fromSql = 'FROM products p JOIN categories c ON c.id = p.category_id';
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS count ${fromSql} WHERE ${whereSql} ${activeClause}`)
      .get(...params) as { count: number };
    const rows = this.db
      .prepare(
        `SELECT p.id, p.name, p.receipt_name, p.barcode, p.category_id, c.name AS category_name,
                p.unit, p.weighed, p.cost_cents, p.price_cents, p.vat_exempt,
                p.low_stock_level_thousandths, p.active, p.created_at, p.updated_at,
                COALESCE((
                  SELECT SUM(m.quantity_change_thousandths)
                  FROM stock_movements m
                  WHERE m.product_id = p.id
                ), 0) AS stock_thousandths
         ${fromSql}
         WHERE ${whereSql} ${activeClause}
         ORDER BY p.active DESC, p.name COLLATE NOCASE, p.id
         LIMIT ${PRODUCT_LIST_LIMIT}`,
      )
      .all(...params) as ProductRow[];
    return { items: rows.map((row) => this.toSummary(row, actor)), total: totalRow.count };
  }

  createProduct(actor: Principal, input: CreateProductData): ProductSummary {
    const name = input.name.trim();
    const receiptName = (input.receiptName ?? shortenReceiptName(name)).trim();
    const weighed = input.weighed;
    if (!weighed && input.lowStockLevelThousandths % 1000 !== 0) {
      throw new AppError(
        'INVALID_INPUT',
        'Low-stock level must be a whole number for items sold by unit.',
      );
    }
    let barcode = input.barcode.trim();
    if (barcode !== '' && !isValidProductBarcode(barcode)) {
      throw new AppError(
        'INVALID_INPUT',
        'Barcode must be 4 to 64 letters, numbers, dots, dashes or underscores and cannot look like a receipt code.',
      );
    }
    const openingStock = input.openingStockThousandths;
    if (openingStock > 0 && !weighed && openingStock % 1000 !== 0) {
      throw new AppError(
        'INVALID_INPUT',
        'Opening stock must be a whole number for items sold by unit.',
      );
    }
    if (openingStock > 0 && !actor.permissions.has('stock.receive')) {
      throw new AppError('FORBIDDEN', 'You do not have permission to set opening stock.');
    }
    const nowIso = this.now().toISOString();
    return this.runTransaction(() => {
      this.assertCategoryExists(input.categoryId);
      const unit = input.unit.trim();
      this.assertUnitExists(unit);
      if (input.generateBarcode && barcode === '') {
        barcode = this.nextGeneratedBarcode();
      }
      if (barcode !== '') {
        this.assertBarcodeAvailable(barcode);
      }
      const result = this.db
        .prepare(
          `INSERT INTO products
            (name, receipt_name, barcode, category_id, unit, weighed, cost_cents, price_cents,
             vat_exempt, low_stock_level_thousandths, active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          name,
          receiptName,
          barcode === '' ? null : barcode,
          input.categoryId,
          unit,
          weighed ? 1 : 0,
          input.costCents,
          input.priceCents,
          input.vatExempt ? 1 : 0,
          input.lowStockLevelThousandths,
          input.active ? 1 : 0,
          nowIso,
          nowIso,
        );
      const productId = Number(result.lastInsertRowid);
      if (openingStock > 0) {
        this.db
          .prepare(
            `INSERT INTO stock_movements
              (product_id, at, movement_type, quantity_change_thousandths, reason, user_id)
             VALUES (?, ?, 'opening', ?, 'Opening stock', ?)`,
          )
          .run(productId, nowIso, openingStock, actor.id);
      }
      writeAudit(this.db, nowIso, actor.id, 'product.created', {
        productId,
        name,
        barcode: barcode === '' ? null : barcode,
        categoryId: input.categoryId,
        unit,
        priceCents: input.priceCents,
        costCents: input.costCents,
        vatExempt: input.vatExempt,
        active: input.active,
        openingStockThousandths: openingStock,
      });
      return this.toSummary(this.getProductRow(productId) as ProductRow, actor);
    });
  }

  updateProduct(actor: Principal, input: UpdateProductData): ProductSummary {
    const nowIso = this.now().toISOString();
    return this.runTransaction(() => {
      const row = this.getProductRow(input.productId);
      if (!row) {
        throw new AppError('NOT_FOUND', 'Product not found.');
      }
      const name = input.name !== undefined ? input.name.trim() : row.name;
      const receiptName =
        input.receiptName !== undefined ? input.receiptName.trim() : row.receipt_name;
      const categoryId = input.categoryId ?? row.category_id;
      if (input.unit !== undefined) {
        this.assertUnitExists(input.unit.trim());
      }
      const unit = input.unit !== undefined ? input.unit.trim() : row.unit;
      const weighed = input.weighed ?? row.weighed === 1;
      const costCents = input.costCents ?? row.cost_cents;
      const priceCents = input.priceCents ?? row.price_cents;
      const vatExempt = input.vatExempt ?? row.vat_exempt === 1;
      const lowStockLevelThousandths =
        input.lowStockLevelThousandths ?? row.low_stock_level_thousandths;
      const active = input.active ?? row.active === 1;

      if (!weighed && lowStockLevelThousandths % 1000 !== 0) {
        throw new AppError(
          'INVALID_INPUT',
          'Low-stock level must be a whole number for items sold by unit.',
        );
      }
      if (categoryId !== row.category_id) {
        this.assertCategoryExists(categoryId);
      }

      let barcode = row.barcode;
      if (input.generateBarcode === true && (input.barcode === undefined || input.barcode.trim() === '')) {
        barcode = this.nextGeneratedBarcode();
      } else if (input.barcode !== undefined) {
        const trimmed = input.barcode.trim();
        if (trimmed !== '' && !isValidProductBarcode(trimmed)) {
          throw new AppError(
            'INVALID_INPUT',
            'Barcode must be 4 to 64 letters, numbers, dots, dashes or underscores and cannot look like a receipt code.',
          );
        }
        barcode = trimmed === '' ? null : trimmed;
      }
      if (barcode !== null && barcode !== row.barcode) {
        this.assertBarcodeAvailable(barcode, row.id);
      }

      this.db
        .prepare(
          `UPDATE products SET
             name = ?, receipt_name = ?, barcode = ?, category_id = ?, unit = ?, weighed = ?,
             cost_cents = ?, price_cents = ?, vat_exempt = ?, low_stock_level_thousandths = ?,
             active = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          name,
          receiptName,
          barcode,
          categoryId,
          unit,
          weighed ? 1 : 0,
          costCents,
          priceCents,
          vatExempt ? 1 : 0,
          lowStockLevelThousandths,
          active ? 1 : 0,
          nowIso,
          row.id,
        );

      writeAudit(this.db, nowIso, actor.id, 'product.updated', {
        productId: row.id,
        name,
        priceCents,
        costCents,
        active,
        ...(priceCents !== row.price_cents ? { priceChanged: true } : {}),
      });

      return this.toSummary(this.getProductRow(row.id) as ProductRow, actor);
    });
  }

  receiveStock(actor: Principal, input: ReceiveStockData): StockReceiptResult {
    const nowIso = this.now().toISOString();
    return this.runTransaction(() => {
      if (input.supplierId !== null && input.supplierId !== undefined) {
        const supplier = this.db
          .prepare('SELECT 1 FROM suppliers WHERE id = ?')
          .get(input.supplierId);
        if (!supplier) {
          throw new AppError('NOT_FOUND', 'Supplier not found.');
        }
      }

      const seen = new Set<number>();
      const prepared = input.lines.map((line) => {
        if (seen.has(line.productId)) {
          throw new AppError(
            'INVALID_INPUT',
            'Each product can appear only once on a goods receipt.',
          );
        }
        seen.add(line.productId);
        const row = this.getProductRow(line.productId);
        if (!row) {
          throw new AppError('NOT_FOUND', 'One of the selected products was not found.');
        }
        if (row.active !== 1) {
          throw new AppError(
            'NOT_ALLOWED',
            `"${row.name}" is inactive. Enable it before receiving stock.`,
          );
        }
        if (row.weighed !== 1 && line.quantityThousandths % 1000 !== 0) {
          throw new AppError('INVALID_INPUT', `Enter a whole quantity for "${row.name}".`);
        }
        const lineTotal = lineTotalCents(line.unitCostCents, line.quantityThousandths);
        return {
          row,
          quantityThousandths: line.quantityThousandths,
          unitCostCents: line.unitCostCents,
          lineTotalCents: lineTotal,
          newStockThousandths: row.stock_thousandths + line.quantityThousandths,
          newAverageCostCents: weightedAverageCostCents(
            row.stock_thousandths,
            row.cost_cents,
            line.quantityThousandths,
            line.unitCostCents,
          ),
        };
      });

      const totalCostCents = prepared.reduce((sum, line) => sum + line.lineTotalCents, 0);
      const receiptResult = this.db
        .prepare(
          `INSERT INTO goods_receipts
            (supplier_id, reference, note, total_cost_cents, received_at, received_by)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.supplierId ?? null,
          input.reference.trim(),
          input.note.trim(),
          totalCostCents,
          nowIso,
          actor.id,
        );
      const receiptId = Number(receiptResult.lastInsertRowid);

      const insertLine = this.db.prepare(
        `INSERT INTO goods_receipt_lines
          (receipt_id, product_id, quantity_thousandths, unit_cost_cents, line_total_cents)
         VALUES (?, ?, ?, ?, ?)`,
      );
      const insertMovement = this.db.prepare(
        `INSERT INTO stock_movements
          (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
           goods_receipt_line_id, reason, user_id)
         VALUES (?, ?, 'goods_received', ?, ?, ?, '', ?)`,
      );
      const updateProductCost = this.db.prepare(
        'UPDATE products SET cost_cents = ?, updated_at = ? WHERE id = ?',
      );

      const showCost = canViewCost(actor);
      const resultLines = prepared.map((item) => {
        const lineResult = insertLine.run(
          receiptId,
          item.row.id,
          item.quantityThousandths,
          item.unitCostCents,
          item.lineTotalCents,
        );
        const lineId = Number(lineResult.lastInsertRowid);
        insertMovement.run(
          item.row.id,
          nowIso,
          item.quantityThousandths,
          item.unitCostCents,
          lineId,
          actor.id,
        );
        updateProductCost.run(item.newAverageCostCents, nowIso, item.row.id);
        return {
          productId: item.row.id,
          productName: item.row.name,
          quantityThousandths: item.quantityThousandths,
          unitCostCents: item.unitCostCents,
          lineTotalCents: item.lineTotalCents,
          newStockThousandths: item.newStockThousandths,
          newAverageCostCents: showCost ? item.newAverageCostCents : null,
        };
      });

      writeAudit(this.db, nowIso, actor.id, 'stock.received', {
        receiptId,
        supplierId: input.supplierId ?? null,
        lineCount: resultLines.length,
        totalCostCents,
      });

      return {
        receiptId,
        receivedAt: nowIso,
        totalCostCents: showCost ? totalCostCents : null,
        lines: resultLines,
      };
    });
  }

  adjustStock(actor: Principal, input: AdjustStockInput): StockAdjustmentResult {
    const reason = input.reason.trim();
    if (reason.length === 0) {
      throw new AppError('INVALID_INPUT', 'A reason is required.');
    }
    if (input.quantityChangeThousandths === 0) {
      throw new AppError('INVALID_INPUT', 'Quantity change cannot be zero.');
    }
    const nowIso = this.now().toISOString();
    return this.runTransaction(() => {
      const row = this.getProductRow(input.productId);
      if (!row) {
        throw new AppError('NOT_FOUND', 'Product not found.');
      }
      if (row.weighed !== 1 && input.quantityChangeThousandths % 1000 !== 0) {
        throw new AppError('INVALID_INPUT', `Enter a whole quantity for "${row.name}".`);
      }
      const newStock = row.stock_thousandths + input.quantityChangeThousandths;
      if (newStock < 0) {
        throw new AppError(
          'INSUFFICIENT_STOCK',
          `Not enough stock for "${row.name}". On hand: ${formatQuantity(row.stock_thousandths)}.`,
        );
      }
      const result = this.db
        .prepare(
          `INSERT INTO stock_movements
            (product_id, at, movement_type, quantity_change_thousandths, unit_cost_cents,
             goods_receipt_line_id, reason, user_id)
           VALUES (?, ?, 'adjustment', ?, NULL, NULL, ?, ?)`,
        )
        .run(input.productId, nowIso, input.quantityChangeThousandths, reason, actor.id);
      const movementId = Number(result.lastInsertRowid);
      writeAudit(this.db, nowIso, actor.id, 'stock.adjusted', {
        productId: row.id,
        name: row.name,
        quantityChangeThousandths: input.quantityChangeThousandths,
        reason,
        stockAfterThousandths: newStock,
      });
      return { productId: row.id, movementId, stockThousandths: newStock };
    });
  }

  previewProductImport(csvText: string): ProductImportPreview {
    const rows = this.db
      .prepare('SELECT barcode FROM products WHERE barcode IS NOT NULL')
      .all() as { barcode: string }[];
    const existing = new Set(rows.map((row) => row.barcode));
    return parseProductImportCsv(csvText, existing);
  }

  commitProductImport(actor: Principal, csvText: string): ProductImportResult {
    const preview = this.previewProductImport(csvText);
    if (!preview.valid) {
      const first = preview.errors[0];
      throw new AppError(
        'INVALID_INPUT',
        first ? `Row ${first.row}: ${first.message}` : 'The CSV has no valid product rows.',
      );
    }
    const nowIso = this.now().toISOString();
    return this.runTransaction(() => {
      const categoryIds = new Map<string, number>();
      for (const category of this.listCategories()) {
        categoryIds.set(category.name.toLowerCase(), category.id);
      }
      const insertCategory = this.db.prepare(
        'INSERT INTO categories (name, created_at, updated_at) VALUES (?, ?, ?)',
      );
      const insertProduct = this.db.prepare(
        `INSERT INTO products
          (name, receipt_name, barcode, category_id, unit, weighed, cost_cents, price_cents,
           vat_exempt, low_stock_level_thousandths, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
      );
      let categoriesCreated = 0;
      for (const row of preview.rows) {
        let categoryId = categoryIds.get(row.categoryName.toLowerCase());
        if (categoryId === undefined) {
          const categoryResult = insertCategory.run(row.categoryName, nowIso, nowIso);
          categoryId = Number(categoryResult.lastInsertRowid);
          categoryIds.set(row.categoryName.toLowerCase(), categoryId);
          categoriesCreated += 1;
          writeAudit(this.db, nowIso, actor.id, 'category.created', {
            categoryId,
            name: row.categoryName,
          });
        }
        insertProduct.run(
          row.name,
          row.receiptName,
          row.barcode === '' ? null : row.barcode,
          categoryId,
          row.unit,
          row.costCents,
          row.priceCents,
          row.vatExempt ? 1 : 0,
          row.lowStockLevelThousandths,
          row.active ? 1 : 0,
          nowIso,
          nowIso,
        );
      }
      writeAudit(this.db, nowIso, actor.id, 'products.imported', {
        count: preview.rows.length,
        categoriesCreated,
      });
      return { imported: preview.rows.length };
    });
  }
}

export type { AdjustStockData };
