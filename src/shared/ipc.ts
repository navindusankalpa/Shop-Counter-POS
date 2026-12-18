export const IPC_CHANNELS = {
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

export type IpcErrorCode =
  | 'NOT_SIGNED_IN'
  | 'SESSION_LOCKED'
  | 'FORBIDDEN'
  | 'INVALID_INPUT'
  | 'INVALID_CREDENTIALS'
  | 'RATE_LIMITED'
  | 'NOT_ALLOWED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INSUFFICIENT_STOCK'
  | 'DAY_NOT_OPEN'
  | 'DISCOUNT_APPROVAL_REQUIRED'
  | 'PRINTER_ERROR'
  | 'INTERNAL_ERROR';

export interface IpcError {
  readonly code: IpcErrorCode;
  readonly message: string;
}

export type IpcResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: IpcError };

export interface AppStatus {
  readonly appVersion: string;
  readonly databaseReady: boolean;
  readonly schemaVersion: number;
}
