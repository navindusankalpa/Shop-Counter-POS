import crypto from 'node:crypto';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { expect } from 'vitest';
import { AppError } from '../../src/main/errors';
import { openDatabase } from '../../src/main/db/database';
import { applyMigrations } from '../../src/main/db/migrate';
import type { SecretHasher } from '../../src/main/services/hasher';
import type { SetupOwnerInput } from '../../src/shared/auth';
import { shopDetailsSchema, type ShopDetails } from '../../src/shared/shop';

export const realMigrationsDir = path.resolve(process.cwd(), 'migrations');

export const TEST_OWNER_PASSWORD = 'correct horse battery staple';
export const TEST_OWNER_PIN = '246810';

export const TEST_SHOP: ShopDetails = {
  shopName: 'Perera Stores',
  addressLines: ['12 Temple Street', 'Kandy'],
  telephones: ['081 222 3344'],
  emails: ['shop@example.com'],
  receiptFooter: 'Thank you for shopping with us.',
};

export function ownerInput(overrides: Partial<SetupOwnerInput> = {}): SetupOwnerInput {
  return {
    owner: {
      name: 'Nimal Perera',
      username: 'nimal',
      password: TEST_OWNER_PASSWORD,
      pin: TEST_OWNER_PIN,
    },
    shop: TEST_SHOP,
    ...overrides,
  };
}

export function createTestHasher(): SecretHasher {
  return {
    async hash(secret) {
      return `testhash:${crypto.createHash('sha256').update(secret).digest('hex')}`;
    },
    async verify(encoded, secret) {
      const candidate = `testhash:${crypto.createHash('sha256').update(secret).digest('hex')}`;
      const left = Buffer.from(encoded);
      const right = Buffer.from(candidate);
      return left.length === right.length && crypto.timingSafeEqual(left, right);
    },
  };
}

export function createTestDatabase(): Database.Database {
  const db = openDatabase(':memory:');
  applyMigrations(db, {
    migrationsDir: realMigrationsDir,
    backupDir: path.join(process.cwd(), '.unused-test-backups'),
  });
  return db;
}

export function parseShopDetails(input: unknown): ShopDetails {
  return shopDetailsSchema.parse(input);
}

export async function expectAppError(action: unknown, code: string): Promise<AppError> {
  try {
    await (typeof action === 'function' ? (action as () => unknown)() : action);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`Expected AppError ${code}`);
}
