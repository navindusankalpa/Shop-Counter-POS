import type { ListAuditInput } from './audit';
import type { AuditEntry } from './audit';
import type {
  AuthState,
  RecoveryCodeResult,
  ResetOwnerPasswordInput,
  SetupOwnerInput,
  SignInInput,
  UnlockInput,
} from './auth';
import type {
  BillingState,
  CreateSaleInput,
  DiscardResult,
  HeldBillIdInput,
  HeldBillSummary,
  HoldBillInput,
  LookupProductsInput,
  SaleResult,
  SaveOpenBillInput,
  ReceiptSearchInput,
  RecentSale,
  SaleHistory,
  SaleHistoryInput,
  SellableProduct,
} from './billing';
import type {
  BusinessDayView,
  CashMovementInput,
  ClosedDayResult,
  CloseDayInput,
  DayState,
  OpenDayInput,
} from './day';
import type { AppStatus, IpcResult } from './ipc';
import type {
  CreateReturnInput,
  FindSaleInput,
  ReturnResult,
  SaleForReturn,
} from './returns';
import type {
  IssueTaxInvoiceInput,
  TaxInvoiceFormatStatus,
  TaxInvoiceView,
} from './taxInvoice';
import type {
  DayReceiptInput,
  DrawerOpenedResult,
  PrinterSettingsInput,
  PrinterSettingsView,
  PrintedResult,
  SaleReceiptInput,
} from './printing';
import type {
  AdjustStockInput,
  AddUnitInput,
  Category,
  CreateCategoryInput,
  Unit,
  CreateProductInput,
  CreateSupplierInput,
  ListProductsInput,
  ProductImportPreview,
  ProductImportResult,
  ProductListResult,
  ProductSummary,
  ReceiveStockInput,
  StockAdjustmentResult,
  StockReceiptResult,
  Supplier,
  UpdateProductInput,
} from './inventory';
import type { ShopDetails, TaxSettings } from './shop';
import type { CreateUserInput, UpdateUserInput, UserSummary } from './users';
import type { DashboardView } from './reportFigures';
import type { UpdateChoice, UpdateStatus } from './update';
import type {
  BackupRun,
  BackupStatus,
  ChosenBackupFile,
  RestoreBackupInput,
  RestoreStarted,
  SetBackupPassphraseInput,
  SetSecondaryFolderInput,
  UnlockBackupsInput,
} from './backup';
import type { ReportPage } from './reportTables';
import type { ExportResult, ReportSelectionInput, PowerBiRangeData, DashboardPeriodData } from './reports';

export interface PosApi {
  getAppStatus(): Promise<IpcResult<AppStatus>>;
  authGetState(): Promise<IpcResult<AuthState>>;
  authSetupOwner(input: SetupOwnerInput): Promise<IpcResult<RecoveryCodeResult>>;
  authSignIn(input: SignInInput): Promise<IpcResult<AuthState>>;
  authUnlock(input: UnlockInput): Promise<IpcResult<AuthState>>;
  authLock(): Promise<IpcResult<AuthState>>;
  authSignOut(): Promise<IpcResult<AuthState>>;
  authResetOwnerPassword(input: ResetOwnerPasswordInput): Promise<IpcResult<RecoveryCodeResult>>;
  shopGetDetails(): Promise<IpcResult<ShopDetails>>;
  shopUpdateDetails(input: ShopDetails): Promise<IpcResult<ShopDetails>>;
  settingsGetTax(): Promise<IpcResult<TaxSettings>>;
  settingsUpdateTax(input: TaxSettings): Promise<IpcResult<TaxSettings>>;
  usersList(): Promise<IpcResult<UserSummary[]>>;
  usersCreate(input: CreateUserInput): Promise<IpcResult<UserSummary>>;
  usersUpdate(input: UpdateUserInput): Promise<IpcResult<UserSummary>>;
  auditList(input: ListAuditInput): Promise<IpcResult<AuditEntry[]>>;
  inventoryListCategories(): Promise<IpcResult<Category[]>>;
  inventoryCreateCategory(input: CreateCategoryInput): Promise<IpcResult<Category>>;
  inventoryListUnits(): Promise<IpcResult<Unit[]>>;
  inventoryAddUnit(input: AddUnitInput): Promise<IpcResult<Unit>>;
  inventoryListSuppliers(): Promise<IpcResult<Supplier[]>>;
  inventoryCreateSupplier(input: CreateSupplierInput): Promise<IpcResult<Supplier>>;
  inventoryListProducts(input: ListProductsInput): Promise<IpcResult<ProductListResult>>;
  inventoryCreateProduct(input: CreateProductInput): Promise<IpcResult<ProductSummary>>;
  inventoryUpdateProduct(input: UpdateProductInput): Promise<IpcResult<ProductSummary>>;
  inventoryReceiveStock(input: ReceiveStockInput): Promise<IpcResult<StockReceiptResult>>;
  inventoryAdjustStock(input: AdjustStockInput): Promise<IpcResult<StockAdjustmentResult>>;
  inventoryPreviewProductImport(input: { csvText: string }): Promise<IpcResult<ProductImportPreview>>;
  inventoryImportProducts(input: { csvText: string }): Promise<IpcResult<ProductImportResult>>;
  billingGetState(): Promise<IpcResult<BillingState>>;
  billingSaveOpenBill(input: SaveOpenBillInput): Promise<IpcResult<BillingState>>;
  billingHoldBill(input: HoldBillInput): Promise<IpcResult<BillingState>>;
  billingListHeldBills(): Promise<IpcResult<HeldBillSummary[]>>;
  billingResumeHeldBill(input: HeldBillIdInput): Promise<IpcResult<BillingState>>;
  billingDiscardOpenBill(): Promise<IpcResult<DiscardResult>>;
  billingDiscardHeldBill(input: HeldBillIdInput): Promise<IpcResult<DiscardResult>>;
  billingCreateSale(input: CreateSaleInput): Promise<IpcResult<SaleResult>>;
  billingLookupProducts(input: LookupProductsInput): Promise<IpcResult<SellableProduct[]>>;
  billingListSales(input: ReceiptSearchInput): Promise<IpcResult<RecentSale[]>>;
  billingGetSale(input: SaleHistoryInput): Promise<IpcResult<SaleHistory>>;
  dayGetState(): Promise<IpcResult<DayState>>;
  dayOpen(input: OpenDayInput): Promise<IpcResult<BusinessDayView>>;
  dayAddCashMovement(input: CashMovementInput): Promise<IpcResult<BusinessDayView>>;
  dayClose(input: CloseDayInput): Promise<IpcResult<ClosedDayResult>>;
  printingGetSettings(): Promise<IpcResult<PrinterSettingsView>>;
  printingUpdateSettings(input: PrinterSettingsInput): Promise<IpcResult<PrinterSettingsView>>;
  printingListWindowsPrinters(): Promise<IpcResult<string[]>>;
  printingTestPage(): Promise<IpcResult<PrintedResult>>;
  printingOpenDrawer(): Promise<IpcResult<DrawerOpenedResult>>;
  printingPrintSaleReceipt(input: SaleReceiptInput): Promise<IpcResult<PrintedResult>>;
  printingPrintDaySummary(input: DayReceiptInput): Promise<IpcResult<PrintedResult>>;
  returnsFindSale(input: FindSaleInput): Promise<IpcResult<SaleForReturn>>;
  returnsGetSale(input: { saleId: number }): Promise<IpcResult<SaleForReturn>>;
  returnsCreate(input: CreateReturnInput): Promise<IpcResult<ReturnResult>>;
  returnsPrintSlip(input: { returnId: number }): Promise<IpcResult<PrintedResult>>;
  taxInvoiceGetStatus(): Promise<IpcResult<TaxInvoiceFormatStatus>>;
  taxInvoiceSetConfirmed(input: { confirmed: boolean }): Promise<IpcResult<TaxInvoiceFormatStatus>>;
  taxInvoiceIssue(input: IssueTaxInvoiceInput): Promise<IpcResult<TaxInvoiceView>>;
  taxInvoiceGetForSale(input: { saleId: number }): Promise<IpcResult<TaxInvoiceView | null>>;
  taxInvoicePrint(input: { invoiceId: number }): Promise<IpcResult<PrintedResult>>;
  dashboardGet(input: DashboardPeriodData): Promise<IpcResult<DashboardView>>;
  reportsGet(input: ReportSelectionInput): Promise<IpcResult<ReportPage>>;
  reportsExportCsv(input: ReportSelectionInput): Promise<IpcResult<ExportResult>>;
  reportsExportPdf(input: ReportSelectionInput): Promise<IpcResult<ExportResult>>;
  reportsExportPowerBi(input: PowerBiRangeData): Promise<IpcResult<ExportResult>>;
  backupChooseRestoreFile(): Promise<IpcResult<ChosenBackupFile>>;
  backupRestore(input: RestoreBackupInput): Promise<IpcResult<RestoreStarted>>;
  backupGetStatus(): Promise<IpcResult<BackupStatus>>;
  backupCreate(): Promise<IpcResult<BackupRun>>;
  backupSetSecondaryFolder(input: SetSecondaryFolderInput): Promise<IpcResult<BackupStatus>>;
  backupChooseFolder(): Promise<IpcResult<ChosenBackupFile>>;
  backupSetPassphrase(input: SetBackupPassphraseInput): Promise<IpcResult<BackupStatus>>;
  backupUnlock(input: UnlockBackupsInput): Promise<IpcResult<BackupStatus>>;
  updatesGetStatus(): Promise<IpcResult<UpdateStatus>>;
  updatesCheck(): Promise<IpcResult<UpdateStatus>>;
  updatesChoose(input: { readonly choice: UpdateChoice }): Promise<IpcResult<UpdateStatus>>;
}
