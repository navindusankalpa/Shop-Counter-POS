import { contextBridge, ipcRenderer } from 'electron';
import type { ListAuditInput } from '../shared/audit';
import type {
  ResetOwnerPasswordInput,
  SetupOwnerInput,
  SignInInput,
  UnlockInput,
} from '../shared/auth';
import type { PosApi } from '../shared/api';
import type {
  CreateSaleInput,
  HeldBillIdInput,
  HoldBillInput,
  LookupProductsInput,
  ReceiptSearchInput,
  SaleHistoryInput,
  SaveOpenBillInput,
} from '../shared/billing';
import type {
  CashMovementInput,
  CloseDayInput,
  OpenDayInput,
} from '../shared/day';
import type {
  AddUnitInput,
  AdjustStockInput,
  CreateCategoryInput,
  CreateProductInput,
  CreateSupplierInput,
  ListProductsInput,
  ReceiveStockInput,
  UpdateProductInput,
} from '../shared/inventory';
import type {
  DayReceiptInput,
  PrinterSettingsInput,
  SaleReceiptInput,
} from '../shared/printing';
import type { CreateReturnInput, FindSaleInput } from '../shared/returns';
import type { IssueTaxInvoiceInput } from '../shared/taxInvoice';
import type {
  DashboardPeriodData,
  PowerBiRangeData,
  ReportSelectionInput,
} from '../shared/reports';
import type {
  RestoreBackupInput,
  SetBackupPassphraseInput,
  SetSecondaryFolderInput,
  UnlockBackupsInput,
} from '../shared/backup';
import type { UpdateChoice } from '../shared/update';
import type { ShopDetails, TaxSettings } from '../shared/shop';
import type { CreateUserInput, UpdateUserInput } from '../shared/users';

// Sandboxed preload: no runtime imports. Channel names mirror src/shared/ipc.ts.
const CHANNELS = {
  appGetStatus: 'app:get-status',
  authGetState: 'auth:get-state',
  authSetupOwner: 'auth:setup-owner',
  authSignIn: 'auth:sign-in',
  authUnlock: 'auth:unlock',
  authLock: 'auth:lock',
  authSignOut: 'auth:sign-out',
  authResetOwnerPassword: 'auth:reset-owner-password',
  shopGetDetails: 'shop:get-details',
  shopUpdateDetails: 'shop:update-details',
  settingsGetTax: 'settings:get-tax',
  settingsUpdateTax: 'settings:update-tax',
  usersList: 'users:list',
  usersCreate: 'users:create',
  usersUpdate: 'users:update',
  auditList: 'audit:list',
  inventoryListCategories: 'inventory:list-categories',
  inventoryCreateCategory: 'inventory:create-category',
  inventoryListUnits: 'inventory:list-units',
  inventoryAddUnit: 'inventory:add-unit',
  inventoryListSuppliers: 'inventory:list-suppliers',
  inventoryCreateSupplier: 'inventory:create-supplier',
  inventoryListProducts: 'inventory:list-products',
  inventoryCreateProduct: 'inventory:create-product',
  inventoryUpdateProduct: 'inventory:update-product',
  inventoryReceiveStock: 'inventory:receive-stock',
  inventoryAdjustStock: 'inventory:adjust-stock',
  inventoryPreviewProductImport: 'inventory:preview-product-import',
  inventoryImportProducts: 'inventory:import-products',
  billingGetState: 'billing:get-state',
  billingSaveOpenBill: 'billing:save-open-bill',
  billingHoldBill: 'billing:hold-bill',
  billingListHeldBills: 'billing:list-held-bills',
  billingResumeHeldBill: 'billing:resume-held-bill',
  billingDiscardOpenBill: 'billing:discard-open-bill',
  billingDiscardHeldBill: 'billing:discard-held-bill',
  billingCreateSale: 'billing:create-sale',
  billingLookupProducts: 'billing:lookup-products',
  billingListSales: 'billing:list-sales',
  billingGetSale: 'billing:get-sale',
  dayGetState: 'day:get-state',
  dayOpen: 'day:open',
  dayAddCashMovement: 'day:add-cash-movement',
  dayClose: 'day:close',
  printingGetSettings: 'printing:get-settings',
  printingUpdateSettings: 'printing:update-settings',
  printingListWindowsPrinters: 'printing:list-windows-printers',
  printingTestPage: 'printing:test-page',
  printingOpenDrawer: 'printing:open-drawer',
  printingPrintSaleReceipt: 'printing:print-sale-receipt',
  printingPrintDaySummary: 'printing:print-day-summary',
  returnsFindSale: 'returns:find-sale',
  returnsGetSale: 'returns:get-sale',
  returnsCreate: 'returns:create',
  returnsPrintSlip: 'returns:print-slip',
  taxInvoiceGetStatus: 'tax-invoice:get-status',
  taxInvoiceSetConfirmed: 'tax-invoice:set-confirmed',
  taxInvoiceIssue: 'tax-invoice:issue',
  taxInvoiceGetForSale: 'tax-invoice:get-for-sale',
  taxInvoicePrint: 'tax-invoice:print',
  dashboardGet: 'dashboard:get',
  reportsGet: 'reports:get',
  reportsExportCsv: 'reports:export-csv',
  reportsExportPdf: 'reports:export-pdf',
  reportsExportPowerBi: 'reports:export-power-bi',
  backupChooseRestoreFile: 'backup:choose-restore-file',
  backupRestore: 'backup:restore',
  backupGetStatus: 'backup:get-status',
  backupCreate: 'backup:create',
  backupSetSecondaryFolder: 'backup:set-secondary-folder',
  backupChooseFolder: 'backup:choose-folder',
  backupSetPassphrase: 'backup:set-passphrase',
  backupUnlock: 'backup:unlock',
  updatesGetStatus: 'updates:get-status',
  updatesCheck: 'updates:check',
  updatesChoose: 'updates:choose',
} as const;

const api: PosApi = {
  getAppStatus: () => ipcRenderer.invoke(CHANNELS.appGetStatus, {}),
  authGetState: () => ipcRenderer.invoke(CHANNELS.authGetState, {}),
  authSetupOwner: (input: SetupOwnerInput) =>
    ipcRenderer.invoke(CHANNELS.authSetupOwner, input),
  authSignIn: (input: SignInInput) => ipcRenderer.invoke(CHANNELS.authSignIn, input),
  authUnlock: (input: UnlockInput) => ipcRenderer.invoke(CHANNELS.authUnlock, input),
  authLock: () => ipcRenderer.invoke(CHANNELS.authLock, {}),
  authSignOut: () => ipcRenderer.invoke(CHANNELS.authSignOut, {}),
  authResetOwnerPassword: (input: ResetOwnerPasswordInput) =>
    ipcRenderer.invoke(CHANNELS.authResetOwnerPassword, input),
  shopGetDetails: () => ipcRenderer.invoke(CHANNELS.shopGetDetails, {}),
  shopUpdateDetails: (input: ShopDetails) =>
    ipcRenderer.invoke(CHANNELS.shopUpdateDetails, input),
  settingsGetTax: () => ipcRenderer.invoke(CHANNELS.settingsGetTax, {}),
  settingsUpdateTax: (input: TaxSettings) =>
    ipcRenderer.invoke(CHANNELS.settingsUpdateTax, input),
  usersList: () => ipcRenderer.invoke(CHANNELS.usersList, {}),
  usersCreate: (input: CreateUserInput) => ipcRenderer.invoke(CHANNELS.usersCreate, input),
  usersUpdate: (input: UpdateUserInput) => ipcRenderer.invoke(CHANNELS.usersUpdate, input),
  auditList: (input: ListAuditInput) => ipcRenderer.invoke(CHANNELS.auditList, input),
  inventoryListCategories: () => ipcRenderer.invoke(CHANNELS.inventoryListCategories, {}),
  inventoryCreateCategory: (input: CreateCategoryInput) =>
    ipcRenderer.invoke(CHANNELS.inventoryCreateCategory, input),
  inventoryListUnits: () => ipcRenderer.invoke(CHANNELS.inventoryListUnits, {}),
  inventoryAddUnit: (input: AddUnitInput) => ipcRenderer.invoke(CHANNELS.inventoryAddUnit, input),
  inventoryListSuppliers: () => ipcRenderer.invoke(CHANNELS.inventoryListSuppliers, {}),
  inventoryCreateSupplier: (input: CreateSupplierInput) =>
    ipcRenderer.invoke(CHANNELS.inventoryCreateSupplier, input),
  inventoryListProducts: (input: ListProductsInput) =>
    ipcRenderer.invoke(CHANNELS.inventoryListProducts, input),
  inventoryCreateProduct: (input: CreateProductInput) =>
    ipcRenderer.invoke(CHANNELS.inventoryCreateProduct, input),
  inventoryUpdateProduct: (input: UpdateProductInput) =>
    ipcRenderer.invoke(CHANNELS.inventoryUpdateProduct, input),
  inventoryReceiveStock: (input: ReceiveStockInput) =>
    ipcRenderer.invoke(CHANNELS.inventoryReceiveStock, input),
  inventoryAdjustStock: (input: AdjustStockInput) =>
    ipcRenderer.invoke(CHANNELS.inventoryAdjustStock, input),
  inventoryPreviewProductImport: (input: { csvText: string }) =>
    ipcRenderer.invoke(CHANNELS.inventoryPreviewProductImport, input),
  inventoryImportProducts: (input: { csvText: string }) =>
    ipcRenderer.invoke(CHANNELS.inventoryImportProducts, input),
  billingGetState: () => ipcRenderer.invoke(CHANNELS.billingGetState, {}),
  billingSaveOpenBill: (input: SaveOpenBillInput) =>
    ipcRenderer.invoke(CHANNELS.billingSaveOpenBill, input),
  billingHoldBill: (input: HoldBillInput) =>
    ipcRenderer.invoke(CHANNELS.billingHoldBill, input),
  billingListHeldBills: () => ipcRenderer.invoke(CHANNELS.billingListHeldBills, {}),
  billingResumeHeldBill: (input: HeldBillIdInput) =>
    ipcRenderer.invoke(CHANNELS.billingResumeHeldBill, input),
  billingDiscardOpenBill: () => ipcRenderer.invoke(CHANNELS.billingDiscardOpenBill, {}),
  billingDiscardHeldBill: (input: HeldBillIdInput) =>
    ipcRenderer.invoke(CHANNELS.billingDiscardHeldBill, input),
  billingCreateSale: (input: CreateSaleInput) =>
    ipcRenderer.invoke(CHANNELS.billingCreateSale, input),
  billingLookupProducts: (input: LookupProductsInput) =>
    ipcRenderer.invoke(CHANNELS.billingLookupProducts, input),
  billingListSales: (input: ReceiptSearchInput) =>
    ipcRenderer.invoke(CHANNELS.billingListSales, input),
  billingGetSale: (input: SaleHistoryInput) => ipcRenderer.invoke(CHANNELS.billingGetSale, input),
  dayGetState: () => ipcRenderer.invoke(CHANNELS.dayGetState, {}),
  dayOpen: (input: OpenDayInput) => ipcRenderer.invoke(CHANNELS.dayOpen, input),
  dayAddCashMovement: (input: CashMovementInput) =>
    ipcRenderer.invoke(CHANNELS.dayAddCashMovement, input),
  dayClose: (input: CloseDayInput) => ipcRenderer.invoke(CHANNELS.dayClose, input),
  printingGetSettings: () => ipcRenderer.invoke(CHANNELS.printingGetSettings, {}),
  printingUpdateSettings: (input: PrinterSettingsInput) =>
    ipcRenderer.invoke(CHANNELS.printingUpdateSettings, input),
  printingListWindowsPrinters: () => ipcRenderer.invoke(CHANNELS.printingListWindowsPrinters, {}),
  printingTestPage: () => ipcRenderer.invoke(CHANNELS.printingTestPage, {}),
  printingOpenDrawer: () => ipcRenderer.invoke(CHANNELS.printingOpenDrawer, {}),
  printingPrintSaleReceipt: (input: SaleReceiptInput) =>
    ipcRenderer.invoke(CHANNELS.printingPrintSaleReceipt, input),
  printingPrintDaySummary: (input: DayReceiptInput) =>
    ipcRenderer.invoke(CHANNELS.printingPrintDaySummary, input),
  returnsFindSale: (input: FindSaleInput) => ipcRenderer.invoke(CHANNELS.returnsFindSale, input),
  returnsGetSale: (input: { saleId: number }) => ipcRenderer.invoke(CHANNELS.returnsGetSale, input),
  returnsCreate: (input: CreateReturnInput) => ipcRenderer.invoke(CHANNELS.returnsCreate, input),
  returnsPrintSlip: (input: { returnId: number }) =>
    ipcRenderer.invoke(CHANNELS.returnsPrintSlip, input),
  taxInvoiceGetStatus: () => ipcRenderer.invoke(CHANNELS.taxInvoiceGetStatus, {}),
  taxInvoiceSetConfirmed: (input: { confirmed: boolean }) =>
    ipcRenderer.invoke(CHANNELS.taxInvoiceSetConfirmed, input),
  taxInvoiceIssue: (input: IssueTaxInvoiceInput) => ipcRenderer.invoke(CHANNELS.taxInvoiceIssue, input),
  taxInvoiceGetForSale: (input: { saleId: number }) =>
    ipcRenderer.invoke(CHANNELS.taxInvoiceGetForSale, input),
  taxInvoicePrint: (input: { invoiceId: number }) => ipcRenderer.invoke(CHANNELS.taxInvoicePrint, input),
  dashboardGet: (input: DashboardPeriodData) => ipcRenderer.invoke(CHANNELS.dashboardGet, input),
  reportsGet: (input: ReportSelectionInput) => ipcRenderer.invoke(CHANNELS.reportsGet, input),
  reportsExportCsv: (input: ReportSelectionInput) =>
    ipcRenderer.invoke(CHANNELS.reportsExportCsv, input),
  reportsExportPdf: (input: ReportSelectionInput) =>
    ipcRenderer.invoke(CHANNELS.reportsExportPdf, input),
  reportsExportPowerBi: (input: PowerBiRangeData) =>
    ipcRenderer.invoke(CHANNELS.reportsExportPowerBi, input),
  backupChooseRestoreFile: () => ipcRenderer.invoke(CHANNELS.backupChooseRestoreFile, {}),
  backupRestore: (input: RestoreBackupInput) => ipcRenderer.invoke(CHANNELS.backupRestore, input),
  backupGetStatus: () => ipcRenderer.invoke(CHANNELS.backupGetStatus, {}),
  backupCreate: () => ipcRenderer.invoke(CHANNELS.backupCreate, {}),
  backupSetSecondaryFolder: (input: SetSecondaryFolderInput) =>
    ipcRenderer.invoke(CHANNELS.backupSetSecondaryFolder, input),
  backupChooseFolder: () => ipcRenderer.invoke(CHANNELS.backupChooseFolder, {}),
  backupSetPassphrase: (input: SetBackupPassphraseInput) =>
    ipcRenderer.invoke(CHANNELS.backupSetPassphrase, input),
  backupUnlock: (input: UnlockBackupsInput) => ipcRenderer.invoke(CHANNELS.backupUnlock, input),
  updatesGetStatus: () => ipcRenderer.invoke(CHANNELS.updatesGetStatus, {}),
  updatesCheck: () => ipcRenderer.invoke(CHANNELS.updatesCheck, {}),
  updatesChoose: (input: { readonly choice: UpdateChoice }) =>
    ipcRenderer.invoke(CHANNELS.updatesChoose, input),
};

contextBridge.exposeInMainWorld('pos', api);
