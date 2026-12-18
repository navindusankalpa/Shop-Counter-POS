import path from 'node:path';
import { z } from 'zod';
import type { AuditEntry } from '../../shared/audit';
import { listAuditSchema } from '../../shared/audit';
import type { Principal } from '../../shared/auth';
import {
  resetOwnerPasswordSchema,
  setupOwnerSchema,
  signInSchema,
  unlockSchema,
} from '../../shared/auth';
import {
  createSaleSchema,
  heldBillIdSchema,
  holdBillSchema,
  lookupProductsSchema,
  receiptSearchSchema,
  saleHistoryInputSchema,
  saveOpenBillSchema,
} from '../../shared/billing';
import {
  cashMovementSchema,
  closeDaySchema,
  openDaySchema,
} from '../../shared/day';
import type { AppStatus, IpcResult } from '../../shared/ipc';
import { IPC_CHANNELS } from '../../shared/ipc';
import {
  adjustStockSchema,
  addUnitSchema,
  createCategorySchema,
  createProductSchema,
  createSupplierSchema,
  listProductsSchema,
  productImportSchema,
  receiveStockSchema,
  updateProductSchema,
} from '../../shared/inventory';
import type { Permission } from '../../shared/permissions';
import { dayReceiptSchema, printerSettingsSchema, saleReceiptSchema } from '../../shared/printing';
import {
  createReturnSchema,
  findSaleSchema,
  returnIdSchema,
  saleIdSchema,
} from '../../shared/returns';
import {
  invoiceIdSchema,
  issueTaxInvoiceSchema,
  setInvoiceFormatSchema,
} from '../../shared/taxInvoice';
import { shopDetailsSchema, taxSettingsSchema } from '../../shared/shop';
import {
  dashboardPeriodSchema,
  powerBiRangeSchema,
  reportSelectionSchema,
} from '../../shared/reports';
import { reportHtml } from '../../shared/reportTables';
import {
  restoreBackupSchema,
  setBackupPassphraseSchema,
  setSecondaryFolderSchema,
  unlockBackupsSchema,
} from '../../shared/backup';
import { updateChoiceSchema } from '../../shared/update';
import { createUserSchema, updateUserSchema } from '../../shared/users';
import { AppError } from '../errors';
import type { AuthService } from '../services/authService';
import type { BackupService } from '../services/backupService';
import type { UpdateService } from '../services/updateService';
import type { RestoreService } from '../services/restoreService';
import type { ExportService } from '../services/exportService';
import type { ReportService } from '../services/reportService';
import type { BillingService } from '../services/billingService';
import type { DayService } from '../services/dayService';
import type { InventoryService } from '../services/inventoryService';
import type { PrintService } from '../services/printService';
import type { ReturnService } from '../services/returnService';
import type { TaxInvoiceService } from '../services/taxInvoiceService';
import type { ShopService } from '../services/shopService';
import type { UserService } from '../services/userService';
import { authorize, type ChannelAccess } from './auth';

export interface ChannelDefinition<TInput, TOutput> {
  readonly channel: string;
  readonly input: z.ZodType<TInput>;
  readonly access?: ChannelAccess;
  readonly handler: (input: TInput, principal: Principal | null) => TOutput | Promise<TOutput>;
}

export type ChannelHandler = (rawInput: unknown) => Promise<IpcResult<unknown>>;

export interface IpcDependencies {
  readonly auth: AuthService;
  readonly shop: ShopService;
  readonly users: UserService;
  readonly inventory: InventoryService;
  readonly billing: BillingService;
  readonly day: DayService;
  readonly printing: PrintService;
  readonly returns: ReturnService;
  readonly invoices: TaxInvoiceService;
  readonly printInvoiceDocument: (html: string) => Promise<void>;
  readonly reports: ReportService;
  readonly exports: ExportService;
  readonly chooseExportFolder: (title: string) => Promise<string | null>;
  readonly saveReportPdf: (html: string, defaultName: string) => Promise<string | null>;
  readonly restore: RestoreService;
  readonly backups: BackupService;
  readonly chooseBackupFolder: () => Promise<string | null>;
  readonly updates: UpdateService;
  readonly takeChosenRestoreFile: () => string | null;
  readonly takeChosenBackupFolder: () => string | null;
  readonly onDayClosed: () => void;
  readonly chooseRestoreFile: () => Promise<string | null>;
  readonly restartApp: () => void;
  readonly listAudit: (limit: number) => AuditEntry[];
  readonly appVersion: string;
  readonly getSchemaVersion: () => number;
  readonly onError?: (error: unknown) => void;
}

function requirePrincipal(principal: Principal | null): Principal {
  if (!principal) {
    throw new AppError('NOT_SIGNED_IN', 'Please sign in.');
  }
  return principal;
}

/** Gross profit, cost prices and stock value are only shown to the Owner or to users with cost.view. */
function canViewCostOf(principal: Principal): boolean {
  return principal.role === 'owner' || principal.permissions.has('cost.view');
}

const EMPTY_INPUT = z.object({}).strict();

export function createChannelHandler<TInput, TOutput>(
  definition: ChannelDefinition<TInput, TOutput>,
  deps: IpcDependencies,
): ChannelHandler {
  return async (rawInput: unknown): Promise<IpcResult<unknown>> => {
    const access = definition.access ?? { kind: 'authenticated' };
    let principal: Principal | null = null;
    if (access.kind !== 'public') {
      const auth = authorize(deps.auth.getPrincipal(), access);
      if (!auth.ok) {
        if (auth.error.code === 'NOT_SIGNED_IN' && deps.auth.isLocked()) {
          return {
            ok: false,
            error: { code: 'SESSION_LOCKED', message: 'The session is locked. Enter your PIN to continue.' },
          };
        }
        return { ok: false, error: auth.error };
      }
      principal = auth.principal;
    }

    const parsed = definition.input.safeParse(rawInput);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return {
        ok: false,
        error: {
          code: 'INVALID_INPUT',
          message: firstIssue?.message ?? 'The request was not valid.',
        },
      };
    }

    try {
      const data = await definition.handler(parsed.data, principal);
      return { ok: true, data };
    } catch (error) {
      if (error instanceof AppError) {
        return { ok: false, error: { code: error.code, message: error.message } };
      }
      deps.onError?.(error);
      return {
        ok: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Something went wrong. Please try again.',
        },
      };
    }
  };
}

export function createChannelDefinitions(
  deps: IpcDependencies,
): ChannelDefinition<unknown, unknown>[] {
  const definitions: ChannelDefinition<unknown, unknown>[] = [];
  function add<TInput, TOutput>(definition: ChannelDefinition<TInput, TOutput>): void {
    definitions.push(definition as unknown as ChannelDefinition<unknown, unknown>);
  }

  add({
    channel: IPC_CHANNELS.appGetStatus,
    input: EMPTY_INPUT,
    access: { kind: 'authenticated' },
    handler: (): AppStatus => ({
      appVersion: deps.appVersion,
      databaseReady: true,
      schemaVersion: deps.getSchemaVersion(),
    }),
  });

  add({
    channel: IPC_CHANNELS.authGetState,
    input: EMPTY_INPUT,
    access: { kind: 'public' },
    handler: () => deps.auth.getState(),
  });
  add({
    channel: IPC_CHANNELS.authSetupOwner,
    input: setupOwnerSchema,
    access: { kind: 'public' },
    handler: (input) => deps.auth.setupOwner(input),
  });
  add({
    channel: IPC_CHANNELS.authSignIn,
    input: signInSchema,
    access: { kind: 'public' },
    handler: (input) => deps.auth.signIn(input),
  });
  add({
    channel: IPC_CHANNELS.authUnlock,
    input: unlockSchema,
    access: { kind: 'public' },
    handler: (input) => deps.auth.unlock(input.pin),
  });
  add({
    channel: IPC_CHANNELS.authLock,
    input: EMPTY_INPUT,
    access: { kind: 'authenticated' },
    handler: () => deps.auth.lock(),
  });
  add({
    channel: IPC_CHANNELS.authSignOut,
    input: EMPTY_INPUT,
    access: { kind: 'public' },
    handler: () => deps.auth.signOut(),
  });
  add({
    channel: IPC_CHANNELS.authResetOwnerPassword,
    input: resetOwnerPasswordSchema,
    access: { kind: 'public' },
    handler: (input) => deps.auth.resetOwnerPassword(input),
  });

  const ownerAccess: ChannelAccess = { kind: 'owner' };
  add({
    channel: IPC_CHANNELS.shopGetDetails,
    input: EMPTY_INPUT,
    access: ownerAccess,
    handler: () => deps.shop.getShopDetails(),
  });
  add({
    channel: IPC_CHANNELS.shopUpdateDetails,
    input: shopDetailsSchema,
    access: ownerAccess,
    handler: (input, principal) => deps.shop.updateShopDetails(input, requirePrincipal(principal)),
  });
  add({
    channel: IPC_CHANNELS.settingsGetTax,
    input: EMPTY_INPUT,
    access: ownerAccess,
    handler: () => deps.shop.getTaxSettings(),
  });
  add({
    channel: IPC_CHANNELS.settingsUpdateTax,
    input: taxSettingsSchema,
    access: ownerAccess,
    handler: (input, principal) => deps.shop.updateTaxSettings(input, requirePrincipal(principal)),
  });

  const usersManageAccess: ChannelAccess = { kind: 'permission', permission: 'users.manage' };
  add({
    channel: IPC_CHANNELS.usersList,
    input: EMPTY_INPUT,
    access: usersManageAccess,
    handler: (_input, principal) => deps.users.list(requirePrincipal(principal)),
  });
  add({
    channel: IPC_CHANNELS.usersCreate,
    input: createUserSchema,
    access: usersManageAccess,
    handler: (input, principal) => deps.users.create(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.usersUpdate,
    input: updateUserSchema,
    access: usersManageAccess,
    handler: (input, principal) => deps.users.update(requirePrincipal(principal), input),
  });

  add({
    channel: IPC_CHANNELS.auditList,
    input: listAuditSchema,
    access: ownerAccess,
    handler: (input): AuditEntry[] => deps.listAudit(input.limit),
  });

  const inventoryViewAccess: ChannelAccess = { kind: 'permission', permission: 'inventory.view' };
  const productsEditAccess: ChannelAccess = { kind: 'permission', permission: 'products.edit' };
  const stockReceiveAccess: ChannelAccess = { kind: 'permission', permission: 'stock.receive' };
  const stockAdjustAccess: ChannelAccess = { kind: 'permission', permission: 'stock.adjust' };

  add({
    channel: IPC_CHANNELS.inventoryListCategories,
    input: EMPTY_INPUT,
    access: inventoryViewAccess,
    handler: () => deps.inventory.listCategories(),
  });
  add({
    channel: IPC_CHANNELS.inventoryCreateCategory,
    input: createCategorySchema,
    access: productsEditAccess,
    handler: (input, principal) =>
      deps.inventory.createCategory(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.inventoryListUnits,
    input: EMPTY_INPUT,
    access: inventoryViewAccess,
    handler: () => deps.inventory.listUnits(),
  });
  add({
    channel: IPC_CHANNELS.inventoryAddUnit,
    input: addUnitSchema,
    access: productsEditAccess,
    handler: (input, principal) => deps.inventory.addUnit(requirePrincipal(principal), input.name),
  });
  add({
    channel: IPC_CHANNELS.inventoryListSuppliers,
    input: EMPTY_INPUT,
    access: inventoryViewAccess,
    handler: () => deps.inventory.listSuppliers(),
  });
  add({
    channel: IPC_CHANNELS.inventoryCreateSupplier,
    input: createSupplierSchema,
    access: stockReceiveAccess,
    handler: (input, principal) =>
      deps.inventory.createSupplier(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.inventoryListProducts,
    input: listProductsSchema,
    access: inventoryViewAccess,
    handler: (input, principal) =>
      deps.inventory.listProducts(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.inventoryCreateProduct,
    input: createProductSchema,
    access: productsEditAccess,
    handler: (input, principal) =>
      deps.inventory.createProduct(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.inventoryUpdateProduct,
    input: updateProductSchema,
    access: productsEditAccess,
    handler: (input, principal) =>
      deps.inventory.updateProduct(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.inventoryReceiveStock,
    input: receiveStockSchema,
    access: stockReceiveAccess,
    handler: (input, principal) =>
      deps.inventory.receiveStock(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.inventoryAdjustStock,
    input: adjustStockSchema,
    access: stockAdjustAccess,
    handler: (input, principal) =>
      deps.inventory.adjustStock(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.inventoryPreviewProductImport,
    input: productImportSchema,
    access: productsEditAccess,
    handler: (input) => deps.inventory.previewProductImport(input.csvText),
  });
  add({
    channel: IPC_CHANNELS.inventoryImportProducts,
    input: productImportSchema,
    access: productsEditAccess,
    handler: (input, principal) =>
      deps.inventory.commitProductImport(requirePrincipal(principal), input.csvText),
  });

  const billingAccess: ChannelAccess = { kind: 'permission', permission: 'sales.create' };
  add({
    channel: IPC_CHANNELS.billingGetState,
    input: EMPTY_INPUT,
    access: billingAccess,
    handler: () => deps.billing.getState(),
  });
  add({
    channel: IPC_CHANNELS.billingSaveOpenBill,
    input: saveOpenBillSchema,
    access: billingAccess,
    handler: (input, principal) =>
      deps.billing.saveOpenBill(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.billingHoldBill,
    input: holdBillSchema,
    access: billingAccess,
    handler: (input, principal) =>
      deps.billing.holdBill(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.billingListHeldBills,
    input: EMPTY_INPUT,
    access: billingAccess,
    handler: () => deps.billing.listHeldBills(),
  });
  add({
    channel: IPC_CHANNELS.billingResumeHeldBill,
    input: heldBillIdSchema,
    access: billingAccess,
    handler: (input, principal) =>
      deps.billing.resumeHeldBill(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.billingDiscardOpenBill,
    input: EMPTY_INPUT,
    access: billingAccess,
    handler: (_input, principal) =>
      deps.billing.discardOpenBill(requirePrincipal(principal)),
  });
  add({
    channel: IPC_CHANNELS.billingDiscardHeldBill,
    input: heldBillIdSchema,
    access: billingAccess,
    handler: (input, principal) =>
      deps.billing.discardHeldBill(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.billingCreateSale,
    input: createSaleSchema,
    access: billingAccess,
    handler: async (input, principal) => {
      const actor = requirePrincipal(principal);
      const sale = await deps.billing.createSale(actor, input);
      // The drawer opens after the sale is saved. It never delays or fails the sale.
      deps.printing
        .openDrawerAfterSale(actor, sale.saleId)
        .catch((error: unknown) => deps.onError?.(error));
      return sale;
    },
  });
  add({
    channel: IPC_CHANNELS.billingLookupProducts,
    input: lookupProductsSchema,
    access: billingAccess,
    handler: (input) => deps.billing.lookupProducts(input),
  });
  add({
    channel: IPC_CHANNELS.billingListSales,
    input: receiptSearchSchema,
    access: { kind: 'authenticated' },
    handler: (input) => deps.billing.listRecentSales(input),
  });
  add({
    channel: IPC_CHANNELS.billingGetSale,
    input: saleHistoryInputSchema,
    access: { kind: 'authenticated' },
    handler: (input) => deps.billing.getSaleHistory(input.saleId),
  });

  const dayAccess: ChannelAccess = { kind: 'permission', permission: 'day.manage' };
  add({
    channel: IPC_CHANNELS.dayGetState,
    input: EMPTY_INPUT,
    access: dayAccess,
    handler: () => deps.day.getState(),
  });
  add({
    channel: IPC_CHANNELS.dayOpen,
    input: openDaySchema,
    access: dayAccess,
    handler: (input, principal) => deps.day.openDay(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.dayAddCashMovement,
    input: cashMovementSchema,
    access: dayAccess,
    handler: (input, principal) =>
      deps.day.addCashMovement(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.dayClose,
    input: closeDaySchema,
    access: dayAccess,
    handler: (input, principal) => {
      const closed = deps.day.closeDay(requirePrincipal(principal), input);
      deps.onDayClosed();
      return closed;
    },
  });

  const printerSettingsAccess: ChannelAccess = { kind: 'permission', permission: 'settings.printer' };
  add({
    channel: IPC_CHANNELS.printingGetSettings,
    input: EMPTY_INPUT,
    access: printerSettingsAccess,
    handler: () => deps.printing.getSettings(),
  });
  add({
    channel: IPC_CHANNELS.printingUpdateSettings,
    input: printerSettingsSchema,
    access: printerSettingsAccess,
    handler: (input, principal) =>
      deps.printing.updateSettings(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.printingListWindowsPrinters,
    input: EMPTY_INPUT,
    access: printerSettingsAccess,
    handler: () => deps.printing.listWindowsPrinters(),
  });
  add({
    channel: IPC_CHANNELS.printingTestPage,
    input: EMPTY_INPUT,
    access: printerSettingsAccess,
    handler: (_input, principal) => deps.printing.testPrint(requirePrincipal(principal)),
  });
  add({
    channel: IPC_CHANNELS.printingOpenDrawer,
    input: EMPTY_INPUT,
    access: printerSettingsAccess,
    handler: (_input, principal) => deps.printing.openDrawer(requirePrincipal(principal)),
  });
  add({
    channel: IPC_CHANNELS.printingPrintSaleReceipt,
    input: saleReceiptSchema,
    access: billingAccess,
    handler: (input, principal) =>
      deps.printing.printSaleReceipt(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.printingPrintDaySummary,
    input: dayReceiptSchema,
    access: dayAccess,
    handler: (input, principal) =>
      deps.printing.printDaySummary(requirePrincipal(principal), input),
  });

  const returnsAccess: ChannelAccess = { kind: 'permission', permission: 'returns.accept' };
  const lookupAccess: ChannelAccess = {
    kind: 'anyPermission',
    permissions: ['returns.accept', 'sales.create'],
  };
  add({
    channel: IPC_CHANNELS.returnsFindSale,
    input: findSaleSchema,
    access: lookupAccess,
    handler: (input, principal) => deps.returns.findSale(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.returnsGetSale,
    input: saleIdSchema,
    access: lookupAccess,
    handler: (input) => deps.returns.getSaleForReturn(input.saleId),
  });
  add({
    channel: IPC_CHANNELS.returnsCreate,
    input: createReturnSchema,
    access: returnsAccess,
    handler: (input, principal) => deps.returns.createReturn(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.returnsPrintSlip,
    input: returnIdSchema,
    access: returnsAccess,
    handler: (input, principal) =>
      deps.printing.printReturnSlip(requirePrincipal(principal), input.returnId),
  });

  add({
    channel: IPC_CHANNELS.taxInvoiceGetStatus,
    input: EMPTY_INPUT,
    access: ownerAccess,
    handler: () => deps.invoices.formatStatus(),
  });
  add({
    channel: IPC_CHANNELS.taxInvoiceSetConfirmed,
    input: setInvoiceFormatSchema,
    access: ownerAccess,
    handler: (input, principal) =>
      deps.invoices.setFormatConfirmed(requirePrincipal(principal), input.confirmed),
  });
  const invoiceAccess: ChannelAccess = {
    kind: 'anyPermission',
    permissions: ['sales.create', 'returns.accept'],
  };
  add({
    channel: IPC_CHANNELS.taxInvoiceIssue,
    input: issueTaxInvoiceSchema,
    access: invoiceAccess,
    handler: (input, principal) => deps.invoices.issue(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.taxInvoiceGetForSale,
    input: saleIdSchema,
    access: invoiceAccess,
    handler: (input) => deps.invoices.getForSale(input.saleId),
  });
  add({
    channel: IPC_CHANNELS.taxInvoicePrint,
    input: invoiceIdSchema,
    access: invoiceAccess,
    handler: async (input, principal) => {
      const actor = requirePrincipal(principal);
      await deps.printInvoiceDocument(deps.invoices.renderHtml(input.invoiceId));
      deps.invoices.recordPrinted(actor, input.invoiceId);
      return { printed: true as const };
    },
  });

  const dashboardAccess: ChannelAccess = { kind: 'permission', permission: 'dashboard.view' };
  const reportsAccess: ChannelAccess = { kind: 'permission', permission: 'reports.view' };
  const cancelledExport = { cancelled: true as const };

  add({
    channel: IPC_CHANNELS.dashboardGet,
    input: dashboardPeriodSchema,
    access: dashboardAccess,
    handler: (input, principal) =>
      deps.reports.dashboard(input.period, canViewCostOf(requirePrincipal(principal))),
  });
  add({
    channel: IPC_CHANNELS.reportsGet,
    input: reportSelectionSchema,
    access: reportsAccess,
    handler: (input, principal) =>
      deps.exports.reportPage(input, canViewCostOf(requirePrincipal(principal))),
  });
  add({
    channel: IPC_CHANNELS.reportsExportCsv,
    input: reportSelectionSchema,
    access: reportsAccess,
    handler: async (input, principal) => {
      const canViewCost = canViewCostOf(requirePrincipal(principal));
      const folder = await deps.chooseExportFolder('Choose a folder for the report CSV files');
      if (!folder) {
        return cancelledExport;
      }
      return { cancelled: false as const, paths: deps.exports.exportReportCsv(input, canViewCost, folder) };
    },
  });
  add({
    channel: IPC_CHANNELS.reportsExportPdf,
    input: reportSelectionSchema,
    access: reportsAccess,
    handler: async (input, principal) => {
      const page = deps.exports.reportPage(input, canViewCostOf(requirePrincipal(principal)));
      const file = await deps.saveReportPdf(
        reportHtml(page.title, page.subtitle, page.tables),
        `${input.kind}-report.pdf`,
      );
      if (!file) {
        return cancelledExport;
      }
      return { cancelled: false as const, paths: [file] };
    },
  });
  add({
    channel: IPC_CHANNELS.reportsExportPowerBi,
    input: powerBiRangeSchema,
    access: reportsAccess,
    handler: async (input, principal) => {
      const canViewCost = canViewCostOf(requirePrincipal(principal));
      const folder = await deps.chooseExportFolder('Choose a folder for the Power BI files');
      if (!folder) {
        return cancelledExport;
      }
      return { cancelled: false as const, paths: deps.exports.exportPowerBi(input, canViewCost, folder) };
    },
  });

  add({
    channel: IPC_CHANNELS.updatesGetStatus,
    input: EMPTY_INPUT,
    access: ownerAccess,
    handler: () => deps.updates.status(),
  });
  add({
    channel: IPC_CHANNELS.updatesCheck,
    input: EMPTY_INPUT,
    access: ownerAccess,
    handler: () => deps.updates.check(),
  });
  add({
    channel: IPC_CHANNELS.updatesChoose,
    input: updateChoiceSchema,
    access: ownerAccess,
    handler: (input, principal) => deps.updates.choose(requirePrincipal(principal), input.choice),
  });
  add({
    channel: IPC_CHANNELS.backupGetStatus,
    input: EMPTY_INPUT,
    access: ownerAccess,
    handler: () => deps.backups.status(),
  });
  add({
    channel: IPC_CHANNELS.backupSetPassphrase,
    input: setBackupPassphraseSchema,
    access: ownerAccess,
    handler: (input, principal) => deps.backups.setPassphrase(requirePrincipal(principal), input),
  });
  add({
    channel: IPC_CHANNELS.backupUnlock,
    input: unlockBackupsSchema,
    access: ownerAccess,
    handler: (input, principal) => deps.backups.unlock(requirePrincipal(principal), input.passphrase),
  });
  add({
    channel: IPC_CHANNELS.backupCreate,
    input: EMPTY_INPUT,
    access: ownerAccess,
    handler: () => deps.backups.createBackup('manual'),
  });
  add({
    channel: IPC_CHANNELS.backupSetSecondaryFolder,
    input: setSecondaryFolderSchema,
    access: ownerAccess,
    handler: (input, principal) => {
      const actor = requirePrincipal(principal);
      if (input.action === 'remove') {
        return deps.backups.setSecondaryFolder(actor, null);
      }
      const folder = deps.takeChosenBackupFolder();
      if (folder === null) {
        throw new AppError('NOT_ALLOWED', 'Choose a folder first.');
      }
      return deps.backups.setSecondaryFolder(actor, folder);
    },
  });
  add({
    channel: IPC_CHANNELS.backupChooseFolder,
    input: EMPTY_INPUT,
    access: ownerAccess,
    handler: async () => {
      const folder = await deps.chooseBackupFolder();
      return folder === null ? { cancelled: true, path: null } : { cancelled: false, path: folder };
    },
  });
  add({
    channel: IPC_CHANNELS.backupChooseRestoreFile,
    input: EMPTY_INPUT,
    access: ownerAccess,
    handler: async () => {
      const filePath = await deps.chooseRestoreFile();
      return filePath === null ? { cancelled: true, path: null } : { cancelled: false, path: filePath };
    },
  });
  add({
    channel: IPC_CHANNELS.backupRestore,
    input: restoreBackupSchema,
    access: ownerAccess,
    handler: async (input, principal) => {
      const backupPath = deps.takeChosenRestoreFile();
      if (backupPath === null) {
        throw new AppError('NOT_ALLOWED', 'Choose a backup file first.');
      }
      const staged = await deps.restore.stageRestore(requirePrincipal(principal), {
        password: input.password,
        passphrase: input.passphrase,
        backupPath,
      });
      deps.restartApp();
      return {
        restarting: true as const,
        backupName: staged.backupName,
        safetyBackupName: path.basename(staged.safetyBackupPath),
      };
    },
  });

  return definitions;
}

export function createIpcHandlers(deps: IpcDependencies): Map<string, ChannelHandler> {
  const handlers = new Map<string, ChannelHandler>();
  for (const definition of createChannelDefinitions(deps)) {
    handlers.set(definition.channel, createChannelHandler(definition, deps));
  }
  return handlers;
}

export type { Permission };
