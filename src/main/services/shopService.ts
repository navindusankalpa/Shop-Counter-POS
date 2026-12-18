import type Database from 'better-sqlite3';
import type { Principal } from '../../shared/auth';
import type { ShopDetails, TaxPriceMode, TaxSettings } from '../../shared/shop';
import { AppError } from '../errors';
import { writeAudit } from './audit';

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
  readonly vat_price_mode: TaxPriceMode;
  readonly vat_tin: string;
  readonly vat_branch_code: string;
  readonly auto_lock_minutes: number;
  readonly updated_at: string;
}

export interface ShopServiceOptions {
  readonly now?: () => Date;
}

export class ShopService {
  private readonly db: Database.Database;
  private readonly now: () => Date;

  constructor(db: Database.Database, options: ShopServiceOptions = {}) {
    this.db = db;
    this.now = options.now ?? (() => new Date());
  }

  private getRow(): ShopRow {
    const row = this.db.prepare('SELECT * FROM shop_settings WHERE id = 1').get() as
      | ShopRow
      | undefined;
    if (!row) {
      throw new AppError('NOT_FOUND', 'Shop details have not been set up yet.');
    }
    return row;
  }

  getShopDetails(): ShopDetails {
    const row = this.getRow();
    return {
      shopName: row.shop_name,
      addressLines: [row.address_line_1, row.address_line_2, row.address_line_3].filter(Boolean),
      telephones: [row.telephone_1, row.telephone_2].filter(Boolean),
      emails: [row.email_1, row.email_2].filter(Boolean),
      receiptFooter: row.receipt_footer,
    };
  }

  updateShopDetails(input: ShopDetails, actor: Principal): ShopDetails {
    const nowIso = this.now().toISOString();
    const result = this.db
      .prepare(
        `UPDATE shop_settings SET
           shop_name = ?, address_line_1 = ?, address_line_2 = ?, address_line_3 = ?,
           telephone_1 = ?, telephone_2 = ?, email_1 = ?, email_2 = ?,
           receipt_footer = ?, updated_at = ?
         WHERE id = 1`,
      )
      .run(
        input.shopName,
        input.addressLines[0] ?? '',
        input.addressLines[1] ?? '',
        input.addressLines[2] ?? '',
        input.telephones[0] ?? '',
        input.telephones[1] ?? '',
        input.emails[0] ?? '',
        input.emails[1] ?? '',
        input.receiptFooter,
        nowIso,
      );
    if (result.changes === 0) {
      throw new AppError('NOT_FOUND', 'Shop details have not been set up yet.');
    }
    writeAudit(this.db, nowIso, actor.id, 'settings.shop_updated', { shopName: input.shopName });
    return this.getShopDetails();
  }

  getTaxSettings(): TaxSettings {
    const row = this.getRow();
    return {
      vatEnabled: row.vat_enabled === 1,
      vatRateBps: row.vat_rate_bps,
      vatPriceMode: row.vat_price_mode,
      vatTin: row.vat_tin,
      vatBranchCode: row.vat_branch_code,
    };
  }

  updateTaxSettings(input: TaxSettings, actor: Principal): TaxSettings {
    const nowIso = this.now().toISOString();
    const result = this.db
      .prepare(
        `UPDATE shop_settings SET
           vat_enabled = ?, vat_rate_bps = ?, vat_price_mode = ?, vat_tin = ?,
           vat_branch_code = ?, updated_at = ?
         WHERE id = 1`,
      )
      .run(
        input.vatEnabled ? 1 : 0,
        input.vatRateBps,
        input.vatPriceMode,
        input.vatTin,
        input.vatBranchCode,
        nowIso,
      );
    if (result.changes === 0) {
      throw new AppError('NOT_FOUND', 'Shop details have not been set up yet.');
    }
    writeAudit(this.db, nowIso, actor.id, 'settings.tax_updated', {
      vatEnabled: input.vatEnabled,
      vatRateBps: input.vatRateBps,
      vatPriceMode: input.vatPriceMode,
    });
    return this.getTaxSettings();
  }
}
