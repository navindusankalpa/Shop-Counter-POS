import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError } from '../../src/main/errors';
import { authorize, type ChannelAccess, type Principal } from '../../src/main/ipc/auth';
import {
  createChannelDefinitions,
  createChannelHandler,
  createIpcHandlers,
  type IpcDependencies,
} from '../../src/main/ipc/router';
import { listAuditLog } from '../../src/main/services/audit';
import { AuthService } from '../../src/main/services/authService';
import { ExportService } from '../../src/main/services/exportService';
import { ReportService } from '../../src/main/services/reportService';
import { BackupService } from '../../src/main/services/backupService';
import { RestoreService } from '../../src/main/services/restoreService';
import { UpdateService } from '../../src/main/services/updateService';
import os from 'node:os';
import { BillingService } from '../../src/main/services/billingService';
import { DayService } from '../../src/main/services/dayService';
import { PrintService } from '../../src/main/services/printService';
import { ReturnService } from '../../src/main/services/returnService';
import { TaxInvoiceService } from '../../src/main/services/taxInvoiceService';
import { InventoryService } from '../../src/main/services/inventoryService';
import { ShopService } from '../../src/main/services/shopService';
import { UserService } from '../../src/main/services/userService';
import type { AuthState, RecoveryCodeResult } from '../../src/shared/auth';
import type {
  BillingState,
  DiscardResult,
  HeldBillSummary,
  SaleResult,
  SellableProduct,
} from '../../src/shared/billing';
import type {
  BusinessDayView,
  ClosedDayResult,
  DayState,
} from '../../src/shared/day';
import type { PrinterSettingsView } from '../../src/shared/printing';
import { IPC_CHANNELS, type AppStatus, type IpcResult } from '../../src/shared/ipc';
import type {
  Category,
  ProductImportPreview,
  ProductImportResult,
  ProductListResult,
  ProductSummary,
  StockAdjustmentResult,
  StockReceiptResult,
  Supplier,
} from '../../src/shared/inventory';
import { PERMISSION_KEYS, type Permission } from '../../src/shared/permissions';
import type { ShopDetails, TaxSettings } from '../../src/shared/shop';
import type { UserSummary } from '../../src/shared/users';
import {
  createTestDatabase,
  createTestHasher,
  ownerInput,
  TEST_OWNER_PASSWORD,
  TEST_OWNER_PIN,
  TEST_SHOP,
} from './testSupport';

type TestDb = ReturnType<typeof createTestDatabase>;
const openDbs: TestDb[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close();
  }
});

const ALL_PERMISSIONS = new Set<Permission>(PERMISSION_KEYS);

function makePrincipal(
  role: Principal['role'],
  permissions: ReadonlySet<Permission> = ALL_PERMISSIONS,
  discountLimitPercent: number | null = 100,
): Principal {
  return {
    id: role === 'owner' ? 1 : role === 'admin' ? 2 : 3,
    name: role === 'owner' ? 'Owner' : role === 'admin' ? 'Admin' : 'User',
    username: role,
    role,
    permissions,
    discountLimitPercent,
  };
}

function expectOk<T>(result: IpcResult<T>): T {
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error(`Expected success but got ${result.error.code}: ${result.error.message}`);
  }
  return result.data;
}

function expectError(result: IpcResult<unknown>, code: string): string {
  expect(result.ok).toBe(false);
  if (result.ok) {
    throw new Error(`Expected ${code} but call succeeded`);
  }
  expect(result.error.code).toBe(code);
  expect(result.error.message.length).toBeGreaterThan(0);
  return result.error.message;
}

function stubDeps(
  principal: Principal | null,
  options: { readonly locked?: boolean; readonly onError?: (error: unknown) => void } = {},
): IpcDependencies {
  const locked = options.locked ?? false;
  return {
    auth: {
      getPrincipal: () => (locked ? null : principal),
      isLocked: () => locked,
    } as unknown as AuthService,
    shop: {} as ShopService,
    users: {} as UserService,
    inventory: {} as InventoryService,
    billing: {} as BillingService,
    day: {} as DayService,
    printing: {} as PrintService,
    returns: {} as ReturnService,
    invoices: {} as TaxInvoiceService,
    printInvoiceDocument: async () => undefined,
    reports: {} as ReportService,
    exports: {} as ExportService,
    chooseExportFolder: async () => null,
    saveReportPdf: async () => null,
    restore: {} as RestoreService,
    backups: {} as BackupService,
    updates: {} as UpdateService,
    onDayClosed: () => undefined,
    takeChosenRestoreFile: () => null,
    takeChosenBackupFolder: () => null,
    chooseBackupFolder: async () => null,
    chooseRestoreFile: async () => null,
    restartApp: () => undefined,
    listAudit: () => [],
    appVersion: '0.1.0',
    getSchemaVersion: () => 5,
    ...(options.onError ? { onError: options.onError } : {}),
  };
}

const PUBLIC_CHANNELS = new Set<string>([
  IPC_CHANNELS.authGetState,
  IPC_CHANNELS.authSetupOwner,
  IPC_CHANNELS.authSignIn,
  IPC_CHANNELS.authUnlock,
  IPC_CHANNELS.authSignOut,
  IPC_CHANNELS.authResetOwnerPassword,
]);

const OWNER_CHANNELS = new Set<string>([
  IPC_CHANNELS.backupChooseRestoreFile,
  IPC_CHANNELS.backupRestore,
  IPC_CHANNELS.backupGetStatus,
  IPC_CHANNELS.backupCreate,
  IPC_CHANNELS.backupSetSecondaryFolder,
  IPC_CHANNELS.backupChooseFolder,
  IPC_CHANNELS.backupSetPassphrase,
  IPC_CHANNELS.backupUnlock,
  IPC_CHANNELS.updatesGetStatus,
  IPC_CHANNELS.updatesCheck,
  IPC_CHANNELS.updatesChoose,
  IPC_CHANNELS.taxInvoiceGetStatus,
  IPC_CHANNELS.taxInvoiceSetConfirmed,
  IPC_CHANNELS.shopGetDetails,
  IPC_CHANNELS.shopUpdateDetails,
  IPC_CHANNELS.settingsGetTax,
  IPC_CHANNELS.settingsUpdateTax,
  IPC_CHANNELS.auditList,
]);

const AUTHENTICATED_CHANNELS = new Set<string>([
  IPC_CHANNELS.billingListSales,
  IPC_CHANNELS.billingGetSale,
  IPC_CHANNELS.appGetStatus,
  IPC_CHANNELS.authLock,
]);

const PERMISSION_CHANNELS: Readonly<Record<string, Permission>> = {
  [IPC_CHANNELS.usersList]: 'users.manage',
  [IPC_CHANNELS.usersCreate]: 'users.manage',
  [IPC_CHANNELS.usersUpdate]: 'users.manage',
  [IPC_CHANNELS.inventoryListCategories]: 'inventory.view',
  [IPC_CHANNELS.inventoryCreateCategory]: 'products.edit',
  [IPC_CHANNELS.inventoryListUnits]: 'inventory.view',
  [IPC_CHANNELS.inventoryAddUnit]: 'products.edit',
  [IPC_CHANNELS.inventoryListSuppliers]: 'inventory.view',
  [IPC_CHANNELS.inventoryCreateSupplier]: 'stock.receive',
  [IPC_CHANNELS.inventoryListProducts]: 'inventory.view',
  [IPC_CHANNELS.inventoryCreateProduct]: 'products.edit',
  [IPC_CHANNELS.inventoryUpdateProduct]: 'products.edit',
  [IPC_CHANNELS.inventoryReceiveStock]: 'stock.receive',
  [IPC_CHANNELS.inventoryAdjustStock]: 'stock.adjust',
  [IPC_CHANNELS.inventoryPreviewProductImport]: 'products.edit',
  [IPC_CHANNELS.inventoryImportProducts]: 'products.edit',
  [IPC_CHANNELS.billingGetState]: 'sales.create',
  [IPC_CHANNELS.billingSaveOpenBill]: 'sales.create',
  [IPC_CHANNELS.billingHoldBill]: 'sales.create',
  [IPC_CHANNELS.billingListHeldBills]: 'sales.create',
  [IPC_CHANNELS.billingResumeHeldBill]: 'sales.create',
  [IPC_CHANNELS.billingDiscardOpenBill]: 'sales.create',
  [IPC_CHANNELS.billingDiscardHeldBill]: 'sales.create',
  [IPC_CHANNELS.billingCreateSale]: 'sales.create',
  [IPC_CHANNELS.billingLookupProducts]: 'sales.create',
  [IPC_CHANNELS.dayGetState]: 'day.manage',
  [IPC_CHANNELS.dayOpen]: 'day.manage',
  [IPC_CHANNELS.dayAddCashMovement]: 'day.manage',
  [IPC_CHANNELS.dayClose]: 'day.manage',
  [IPC_CHANNELS.printingGetSettings]: 'settings.printer',
  [IPC_CHANNELS.printingUpdateSettings]: 'settings.printer',
  [IPC_CHANNELS.printingListWindowsPrinters]: 'settings.printer',
  [IPC_CHANNELS.printingTestPage]: 'settings.printer',
  [IPC_CHANNELS.printingOpenDrawer]: 'settings.printer',
  [IPC_CHANNELS.printingPrintSaleReceipt]: 'sales.create',
  [IPC_CHANNELS.returnsCreate]: 'returns.accept',
  [IPC_CHANNELS.returnsPrintSlip]: 'returns.accept',
  [IPC_CHANNELS.printingPrintDaySummary]: 'day.manage',
  [IPC_CHANNELS.dashboardGet]: 'dashboard.view',
  [IPC_CHANNELS.reportsGet]: 'reports.view',
  [IPC_CHANNELS.reportsExportCsv]: 'reports.view',
  [IPC_CHANNELS.reportsExportPdf]: 'reports.view',
  [IPC_CHANNELS.reportsExportPowerBi]: 'reports.view',
};

const ANY_PERMISSION_CHANNELS: Readonly<Record<string, readonly Permission[]>> = {
  [IPC_CHANNELS.returnsFindSale]: ['returns.accept', 'sales.create'],
  [IPC_CHANNELS.returnsGetSale]: ['returns.accept', 'sales.create'],
  [IPC_CHANNELS.taxInvoiceIssue]: ['sales.create', 'returns.accept'],
  [IPC_CHANNELS.taxInvoiceGetForSale]: ['sales.create', 'returns.accept'],
  [IPC_CHANNELS.taxInvoicePrint]: ['sales.create', 'returns.accept'],
};

const channelDefinitions = createChannelDefinitions(stubDeps(null));

function createHarness() {
  const db = createTestDatabase();
  openDbs.push(db);
  let current = new Date('2026-12-16T10:00:00.000Z');
  const now = (): Date => new Date(current);
  const hasher = createTestHasher();
  const auth = new AuthService(db, { now, hasher });
  const shop = new ShopService(db, { now });
  const users = new UserService(db, { now, hasher });
  const inventory = new InventoryService(db, { now });
  const billing = new BillingService(db, { now, hasher });
  const day = new DayService(db, { now });
  const returns = new ReturnService(db, { now });
  const invoices = new TaxInvoiceService(db, { now });
  const printing = new PrintService(db, { now, billing, day, returns });
  const reports = new ReportService(db, { now });
  const exports = new ExportService(db, reports);
  const backups = new BackupService(db, { primaryDir: os.tmpdir(), now });
  const errors: unknown[] = [];
  const handlers = createIpcHandlers({
    auth,
    shop,
    users,
    inventory,
    billing,
    day,
    printing,
    returns,
    invoices,
    reports,
    exports,
    chooseExportFolder: async () => null,
    saveReportPdf: async () => null,
    restore: new RestoreService(db, backups, {
      dataDir: os.tmpdir(),
      hasher: createTestHasher(),
      maxSchemaVersion: 8,
      keys: { prime: async () => undefined, load: () => null, save: async () => undefined },
    }),
    backups,
    updates: new UpdateService(db, {
      currentVersion: '0.1.0',
      updater: {
        checkForUpdates: async () => null,
        downloadUpdate: async () => undefined,
        installAndRestart: () => undefined,
      },
      policy: { fetchPolicy: async () => null },
      hasOpenBill: () => false,
      now,
    }),
    onDayClosed: () => undefined,
    takeChosenRestoreFile: () => null,
    takeChosenBackupFolder: () => null,
    chooseBackupFolder: async () => null,
    chooseRestoreFile: async () => null,
    restartApp: () => undefined,
    printInvoiceDocument: async () => undefined,
    listAudit: (limit) => listAuditLog(db, limit),
    appVersion: '0.1.0',
    getSchemaVersion: () => 5,
    onError: (error) => errors.push(error),
  });

  async function call<T = unknown>(channel: string, input: unknown): Promise<IpcResult<T>> {
    const handler = handlers.get(channel);
    if (!handler) {
      throw new Error(`No handler registered for ${channel}`);
    }
    return (await handler(input)) as IpcResult<T>;
  }

  return {
    db,
    auth,
    shop,
    users,
    inventory,
    billing,
    day,
    handlers,
    errors,
    call,
    advanceMs(ms: number) {
      current = new Date(current.getTime() + ms);
    },
  };
}

type Harness = ReturnType<typeof createHarness>;

async function setupThroughIpc(harness: Harness): Promise<string> {
  const result = await harness.call<RecoveryCodeResult>(
    IPC_CHANNELS.authSetupOwner,
    ownerInput(),
  );
  return expectOk(result).recoveryCode;
}

async function signInOwner(harness: Harness): Promise<AuthState> {
  return expectOk(
    await harness.call<AuthState>(IPC_CHANNELS.authSignIn, {
      username: 'nimal',
      password: TEST_OWNER_PASSWORD,
    }),
  );
}

describe('authorize', () => {
  const permissionAccess: ChannelAccess = { kind: 'permission', permission: 'sales.create' };
  const ownerAccess: ChannelAccess = { kind: 'owner' };

  it('refuses a request with no signed-in principal', () => {
    const result = authorize(null);
    expect(result).toEqual({
      ok: false,
      error: { code: 'NOT_SIGNED_IN', message: 'Please sign in.' },
    });
  });

  it('refuses a signed-in user without the required permission', () => {
    const result = authorize(makePrincipal('admin', new Set<Permission>()), permissionAccess);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('FORBIDDEN');
    }
  });

  it('allows a user holding the permission, and lets the Owner pass permission checks', () => {
    const holder = makePrincipal('admin', new Set<Permission>(['sales.create']));
    expect(authorize(holder, permissionAccess).ok).toBe(true);
    expect(authorize(makePrincipal('owner', new Set<Permission>()), permissionAccess).ok).toBe(true);
  });

  it('allows any signed-in principal on an authenticated channel', () => {
    expect(authorize(makePrincipal('user', new Set<Permission>()), { kind: 'authenticated' }).ok).toBe(
      true,
    );
  });

  it('refuses non-Owners on Owner-only channels, regardless of permissions', () => {
    for (const role of ['admin', 'user'] as const) {
      const result = authorize(makePrincipal(role, ALL_PERMISSIONS), ownerAccess);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('FORBIDDEN');
      }
    }
    expect(authorize(makePrincipal('owner', new Set<Permission>()), ownerAccess).ok).toBe(true);
  });
});

describe('channel access policy', () => {
  it('registers every IPC channel exactly once with explicit access rules', () => {
    const expected: Record<string, ChannelAccess> = {};
    for (const channel of Object.values(IPC_CHANNELS)) {
      if (PUBLIC_CHANNELS.has(channel)) {
        expected[channel] = { kind: 'public' };
      } else if (OWNER_CHANNELS.has(channel)) {
        expected[channel] = { kind: 'owner' };
      } else if (PERMISSION_CHANNELS[channel]) {
        expected[channel] = { kind: 'permission', permission: PERMISSION_CHANNELS[channel] };
      } else if (ANY_PERMISSION_CHANNELS[channel]) {
        expected[channel] = {
          kind: 'anyPermission',
          permissions: ANY_PERMISSION_CHANNELS[channel],
        };
      } else if (AUTHENTICATED_CHANNELS.has(channel)) {
        expected[channel] = { kind: 'authenticated' };
      } else {
        throw new Error(`IPC channel ${channel} is missing an explicit permission test expectation.`);
      }
    }

    const actual: Record<string, ChannelAccess> = {};
    for (const definition of channelDefinitions) {
      expect(actual[definition.channel]).toBeUndefined();
      actual[definition.channel] = definition.access ?? { kind: 'authenticated' };
    }

    expect(actual).toEqual(expected);
    expect(channelDefinitions).toHaveLength(Object.values(IPC_CHANNELS).length);
  });

  for (const definition of channelDefinitions) {
    const access = definition.access ?? { kind: 'authenticated' };

    describe(`${definition.channel} (${access.kind})`, () => {
      if (access.kind === 'public') {
        it('is deliberately public and still validates input with a schema', async () => {
          expect(PUBLIC_CHANNELS.has(definition.channel)).toBe(true);
          const handler = createChannelHandler(definition, stubDeps(null));
          expectError(await handler(undefined), 'INVALID_INPUT');
        });
        return;
      }

      it('refuses a signed-out caller', async () => {
        const handler = createChannelHandler(definition, stubDeps(null));
        expectError(await handler(undefined), 'NOT_SIGNED_IN');
      });

      it('refuses a locked session', async () => {
        const handler = createChannelHandler(definition, stubDeps(makePrincipal('owner'), { locked: true }));
        expectError(await handler(undefined), 'SESSION_LOCKED');
      });

      if (access.kind === 'owner') {
        it('refuses an Admin who holds every permission', async () => {
          const handler = createChannelHandler(definition, stubDeps(makePrincipal('admin')));
          expectError(await handler(undefined), 'FORBIDDEN');
        });

        it('refuses a User who holds every permission', async () => {
          const handler = createChannelHandler(definition, stubDeps(makePrincipal('user')));
          expectError(await handler(undefined), 'FORBIDDEN');
        });
      }

      if (access.kind === 'permission') {
        const withoutPermission = new Set<Permission>(
          PERMISSION_KEYS.filter((key) => key !== access.permission),
        );

        it(`refuses a User without ${access.permission}`, async () => {
          const handler = createChannelHandler(
            definition,
            stubDeps(makePrincipal('user', withoutPermission)),
          );
          expectError(await handler(undefined), 'FORBIDDEN');
        });

        it(`refuses an Admin without ${access.permission}`, async () => {
          const handler = createChannelHandler(
            definition,
            stubDeps(makePrincipal('admin', withoutPermission)),
          );
          expectError(await handler(undefined), 'FORBIDDEN');
        });
      }
    });
  }
});

describe('public auth channels over IPC', () => {
  it('returns only minimal auth state and refuses to repeat setup', async () => {
    const harness = createHarness();
    const initial = expectOk(await harness.call<AuthState>(IPC_CHANNELS.authGetState, {}));
    expect(initial).toEqual({ setupRequired: true, status: 'signed-out', user: null });

    expectError(
      await harness.call(IPC_CHANNELS.authUnlock, { pin: TEST_OWNER_PIN }),
      'NOT_SIGNED_IN',
    );
    const signedOut = expectOk(await harness.call<AuthState>(IPC_CHANNELS.authSignOut, {}));
    expect(signedOut.status).toBe('signed-out');
    expectError(
      await harness.call(IPC_CHANNELS.authResetOwnerPassword, {
        recoveryCode: 'AAAA-BBBB-CCCC-DDDD-EEEE',
        newPassword: 'new owner password 1',
      }),
      'INVALID_CREDENTIALS',
    );

    const recoveryCode = await setupThroughIpc(harness);
    expectError(
      await harness.call(IPC_CHANNELS.authSetupOwner, ownerInput()),
      'NOT_ALLOWED',
    );

    const state = expectOk(await harness.call<AuthState>(IPC_CHANNELS.authGetState, {}));
    expect(state).toEqual({ setupRequired: false, status: 'signed-out', user: null });
    const serialized = JSON.stringify(state);
    expect(serialized).not.toContain(recoveryCode);
    expect(serialized).not.toContain('testhash:');
    expect(serialized).not.toContain(TEST_OWNER_PASSWORD);

    expectError(
      await harness.call(IPC_CHANNELS.authSignIn, {
        username: 'nimal',
        password: 'wrong password',
      }),
      'INVALID_CREDENTIALS',
    );
  });

  it('caps an invalid input-free setup attempt before the Owner exists', async () => {
    const harness = createHarness();
    const result = await harness.call(IPC_CHANNELS.authSetupOwner, {
      owner: ownerInput().owner,
      shop: ownerInput().shop,
      extra: true,
    });
    expectError(result, 'INVALID_INPUT');
    const state = expectOk(await harness.call<AuthState>(IPC_CHANNELS.authGetState, {}));
    expect(state.setupRequired).toBe(true);
  });
});

describe('authenticated flows over IPC', () => {
  it('runs setup, sign-in, Owner settings, users and audit list end to end', async () => {
    const harness = createHarness();
    expectError(await harness.call(IPC_CHANNELS.appGetStatus, {}), 'NOT_SIGNED_IN');
    expectError(await harness.call(IPC_CHANNELS.authLock, {}), 'NOT_SIGNED_IN');

    await setupThroughIpc(harness);
    const signedIn = await signInOwner(harness);
    expect(signedIn.status).toBe('signed-in');
    expect(signedIn.user?.role).toBe('owner');

    const status = expectOk(await harness.call<AppStatus>(IPC_CHANNELS.appGetStatus, {}));
    expect(status).toEqual({ appVersion: '0.1.0', databaseReady: true, schemaVersion: 5 });

    expect(expectOk(await harness.call<ShopDetails>(IPC_CHANNELS.shopGetDetails, {}))).toEqual(
      TEST_SHOP,
    );
    const changedShop: ShopDetails = {
      shopName: 'Perera Super Centre',
      addressLines: ['45 Main Street', 'Colombo 05'],
      telephones: ['011 234 5678'],
      emails: ['hello@perera.lk'],
      receiptFooter: 'Come again',
    };
    expect(
      expectOk(await harness.call<ShopDetails>(IPC_CHANNELS.shopUpdateDetails, changedShop)),
    ).toEqual(changedShop);

    expect(expectOk(await harness.call<TaxSettings>(IPC_CHANNELS.settingsGetTax, {}))).toEqual({
      vatEnabled: false,
      vatRateBps: 1800,
      vatPriceMode: 'inclusive',
      vatTin: '',
      vatBranchCode: '',
    });
    const tax: TaxSettings = {
      vatEnabled: true,
      vatRateBps: 1800,
      vatPriceMode: 'exclusive',
      vatTin: '123456789',
      vatBranchCode: 'BR01',
    };
    expect(expectOk(await harness.call<TaxSettings>(IPC_CHANNELS.settingsUpdateTax, tax))).toEqual(
      tax,
    );

    const admin = expectOk(
      await harness.call<UserSummary>(IPC_CHANNELS.usersCreate, {
        name: 'Admin One',
        username: 'admin1',
        password: 'admin password 1',
        pin: '111111',
        role: 'admin',
      }),
    );
    expect(admin.permissions).toContain('users.manage');
    const cashier = expectOk(
      await harness.call<UserSummary>(IPC_CHANNELS.usersCreate, {
        name: 'Kamala Silva',
        username: 'kamala',
        password: 'kamala password 1',
        pin: '135790',
        role: 'user',
      }),
    );
    expect(cashier.permissions).toEqual(['sales.create', 'sales.discount', 'day.manage']);

    const list = expectOk(await harness.call<UserSummary[]>(IPC_CHANNELS.usersList, {}));
    expect(list.map((item) => item.username)).toEqual(['admin1', 'kamala']);

    const updated = expectOk(
      await harness.call<UserSummary>(IPC_CHANNELS.usersUpdate, {
        userId: cashier.id,
        name: 'Kamala Perera',
        active: false,
      }),
    );
    expect(updated).toMatchObject({ name: 'Kamala Perera', active: false });

    const audit = expectOk(
      await harness.call<{ action: string; details: Record<string, unknown> }[]>(
        IPC_CHANNELS.auditList,
        { limit: 100 },
      ),
    );
    const actions = audit.map((entry) => entry.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'auth.setup',
        'auth.sign_in',
        'settings.shop_updated',
        'settings.tax_updated',
        'user.created',
        'user.updated',
      ]),
    );
    expect(JSON.stringify(audit)).not.toContain('password');
    expect(JSON.stringify(audit)).not.toContain(TEST_OWNER_PASSWORD);

    expectOk(await harness.call<AuthState>(IPC_CHANNELS.authSignOut, {}));
    expectError(await harness.call(IPC_CHANNELS.appGetStatus, {}), 'NOT_SIGNED_IN');
    expect(harness.errors).toEqual([]);
  });

  it('locks protected channels until the PIN unlocks the session', async () => {
    const harness = createHarness();
    await setupThroughIpc(harness);
    await signInOwner(harness);

    const locked = expectOk(await harness.call<AuthState>(IPC_CHANNELS.authLock, {}));
    expect(locked).toMatchObject({ status: 'locked', user: { username: 'nimal' } });

    expectError(await harness.call(IPC_CHANNELS.appGetStatus, {}), 'SESSION_LOCKED');
    expectError(await harness.call(IPC_CHANNELS.shopGetDetails, {}), 'SESSION_LOCKED');
    expectError(await harness.call(IPC_CHANNELS.authLock, {}), 'SESSION_LOCKED');

    const state = expectOk(await harness.call<AuthState>(IPC_CHANNELS.authGetState, {}));
    expect(state.status).toBe('locked');

    expectError(
      await harness.call(IPC_CHANNELS.authUnlock, { pin: '000000' }),
      'INVALID_CREDENTIALS',
    );
    const unlocked = expectOk(
      await harness.call<AuthState>(IPC_CHANNELS.authUnlock, { pin: TEST_OWNER_PIN }),
    );
    expect(unlocked.status).toBe('signed-in');
    expectOk(await harness.call<AppStatus>(IPC_CHANNELS.appGetStatus, {}));
  });

  it('resets the Owner password with the one-time recovery code over IPC', async () => {
    const harness = createHarness();
    const recoveryCode = await setupThroughIpc(harness);
    await signInOwner(harness);

    expectError(
      await harness.call(IPC_CHANNELS.authResetOwnerPassword, {
        recoveryCode: 'AAAA-BBBB-CCCC-DDDD-EEEE',
        newPassword: 'new owner password 1',
      }),
      'INVALID_CREDENTIALS',
    );

    const reset = expectOk(
      await harness.call<RecoveryCodeResult>(IPC_CHANNELS.authResetOwnerPassword, {
        recoveryCode,
        newPassword: 'new owner password 1',
      }),
    );
    expect(reset.recoveryCode).not.toBe(recoveryCode);
    expectError(await harness.call(IPC_CHANNELS.appGetStatus, {}), 'NOT_SIGNED_IN');

    expectError(
      await harness.call(IPC_CHANNELS.authSignIn, {
        username: 'nimal',
        password: TEST_OWNER_PASSWORD,
      }),
      'INVALID_CREDENTIALS',
    );
    expect(
      expectOk(
        await harness.call<AuthState>(IPC_CHANNELS.authSignIn, {
          username: 'nimal',
          password: 'new owner password 1',
        }),
      ).status,
    ).toBe('signed-in');

    expectError(
      await harness.call(IPC_CHANNELS.authResetOwnerPassword, {
        recoveryCode,
        newPassword: 'third owner password 2',
      }),
      'INVALID_CREDENTIALS',
    );
    expectOk(
      await harness.call<RecoveryCodeResult>(IPC_CHANNELS.authResetOwnerPassword, {
        recoveryCode: reset.recoveryCode,
        newPassword: 'third owner password 2',
      }),
    );
  });

  it('lets an Admin with users.manage manage Users while Owner-only channels stay closed', async () => {
    const harness = createHarness();
    await setupThroughIpc(harness);
    await signInOwner(harness);
    const admin = expectOk(
      await harness.call<UserSummary>(IPC_CHANNELS.usersCreate, {
        name: 'Admin One',
        username: 'admin1',
        password: 'admin password 1',
        pin: '111111',
        role: 'admin',
      }),
    );
    expect(admin.permissions).toContain('users.manage');

    expectOk(await harness.call<AuthState>(IPC_CHANNELS.authSignOut, {}));
    expectOk(
      await harness.call<AuthState>(IPC_CHANNELS.authSignIn, {
        username: 'admin1',
        password: 'admin password 1',
      }),
    );

    expect(expectOk(await harness.call<UserSummary[]>(IPC_CHANNELS.usersList, {}))).toEqual([]);
    const cashier = expectOk(
      await harness.call<UserSummary>(IPC_CHANNELS.usersCreate, {
        name: 'Kamala Silva',
        username: 'kamala',
        password: 'kamala password 1',
        pin: '135790',
        role: 'user',
      }),
    );
    expect(cashier.permissions).toEqual(['sales.create', 'sales.discount', 'day.manage']);

    expectError(await harness.call(IPC_CHANNELS.shopGetDetails, {}), 'FORBIDDEN');
    expectError(await harness.call(IPC_CHANNELS.shopUpdateDetails, TEST_SHOP), 'FORBIDDEN');
    expectError(await harness.call(IPC_CHANNELS.settingsGetTax, {}), 'FORBIDDEN');
    expectError(await harness.call(IPC_CHANNELS.settingsUpdateTax, {}), 'FORBIDDEN');
    expectError(await harness.call(IPC_CHANNELS.auditList, { limit: 10 }), 'FORBIDDEN');
    expectError(
      await harness.call(IPC_CHANNELS.usersCreate, {
        name: 'Admin Two',
        username: 'admin2',
        password: 'admin password 2',
        pin: '222222',
        role: 'admin',
      }),
      'FORBIDDEN',
    );
    expectError(
      await harness.call(IPC_CHANNELS.usersCreate, {
        name: 'Cost Viewer',
        username: 'costly',
        password: 'costly password 1',
        pin: '333333',
        role: 'user',
        permissions: ['sales.create', 'cost.view'],
      }),
      'FORBIDDEN',
    );

    expectOk(await harness.call<AuthState>(IPC_CHANNELS.authSignOut, {}));
    expectOk(
      await harness.call<AuthState>(IPC_CHANNELS.authSignIn, {
        username: 'kamala',
        password: 'kamala password 1',
      }),
    );
    expectOk(await harness.call<AppStatus>(IPC_CHANNELS.appGetStatus, {}));
    expectError(await harness.call(IPC_CHANNELS.usersList, {}), 'FORBIDDEN');
    expectError(await harness.call(IPC_CHANNELS.shopGetDetails, {}), 'FORBIDDEN');
    expectError(await harness.call(IPC_CHANNELS.settingsGetTax, {}), 'FORBIDDEN');
    expectError(await harness.call(IPC_CHANNELS.auditList, { limit: 10 }), 'FORBIDDEN');
  });

  it('returns INVALID_INPUT for malformed requests on every protected channel', async () => {
    const harness = createHarness();
    await setupThroughIpc(harness);
    await signInOwner(harness);

    expectError(await harness.call(IPC_CHANNELS.appGetStatus, { extra: true }), 'INVALID_INPUT');
    expectError(await harness.call(IPC_CHANNELS.authLock, { extra: true }), 'INVALID_INPUT');
    expectError(await harness.call(IPC_CHANNELS.shopGetDetails, { extra: true }), 'INVALID_INPUT');
    expectError(
      await harness.call(IPC_CHANNELS.shopUpdateDetails, {
        shopName: '',
        addressLines: [],
        telephones: [],
        emails: [],
        receiptFooter: '',
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.shopUpdateDetails, {
        ...TEST_SHOP,
        emails: ['not-an-email'],
      }),
      'INVALID_INPUT',
    );
    expectError(await harness.call(IPC_CHANNELS.settingsGetTax, { extra: true }), 'INVALID_INPUT');
    expectError(
      await harness.call(IPC_CHANNELS.settingsUpdateTax, {
        vatEnabled: true,
        vatRateBps: 0,
        vatPriceMode: 'inclusive',
        vatTin: '',
        vatBranchCode: '',
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.settingsUpdateTax, {
        vatEnabled: true,
        vatRateBps: 1800,
        vatPriceMode: 'inclusive',
        vatTin: '123',
        vatBranchCode: '',
      }),
      'INVALID_INPUT',
    );
    expectError(await harness.call(IPC_CHANNELS.usersList, { extra: true }), 'INVALID_INPUT');

    const validUser = {
      name: 'Kamala Silva',
      username: 'kamala',
      password: 'kamala password 1',
      pin: '135790',
      role: 'user',
    };
    expectError(
      await harness.call(IPC_CHANNELS.usersCreate, { ...validUser, password: 'short' }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.usersCreate, { ...validUser, pin: '12345' }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.usersCreate, { ...validUser, username: 'x' }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.usersCreate, { ...validUser, role: 'owner' }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.usersCreate, { ...validUser, permissions: ['not.a.key'] }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.usersCreate, { ...validUser, discountLimitPercent: 101 }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.usersCreate, { ...validUser, extra: true }),
      'INVALID_INPUT',
    );
    expectError(await harness.call(IPC_CHANNELS.usersUpdate, { userId: 2 }), 'INVALID_INPUT');
    expectError(
      await harness.call(IPC_CHANNELS.usersUpdate, { userId: 0, name: 'X' }),
      'INVALID_INPUT',
    );
    expectError(await harness.call(IPC_CHANNELS.auditList, { limit: 0 }), 'INVALID_INPUT');
    expectError(await harness.call(IPC_CHANNELS.auditList, { limit: 500 }), 'INVALID_INPUT');
    expectError(await harness.call(IPC_CHANNELS.auditList, { extra: true }), 'INVALID_INPUT');
  });

  it('runs inventory flows over IPC, gates every action by permission and hides costs', async () => {
    const harness = createHarness();
    await setupThroughIpc(harness);
    await signInOwner(harness);

    const category = expectOk(
      await harness.call<Category>(
        IPC_CHANNELS.inventoryCreateCategory,
        { name: 'Groceries' },
      ),
    );
    const product = expectOk(
      await harness.call<ProductSummary>(IPC_CHANNELS.inventoryCreateProduct, {
        name: 'Basmati Rice 1kg',
        categoryId: category.id,
        unit: 'kg',
        weighed: true,
        costCents: 100_000,
        priceCents: 125_000,
        lowStockLevelThousandths: 1500,
      }),
    );
    expect(product).toMatchObject({ receiptName: 'Basmati Rice 1kg', stockThousandths: 0 });

    const supplier = expectOk(
      await harness.call<Supplier>(IPC_CHANNELS.inventoryCreateSupplier, {
        name: 'Lanka Distributors',
        phone: '011 234 5678',
      }),
    );
    const received = expectOk(
      await harness.call<StockReceiptResult>(IPC_CHANNELS.inventoryReceiveStock, {
        supplierId: supplier.id,
        reference: 'GRN-1',
        note: '',
        lines: [{ productId: product.id, quantityThousandths: 2500, unitCostCents: 100_000 }],
      }),
    );
    expect(received.totalCostCents).toBe(250_000);
    expect(received.lines[0]?.newStockThousandths).toBe(2500);

    const adjusted = expectOk(
      await harness.call<StockAdjustmentResult>(IPC_CHANNELS.inventoryAdjustStock, {
        productId: product.id,
        quantityChangeThousandths: -500,
        reason: 'Damaged bag',
      }),
    );
    expect(adjusted.stockThousandths).toBe(2000);

    expectError(
      await harness.call(IPC_CHANNELS.inventoryAdjustStock, {
        productId: product.id,
        quantityChangeThousandths: -3000,
        reason: 'Too much',
      }),
      'INSUFFICIENT_STOCK',
    );

    expectError(
      await harness.call(IPC_CHANNELS.inventoryCreateProduct, {
        name: 'Bad',
        categoryId: category.id,
        priceCents: 100,
        barcode: '000482-7Q4K',
      }),
      'INVALID_INPUT',
    );

    const csvText =
      'name,receipt_name,barcode,category,unit,cost,price,vat,low_stock_level,active\n' +
      'Dhal,,2222,Groceries,kg,400,520,taxable,1,yes\n' +
      'Bad,,2222,Groceries,kg,400,520,taxable,1,yes';
    const badPreview = expectOk(
      await harness.call<ProductImportPreview>(IPC_CHANNELS.inventoryPreviewProductImport, {
        csvText,
      }),
    );
    expect(badPreview.valid).toBe(false);
    expectError(
      await harness.call(IPC_CHANNELS.inventoryImportProducts, { csvText }),
      'INVALID_INPUT',
    );

    const goodCsv =
      'name,receipt_name,barcode,category,unit,cost,price,vat,low_stock_level,active\n' +
      'Dhal,,2222,Groceries,kg,400,520,taxable,1,yes\n' +
      'Cola,,,Drinks,pcs,150,200,exempt,6,no';
    expect(
      expectOk(
        await harness.call<ProductImportResult>(
          IPC_CHANNELS.inventoryImportProducts,
          { csvText: goodCsv },
        ),
      ),
    ).toEqual({ imported: 2 });

    const listed = expectOk(
      await harness.call<ProductListResult>(IPC_CHANNELS.inventoryListProducts, {
        search: '',
        includeInactive: true,
      }),
    );
    expect(listed.total).toBe(3);
    expect(listed.items.find((item) => item.name === 'Basmati Rice 1kg')?.costCents).toBe(100_000);

    const stockKeeper = expectOk(
      await harness.call<UserSummary>(IPC_CHANNELS.usersCreate, {
        name: 'Stock Keeper',
        username: 'stock',
        password: 'stock password 1',
        pin: '444444',
        role: 'user',
        permissions: ['inventory.view', 'stock.receive', 'stock.adjust'],
      }),
    );
    expect(stockKeeper.permissions).not.toContain('cost.view');

    expectOk(await harness.call<AuthState>(IPC_CHANNELS.authSignOut, {}));
    expectOk(
      await harness.call<AuthState>(IPC_CHANNELS.authSignIn, {
        username: 'stock',
        password: 'stock password 1',
      }),
    );

    const staffList = expectOk(
      await harness.call<ProductListResult>(IPC_CHANNELS.inventoryListProducts, {
        search: 'rice',
        includeInactive: true,
      }),
    );
    expect(staffList.items[0]?.costCents).toBeNull();
    const staffReceive = expectOk(
      await harness.call<StockReceiptResult>(IPC_CHANNELS.inventoryReceiveStock, {
        supplierId: null,
        reference: '',
        note: '',
        lines: [{ productId: product.id, quantityThousandths: 1000, unitCostCents: 50_000 }],
      }),
    );
    expect(staffReceive.totalCostCents).toBeNull();
    expect(staffReceive.lines[0]?.newAverageCostCents).toBeNull();

    expectError(
      await harness.call(IPC_CHANNELS.inventoryCreateProduct, {
        name: 'Nope',
        categoryId: category.id,
        priceCents: 100,
      }),
      'FORBIDDEN',
    );
    expectError(
      await harness.call(IPC_CHANNELS.inventoryUpdateProduct, {
        productId: product.id,
        priceCents: 100,
      }),
      'FORBIDDEN',
    );
    expectError(
      await harness.call(IPC_CHANNELS.inventoryCreateCategory, { name: 'Nope' }),
      'FORBIDDEN',
    );
    expectError(
      await harness.call(IPC_CHANNELS.inventoryPreviewProductImport, { csvText: goodCsv }),
      'FORBIDDEN',
    );
    expectError(
      await harness.call(IPC_CHANNELS.inventoryImportProducts, { csvText: goodCsv }),
      'FORBIDDEN',
    );
    expect(harness.errors).toEqual([]);
  });

  it('runs billing and day flows over IPC with permission gates', async () => {
    const harness = createHarness();
    await setupThroughIpc(harness);
    await signInOwner(harness);

    const category = expectOk(
      await harness.call<Category>(IPC_CHANNELS.inventoryCreateCategory, { name: 'Groceries' }),
    );
    const product = expectOk(
      await harness.call<ProductSummary>(IPC_CHANNELS.inventoryCreateProduct, {
        name: 'Samba Rice 5kg',
        categoryId: category.id,
        unit: 'pcs',
        priceCents: 125_000,
        costCents: 100_000,
        barcode: '4791001234567',
      }),
    );
    expectOk(
      await harness.call<StockReceiptResult>(IPC_CHANNELS.inventoryReceiveStock, {
        supplierId: null,
        reference: 'GRN-1',
        note: '',
        lines: [{ productId: product.id, quantityThousandths: 5000, unitCostCents: 100_000 }],
      }),
    );

    // No day is open yet, so the billing screen knows and sales are refused.
    expect(expectOk(await harness.call<BillingState>(IPC_CHANNELS.billingGetState, {}))).toEqual({
      bill: null,
      dayOpen: false,
      heldBillsCount: 0,
    });
    expectError(
      await harness.call(IPC_CHANNELS.billingCreateSale, {
        clientRequestId: 'req-closed-day',
        items: [{ productId: product.id, quantityThousandths: 1000, itemDiscountCents: 0 }],
        billDiscountCents: 0,
        payments: [{ method: 'cash', amountCents: 125_000, tenderedCents: 125_000 }],
      }),
      'DAY_NOT_OPEN',
    );

    const opened = expectOk(
      await harness.call<BusinessDayView>(IPC_CHANNELS.dayOpen, { openingCashCents: 500_000 }),
    );
    expect(opened.businessDate).toBe('2026-12-16');
    expect(opened.expectedCashCents).toBe(500_000);

    const found = expectOk(
      await harness.call<SellableProduct[]>(IPC_CHANNELS.billingLookupProducts, {
        query: '4791001234567',
      }),
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: product.id, priceCents: 125_000, stockThousandths: 5000 });

    const draft = expectOk(
      await harness.call<BillingState>(IPC_CHANNELS.billingSaveOpenBill, {
        items: [{ productId: product.id, quantityThousandths: 1000, itemDiscountCents: 0 }],
        billDiscountCents: 0,
      }),
    );
    expect(draft.bill?.totalCents).toBe(125_000);

    const held = expectOk(
      await harness.call<BillingState>(IPC_CHANNELS.billingHoldBill, { label: 'Table 2' }),
    );
    expect(held).toEqual({ bill: null, dayOpen: true, heldBillsCount: 1 });
    const list = expectOk(
      await harness.call<HeldBillSummary[]>(IPC_CHANNELS.billingListHeldBills, {}),
    );
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ label: 'Table 2', itemCount: 1, totalCents: 125_000 });
    const resumed = expectOk(
      await harness.call<BillingState>(IPC_CHANNELS.billingResumeHeldBill, {
        heldBillId: list[0]?.id,
      }),
    );
    expect(resumed.bill?.totalCents).toBe(125_000);
    expect(resumed.heldBillsCount).toBe(0);

    const sale = expectOk(
      await harness.call<SaleResult>(IPC_CHANNELS.billingCreateSale, {
        clientRequestId: 'req-ipc-sale',
        items: [{ productId: product.id, quantityThousandths: 2000, itemDiscountCents: 0 }],
        billDiscountCents: 0,
        payments: [{ method: 'cash', amountCents: 250_000, tenderedCents: 300_000 }],
      }),
    );
    expect(sale).toMatchObject({
      billNumber: 'B-000001',
      totalCents: 250_000,
      changeCents: 50_000,
    });
    expect(expectOk(await harness.call<BillingState>(IPC_CHANNELS.billingGetState, {}))).toEqual({
      bill: null,
      dayOpen: true,
      heldBillsCount: 0,
    });

    expectOk(
      await harness.call<BusinessDayView>(IPC_CHANNELS.dayAddCashMovement, {
        direction: 'in',
        amountCents: 10_000,
        reason: 'Float top-up',
      }),
    );
    const afterPaidOut = expectOk(
      await harness.call<BusinessDayView>(IPC_CHANNELS.dayAddCashMovement, {
        direction: 'out',
        amountCents: 5_000,
        reason: 'Cleaner',
      }),
    );
    expect(afterPaidOut).toMatchObject({
      salesCount: 1,
      totalSalesCents: 250_000,
      cashSalesCents: 250_000,
      cardSalesCents: 0,
      paidInCents: 10_000,
      paidOutCents: 5_000,
      expectedCashCents: 755_000,
    });

    const closed = expectOk(
      await harness.call<ClosedDayResult>(IPC_CHANNELS.dayClose, {
        counts: [
          { denominationCents: 500_000, count: 1 },
          { denominationCents: 100_000, count: 2 },
          { denominationCents: 50_000, count: 1 },
          { denominationCents: 5_000, count: 1 },
        ],
        closeNote: '',
      }),
    );
    expect(closed).toMatchObject({
      businessDate: '2026-12-16',
      salesCount: 1,
      totalSalesCents: 250_000,
      expectedCashCents: 755_000,
      countedCashCents: 755_000,
      differenceCents: 0,
      backupPath: null,
    });
    const dayState = expectOk(await harness.call<DayState>(IPC_CHANNELS.dayGetState, {}));
    expect(dayState.current).toBeNull();
    expect(dayState.lastClosed).toMatchObject({ id: closed.id, differenceCents: 0 });

    // A staff member without billing or day permissions is refused both screens.
    expectOk(
      await harness.call<UserSummary>(IPC_CHANNELS.usersCreate, {
        name: 'Stock Keeper',
        username: 'stock',
        password: 'stock password 1',
        pin: '444444',
        role: 'user',
        permissions: ['inventory.view'],
      }),
    );
    expectOk(await harness.call<AuthState>(IPC_CHANNELS.authSignOut, {}));
    expectOk(
      await harness.call<AuthState>(IPC_CHANNELS.authSignIn, {
        username: 'stock',
        password: 'stock password 1',
      }),
    );
    expectError(await harness.call(IPC_CHANNELS.billingGetState, {}), 'FORBIDDEN');
    expectError(
      await harness.call(IPC_CHANNELS.billingLookupProducts, { query: 'rice' }),
      'FORBIDDEN',
    );
    expectError(
      await harness.call(IPC_CHANNELS.billingSaveOpenBill, {
        items: [],
        billDiscountCents: 0,
      }),
      'FORBIDDEN',
    );
    expectError(
      await harness.call(IPC_CHANNELS.dayOpen, { openingCashCents: 0 }),
      'FORBIDDEN',
    );
    expectError(await harness.call(IPC_CHANNELS.dayClose, { counts: [] }), 'FORBIDDEN');

    // A cashier with sales.create but not day.manage can sell but not open or close.
    expectOk(await harness.call<AuthState>(IPC_CHANNELS.authSignOut, {}));
    await signInOwner(harness);
    expectOk(
      await harness.call<UserSummary>(IPC_CHANNELS.usersCreate, {
        name: 'Kamala Silva',
        username: 'kamala',
        password: 'kamala password 1',
        pin: '135790',
        role: 'user',
        permissions: ['sales.create', 'sales.discount'],
        discountLimitPercent: 5,
      }),
    );
    expectOk(await harness.call<AuthState>(IPC_CHANNELS.authSignOut, {}));
    expectOk(
      await harness.call<AuthState>(IPC_CHANNELS.authSignIn, {
        username: 'kamala',
        password: 'kamala password 1',
      }),
    );
    expectOk(await harness.call<BillingState>(IPC_CHANNELS.billingGetState, {}));
    expectOk(
      await harness.call<BillingState>(IPC_CHANNELS.billingSaveOpenBill, {
        items: [{ productId: product.id, quantityThousandths: 1000 }],
        billDiscountCents: 0,
      }),
    );
    expectError(
      await harness.call(IPC_CHANNELS.billingCreateSale, {
        clientRequestId: 'req-cashier-closed-day',
        items: [{ productId: product.id, quantityThousandths: 1000, itemDiscountCents: 0 }],
        billDiscountCents: 0,
        payments: [{ method: 'cash', amountCents: 125_000, tenderedCents: 125_000 }],
      }),
      'DAY_NOT_OPEN',
    );
    expectError(await harness.call(IPC_CHANNELS.dayGetState, {}), 'FORBIDDEN');
    expectError(await harness.call(IPC_CHANNELS.dayAddCashMovement, {
      direction: 'in',
      amountCents: 100,
      reason: 'x',
    }), 'FORBIDDEN');
    expectError(await harness.call(IPC_CHANNELS.billingListHeldBills, { extra: true }), 'INVALID_INPUT');
    const discarded = expectOk(
      await harness.call<DiscardResult>(IPC_CHANNELS.billingDiscardOpenBill, {}),
    );
    expect(discarded).toEqual({ discarded: true });
    expect(harness.errors).toEqual([]);
  });

  it('returns INVALID_INPUT for malformed inventory requests', async () => {
    const harness = createHarness();
    await setupThroughIpc(harness);
    await signInOwner(harness);

    expectError(
      await harness.call(IPC_CHANNELS.inventoryListCategories, { extra: true }),
      'INVALID_INPUT',
    );
    expectError(await harness.call(IPC_CHANNELS.inventoryCreateCategory, { name: '' }), 'INVALID_INPUT');
    expectError(
      await harness.call(IPC_CHANNELS.inventoryListSuppliers, { extra: true }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.inventoryCreateSupplier, { name: '', phone: 'abc!' }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.inventoryListProducts, { extra: true }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.inventoryCreateProduct, {
        name: 'Tea',
        categoryId: 1,
        priceCents: -5,
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.inventoryUpdateProduct, { productId: 1 }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.inventoryReceiveStock, {
        supplierId: null,
        reference: '',
        note: '',
        lines: [],
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.inventoryAdjustStock, {
        productId: 1,
        quantityChangeThousandths: 0,
        reason: 'x',
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.inventoryPreviewProductImport, { csvText: '' }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.inventoryImportProducts, { csvText: '', extra: true }),
      'INVALID_INPUT',
    );
  });

  it('returns INVALID_INPUT for malformed billing and day requests', async () => {
    const harness = createHarness();
    await setupThroughIpc(harness);
    await signInOwner(harness);

    expectError(await harness.call(IPC_CHANNELS.billingGetState, { extra: true }), 'INVALID_INPUT');
    expectError(
      await harness.call(IPC_CHANNELS.billingLookupProducts, { query: '   ' }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.billingLookupProducts, { query: 'rice', extra: true }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.billingSaveOpenBill, {
        items: [
          { productId: 1, quantityThousandths: 1000 },
          { productId: 1, quantityThousandths: 2000 },
        ],
        billDiscountCents: 0,
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.billingSaveOpenBill, {
        items: [{ productId: 1, quantityThousandths: 1000 }],
        billDiscountCents: -1,
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.billingHoldBill, { label: 'x'.repeat(61) }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.billingResumeHeldBill, { heldBillId: 0 }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.billingDiscardHeldBill, { heldBillId: 'one' }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.billingCreateSale, {
        clientRequestId: 'bad',
        items: [],
        billDiscountCents: 0,
        payments: [],
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.billingCreateSale, {
        clientRequestId: 'bad',
        items: [{ productId: 1, quantityThousandths: 1000, itemDiscountCents: 0 }],
        billDiscountCents: 0,
        payments: [{ method: 'cheque', amountCents: 100 }],
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.billingCreateSale, {
        clientRequestId: 'bad',
        items: [{ productId: 1, quantityThousandths: 1000, itemDiscountCents: 0 }],
        billDiscountCents: 0,
        payments: [{ method: 'cash', amountCents: 100, tenderedCents: 100 }],
        discountApprovalPin: '12345',
      }),
      'INVALID_INPUT',
    );

    expectError(await harness.call(IPC_CHANNELS.dayGetState, { extra: true }), 'INVALID_INPUT');
    expectError(await harness.call(IPC_CHANNELS.dayOpen, { openingCashCents: -1 }), 'INVALID_INPUT');
    expectError(await harness.call(IPC_CHANNELS.dayOpen, {}), 'INVALID_INPUT');
    expectError(
      await harness.call(IPC_CHANNELS.dayAddCashMovement, {
        direction: 'in',
        amountCents: 0,
        reason: 'Float',
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.dayAddCashMovement, {
        direction: 'in',
        amountCents: 100,
        reason: '   ',
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.dayClose, {
        counts: [{ denominationCents: 300, count: 1 }],
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.dayClose, {
        counts: [
          { denominationCents: 100, count: 1 },
          { denominationCents: 100, count: 1 },
        ],
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.dayClose, {
        counts: [{ denominationCents: 500_000, count: -1 }],
      }),
      'INVALID_INPUT',
    );
    expect(harness.errors).toEqual([]);
  });

  it('validates printer requests and keeps printer settings from users without the permission', async () => {
    const harness = createHarness();
    await setupThroughIpc(harness);
    await signInOwner(harness);

    const settings = expectOk(
      await harness.call<PrinterSettingsView>(IPC_CHANNELS.printingGetSettings, {}),
    );
    expect(settings).toMatchObject({ connectionType: 'none', paperWidthMm: 80 });

    expectError(
      await harness.call(IPC_CHANNELS.printingUpdateSettings, {
        ...settings,
        connectionType: 'network',
        networkHost: '',
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.printingUpdateSettings, { ...settings, paperWidthMm: 60 }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.printingPrintSaleReceipt, { saleId: 0 }),
      'INVALID_INPUT',
    );
    expectError(await harness.call(IPC_CHANNELS.printingGetSettings, { extra: true }), 'INVALID_INPUT');

    expectOk(
      await harness.call<UserSummary>(IPC_CHANNELS.usersCreate, {
        name: 'Kamala Silva',
        username: 'kamala',
        password: 'kamala password 1',
        pin: '135790',
        role: 'user',
        permissions: ['sales.create'],
      }),
    );
    expectOk(await harness.call<AuthState>(IPC_CHANNELS.authSignOut, {}));
    expectOk(
      await harness.call<AuthState>(IPC_CHANNELS.authSignIn, {
        username: 'kamala',
        password: 'kamala password 1',
      }),
    );
    expectError(await harness.call(IPC_CHANNELS.printingGetSettings, {}), 'FORBIDDEN');
    expectError(await harness.call(IPC_CHANNELS.printingOpenDrawer, {}), 'FORBIDDEN');
    expectError(await harness.call(IPC_CHANNELS.printingTestPage, {}), 'FORBIDDEN');
    expect(harness.errors).toEqual([]);
  });

  it('returns INVALID_INPUT for malformed public auth requests', async () => {
    const harness = createHarness();
    expectError(
      await harness.call(IPC_CHANNELS.authSetupOwner, {
        ...ownerInput(),
        owner: { ...ownerInput().owner, password: 'short' },
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.authSetupOwner, {
        ...ownerInput(),
        owner: { ...ownerInput().owner, username: 'no spaces allowed' },
      }),
      'INVALID_INPUT',
    );
    expectError(
      await harness.call(IPC_CHANNELS.authSetupOwner, {
        ...ownerInput(),
        owner: { ...ownerInput().owner, pin: '12345' },
      }),
      'INVALID_INPUT',
    );
    expectOk(await harness.call<RecoveryCodeResult>(IPC_CHANNELS.authSetupOwner, ownerInput()));
    expectError(
      await harness.call(IPC_CHANNELS.authSignIn, { username: '', password: '' }),
      'INVALID_INPUT',
    );
    expectError(await harness.call(IPC_CHANNELS.authUnlock, { pin: '12' }), 'INVALID_INPUT');
    expectError(
      await harness.call(IPC_CHANNELS.authResetOwnerPassword, {
        recoveryCode: '',
        newPassword: 'short',
      }),
      'INVALID_INPUT',
    );
  });
});

describe('channel handler', () => {
  const permissionedDefinition = {
    channel: 'test:permissioned',
    input: z.object({ id: z.number().int() }).strict(),
    access: { kind: 'permission', permission: 'sales.create' } as const,
    handler: (input: { id: number }) => ({ id: input.id }),
  };

  it('validates input and returns INVALID_INPUT for malformed requests', async () => {
    const handler = createChannelHandler(permissionedDefinition, stubDeps(makePrincipal('admin')));
    expectError(await handler({ id: 'not a number' }), 'INVALID_INPUT');
    expectError(await handler({ id: 1, extra: true }), 'INVALID_INPUT');
    expect(await handler({ id: 7 })).toEqual({ ok: true, data: { id: 7 } });
  });

  it('refuses a channel when the signed-in user lacks its permission', async () => {
    const handler = createChannelHandler(
      permissionedDefinition,
      stubDeps(makePrincipal('user', new Set<Permission>())),
    );
    expectError(await handler({ id: 1 }), 'FORBIDDEN');
  });

  it('allows a channel when the signed-in user holds its permission', async () => {
    const handler = createChannelHandler(
      permissionedDefinition,
      stubDeps(makePrincipal('admin', new Set<Permission>(['sales.create']))),
    );
    expect(await handler({ id: 7 })).toEqual({ ok: true, data: { id: 7 } });
  });

  it('surfaces AppError codes and hides internal errors from the renderer', async () => {
    const appErrorHandler = createChannelHandler(
      {
        channel: 'test:app-error',
        input: z.object({}).strict(),
        handler: () => {
          throw new AppError('CONFLICT', 'That username is already taken.');
        },
      },
      stubDeps(makePrincipal('owner')),
    );
    expect(await appErrorHandler({})).toEqual({
      ok: false,
      error: { code: 'CONFLICT', message: 'That username is already taken.' },
    });

    const caught: unknown[] = [];
    const leakyHandler = createChannelHandler(
      {
        channel: 'test:throws',
        input: z.object({}).strict(),
        handler: () => {
          throw new Error('secret SQL detail');
        },
      },
      stubDeps(makePrincipal('owner'), { onError: (error) => caught.push(error) }),
    );
    const result = await leakyHandler({});
    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
    });
    expect(caught).toHaveLength(1);
    expect((caught[0] as Error).message).toBe('secret SQL detail');
  });

  describe('backup and restore channels', () => {
    function backupHandlers(options: { chosenRestore: string | null; chosenFolder: string | null }) {
      const restoreCalls: string[] = [];
      const folderCalls: (string | null)[] = [];
      const restore = {
        stageRestore: async (_actor: Principal, input: { backupPath: string }) => {
          restoreCalls.push(input.backupPath);
          return { backupName: 'backup.db', safetyBackupPath: '/safety/pre-restore.db' };
        },
      } as unknown as RestoreService;
      const backups = {
        setSecondaryFolder: (_actor: Principal, folder: string | null) => {
          folderCalls.push(folder);
          return {};
        },
      } as unknown as BackupService;
      const handlers = createIpcHandlers({
        ...stubDeps(makePrincipal('owner')),
        restore,
        backups,
        takeChosenRestoreFile: () => options.chosenRestore,
        takeChosenBackupFolder: () => options.chosenFolder,
      });
      return { handlers, restoreCalls, folderCalls };
    }

    it('restores only the file the Owner chose in the file dialog, never a path sent by the renderer', async () => {
      const refused = backupHandlers({ chosenRestore: null, chosenFolder: null });
      expectError(
        (await refused.handlers.get(IPC_CHANNELS.backupRestore)?.({ password: 'x', passphrase: 'a passphrase value' })) as IpcResult<unknown>,
        'NOT_ALLOWED',
      );
      expectError(
        (await refused.handlers.get(IPC_CHANNELS.backupRestore)?.({
          password: 'x',
          passphrase: 'a passphrase value',
          backupPath: 'C:/Windows/other.db',
        })) as IpcResult<unknown>,
        'INVALID_INPUT',
      );

      const chosen = backupHandlers({ chosenRestore: 'D:/usb/backup.db', chosenFolder: null });
      expectOk(
        (await chosen.handlers.get(IPC_CHANNELS.backupRestore)?.({ password: 'x', passphrase: 'a passphrase value' })) as IpcResult<unknown>,
      );
      expect(chosen.restoreCalls).toEqual(['D:/usb/backup.db']);
    });

    it('sets the second folder only from the folder the Owner chose, and can remove it', async () => {
      const none = backupHandlers({ chosenRestore: null, chosenFolder: null });
      expectError(
        (await none.handlers.get(IPC_CHANNELS.backupSetSecondaryFolder)?.({ action: 'use-chosen' })) as IpcResult<unknown>,
        'NOT_ALLOWED',
      );
      expectError(
        (await none.handlers.get(IPC_CHANNELS.backupSetSecondaryFolder)?.({ folder: 'C:/Windows' })) as IpcResult<unknown>,
        'INVALID_INPUT',
      );

      const chosen = backupHandlers({ chosenRestore: null, chosenFolder: 'E:/usb-backups' });
      await chosen.handlers.get(IPC_CHANNELS.backupSetSecondaryFolder)?.({ action: 'use-chosen' });
      await chosen.handlers.get(IPC_CHANNELS.backupSetSecondaryFolder)?.({ action: 'remove' });
      expect(chosen.folderCalls).toEqual(['E:/usb-backups', null]);
    });
  });
  describe('report channels', () => {
    function reportHandlers(principal: Principal) {
      const costFlags: boolean[] = [];
      const reports = {
        dashboard: (_period: string, canViewCost: boolean) => {
          costFlags.push(canViewCost);
          return { figures: {}, topProducts: [], stock: {} };
        },
      } as unknown as ReportService;
      const handlers = createIpcHandlers({ ...stubDeps(principal), reports });
      return { handlers, costFlags };
    }

    it('hides gross profit and stock value unless the user is the Owner or has cost.view', async () => {
      const withoutCost = reportHandlers(
        makePrincipal('user', new Set<Permission>(['dashboard.view'])),
      );
      await withoutCost.handlers.get(IPC_CHANNELS.dashboardGet)?.({ period: 'today' });

      const withCost = reportHandlers(
        makePrincipal('user', new Set<Permission>(['dashboard.view', 'cost.view'])),
      );
      await withCost.handlers.get(IPC_CHANNELS.dashboardGet)?.({ period: 'today' });

      const owner = reportHandlers(makePrincipal('owner', new Set<Permission>()));
      await owner.handlers.get(IPC_CHANNELS.dashboardGet)?.({ period: 'today' });

      expect(withoutCost.costFlags).toEqual([false]);
      expect(withCost.costFlags).toEqual([true]);
      expect(owner.costFlags).toEqual([true]);
    });

    it('refuses report channels without reports.view and dashboard without dashboard.view', async () => {
      const noReports = reportHandlers(makePrincipal('user', new Set<Permission>(['dashboard.view'])));
      expectError(
        (await noReports.handlers.get(IPC_CHANNELS.reportsGet)?.({ kind: 'daily', date: '2026-12-16' })) as IpcResult<unknown>,
        'FORBIDDEN',
      );
      const noDashboard = reportHandlers(makePrincipal('user', new Set<Permission>(['reports.view'])));
      expectError(
        (await noDashboard.handlers.get(IPC_CHANNELS.dashboardGet)?.({ period: 'week' })) as IpcResult<unknown>,
        'FORBIDDEN',
      );
    });

    it('does not write an export when the user cancels the folder dialog', async () => {
      const deps = { ...stubDeps(makePrincipal('owner')), chooseExportFolder: async () => null };
      const handlers = createIpcHandlers(deps);
      const result = await handlers.get(IPC_CHANNELS.reportsExportPowerBi)?.({
        from: '2026-12-14',
        to: '2026-12-20',
      });
      expect(result).toEqual({ ok: true, data: { cancelled: true } });
    });
  });

  it('defaults to requiring a signed-in principal when access is omitted', async () => {
    const handler = createChannelHandler(
      {
        channel: 'test:default',
        input: z.object({}).strict(),
        handler: () => 'ok',
      },
      stubDeps(null),
    );
    expectError(await handler({}), 'NOT_SIGNED_IN');
  });
});
