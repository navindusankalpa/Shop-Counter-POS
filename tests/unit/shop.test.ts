import { afterEach, describe, expect, it } from 'vitest';
import { AuthService } from '../../src/main/services/authService';
import { ShopService } from '../../src/main/services/shopService';
import type { Principal } from '../../src/shared/auth';
import {
  bpsToPercent,
  percentToBps,
  shopDetailsSchema,
  taxSettingsSchema,
  type ShopDetails,
  type TaxSettings,
} from '../../src/shared/shop';
import {
  createTestDatabase,
  createTestHasher,
  expectAppError,
  ownerInput,
  parseShopDetails,
  TEST_OWNER_PASSWORD,
  TEST_SHOP,
} from './testSupport';

type TestDb = ReturnType<typeof createTestDatabase>;
const openDbs: TestDb[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close();
  }
});

async function createWorld() {
  const db = createTestDatabase();
  openDbs.push(db);
  const hasher = createTestHasher();
  const auth = new AuthService(db, { hasher });
  const shop = new ShopService(db);
  await auth.setupOwner(ownerInput());
  await auth.signIn({ username: 'nimal', password: TEST_OWNER_PASSWORD });
  const owner = auth.getPrincipal() as Principal;
  return { db, shop, owner };
}

const VALID_TAX: TaxSettings = {
  vatEnabled: true,
  vatRateBps: 1800,
  vatPriceMode: 'inclusive',
  vatTin: '123456789',
  vatBranchCode: 'BR-01',
};

describe('shop details schema', () => {
  it('accepts and trims valid shop details with up to three lines, two phones and two emails', () => {
    const details = parseShopDetails({
      shopName: '  Perera Stores  ',
      addressLines: [' 12 Temple Street ', 'Kandy', 'Sri Lanka'],
      telephones: ['081 222 3344', '+94 81 222 3345'],
      emails: ['shop@example.com', 'owner@example.com'],
      receiptFooter: '  Thank you  ',
    });
    expect(details).toEqual({
      shopName: 'Perera Stores',
      addressLines: ['12 Temple Street', 'Kandy', 'Sri Lanka'],
      telephones: ['081 222 3344', '+94 81 222 3345'],
      emails: ['shop@example.com', 'owner@example.com'],
      receiptFooter: 'Thank you',
    });
  });

  it('requires a shop name and refuses too many or malformed details', () => {
    const base: ShopDetails = {
      shopName: 'Perera Stores',
      addressLines: [],
      telephones: [],
      emails: [],
      receiptFooter: '',
    };
    expect(shopDetailsSchema.safeParse({ ...base, shopName: '   ' }).success).toBe(false);
    expect(shopDetailsSchema.safeParse({ ...base, addressLines: ['1', '2', '3', '4'] }).success).toBe(
      false,
    );
    expect(shopDetailsSchema.safeParse({ ...base, addressLines: [''] }).success).toBe(false);
    expect(shopDetailsSchema.safeParse({ ...base, telephones: ['1', '2', '3'] }).success).toBe(false);
    expect(shopDetailsSchema.safeParse({ ...base, telephones: ['call us'] }).success).toBe(false);
    expect(shopDetailsSchema.safeParse({ ...base, emails: ['a@b.com', 'c@d.com', 'e@f.com'] }).success).toBe(
      false,
    );
    expect(shopDetailsSchema.safeParse({ ...base, emails: ['not-an-email'] }).success).toBe(false);
    expect(shopDetailsSchema.safeParse({ ...base, emails: [''] }).success).toBe(false);
    expect(shopDetailsSchema.safeParse({ ...base, receiptFooter: 'x'.repeat(301) }).success).toBe(
      false,
    );
    expect(shopDetailsSchema.safeParse({ ...base, extra: true }).success).toBe(false);
  });
});

describe('tax settings schema and percent conversion', () => {
  it('defaults VAT off at 18% inclusive and accepts valid registered settings', () => {
    const defaults = taxSettingsSchema.parse({
      vatEnabled: false,
      vatRateBps: 1800,
      vatPriceMode: 'inclusive',
    });
    expect(defaults).toEqual({
      vatEnabled: false,
      vatRateBps: 1800,
      vatPriceMode: 'inclusive',
      vatTin: '',
      vatBranchCode: '',
    });
    expect(taxSettingsSchema.parse(VALID_TAX)).toEqual(VALID_TAX);
    expect(
      taxSettingsSchema.safeParse({ ...VALID_TAX, vatEnabled: false, vatRateBps: 0 }).success,
    ).toBe(true);
    expect(taxSettingsSchema.safeParse({ ...VALID_TAX, vatPriceMode: 'exclusive' }).success).toBe(
      true,
    );
  });

  it('refuses invalid VAT rates, modes, TINs and branch codes', () => {
    expect(taxSettingsSchema.safeParse({ ...VALID_TAX, vatEnabled: true, vatRateBps: 0 }).success).toBe(
      false,
    );
    expect(taxSettingsSchema.safeParse({ ...VALID_TAX, vatRateBps: -1 }).success).toBe(false);
    expect(taxSettingsSchema.safeParse({ ...VALID_TAX, vatRateBps: 10001 }).success).toBe(false);
    expect(taxSettingsSchema.safeParse({ ...VALID_TAX, vatRateBps: 1800.5 }).success).toBe(false);
    expect(taxSettingsSchema.safeParse({ ...VALID_TAX, vatPriceMode: 'mixed' }).success).toBe(false);
    expect(taxSettingsSchema.safeParse({ ...VALID_TAX, vatTin: '12345' }).success).toBe(false);
    expect(taxSettingsSchema.safeParse({ ...VALID_TAX, vatTin: '12345678A' }).success).toBe(false);
    expect(taxSettingsSchema.safeParse({ ...VALID_TAX, vatBranchCode: 'BR 01' }).success).toBe(false);
    expect(taxSettingsSchema.safeParse({ ...VALID_TAX, vatBranchCode: 'X'.repeat(11) }).success).toBe(
      false,
    );
    expect(taxSettingsSchema.safeParse({ ...VALID_TAX, extra: true }).success).toBe(false);
  });

  it('converts percentages and basis points exactly without floating point', () => {
    expect(percentToBps('18')).toBe(1800);
    expect(percentToBps('18.00')).toBe(1800);
    expect(percentToBps('7.5')).toBe(750);
    expect(percentToBps('0.05')).toBe(5);
    expect(percentToBps('100')).toBe(10000);
    expect(percentToBps('-1')).toBeNull();
    expect(percentToBps('18.555')).toBeNull();
    expect(percentToBps('abc')).toBeNull();
    expect(percentToBps('')).toBeNull();

    expect(bpsToPercent(1800)).toBe('18');
    expect(bpsToPercent(1850)).toBe('18.5');
    expect(bpsToPercent(1805)).toBe('18.05');
    expect(bpsToPercent(5)).toBe('0.05');
    expect(bpsToPercent(0)).toBe('0');
    expect(bpsToPercent(10000)).toBe('100');
  });
});

describe('shop and tax service', () => {
  it('returns shop details stored during setup', async () => {
    const { shop } = await createWorld();
    expect(shop.getShopDetails()).toEqual(TEST_SHOP);
  });

  it('updates shop details and records an audit entry', async () => {
    const { db, shop, owner } = await createWorld();
    const updated = shop.updateShopDetails(
      {
        shopName: 'Perera Super Centre',
        addressLines: ['45 Main Street', 'Colombo 05', 'Sri Lanka'],
        telephones: ['011 234 5678', '077 123 4567'],
        emails: ['hello@perera.lk', 'owner@perera.lk'],
        receiptFooter: 'Come again',
      },
      owner,
    );
    expect(updated).toEqual({
      shopName: 'Perera Super Centre',
      addressLines: ['45 Main Street', 'Colombo 05', 'Sri Lanka'],
      telephones: ['011 234 5678', '077 123 4567'],
      emails: ['hello@perera.lk', 'owner@perera.lk'],
      receiptFooter: 'Come again',
    });
    expect(shop.getShopDetails()).toEqual(updated);

    // Clearing optional fields stores empty strings but returns only filled lines.
    const cleared = shop.updateShopDetails(
      { shopName: 'Perera Stores', addressLines: [], telephones: [], emails: [], receiptFooter: '' },
      owner,
    );
    expect(cleared).toEqual({
      shopName: 'Perera Stores',
      addressLines: [],
      telephones: [],
      emails: [],
      receiptFooter: '',
    });

    const audit = db
      .prepare("SELECT action, details FROM audit_log WHERE action = 'settings.shop_updated'")
      .all() as { action: string; details: string }[];
    expect(audit).toHaveLength(2);
    expect(JSON.parse(audit[1]?.details ?? '{}')).toEqual({ shopName: 'Perera Stores' });
  });

  it('returns VAT defaults, updates tax settings and records an audit entry', async () => {
    const { db, shop, owner } = await createWorld();
    expect(shop.getTaxSettings()).toEqual({
      vatEnabled: false,
      vatRateBps: 1800,
      vatPriceMode: 'inclusive',
      vatTin: '',
      vatBranchCode: '',
    });

    expect(shop.updateTaxSettings(VALID_TAX, owner)).toEqual(VALID_TAX);
    expect(shop.getTaxSettings()).toEqual(VALID_TAX);

    const audit = db
      .prepare("SELECT user_id, details FROM audit_log WHERE action = 'settings.tax_updated'")
      .get() as { user_id: number; details: string };
    expect(audit.user_id).toBe(owner.id);
    expect(JSON.parse(audit.details)).toEqual({
      vatEnabled: true,
      vatRateBps: 1800,
      vatPriceMode: 'inclusive',
    });
    // TIN and branch code are not copied into the audit log.
    expect(audit.details).not.toContain(VALID_TAX.vatTin);
  });

  it('reports missing shop settings instead of inventing them', async () => {
    const db = createTestDatabase();
    openDbs.push(db);
    const shop = new ShopService(db);
    expect(() => shop.getShopDetails()).toThrow();
    await expectAppError(
      (async () => shop.updateShopDetails(TEST_SHOP, {
        id: 1,
        name: 'Owner',
        username: 'owner',
        role: 'owner',
        permissions: new Set(),
        discountLimitPercent: 100,
      }))(),
      'NOT_FOUND',
    );
  });
});
