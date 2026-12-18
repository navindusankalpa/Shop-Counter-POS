import type Database from 'better-sqlite3';
import type { Principal } from '../../shared/auth';
import {
  buildDaySummaryDocument,
  buildReceiptDocument,
  buildReturnSlipDocument,
  buildTestPageDocument,
  type ReceiptShop,
} from '../../shared/receipt';
import {
  type DayReceiptData,
  type DrawerOpenedResult,
  type PrintedResult,
  type PrinterConnectionType,
  type PrinterSettingsData,
  type PrinterSettingsView,
  type SaleReceiptData,
} from '../../shared/printing';
import { AppError } from '../errors';
import { drawerPulseBytes, encodeReceiptBytes } from '../printing/escpos';
import {
  listWindowsPrinters as listInstalledWindowsPrinters,
  sendToPrinter,
  type PrinterConnection,
} from '../printing/transports';
import { writeAudit } from './audit';
import type { BillingService } from './billingService';
import type { DayService } from './dayService';
import type { ReturnService } from './returnService';

export type PrinterTransport = (connection: PrinterConnection, bytes: Uint8Array) => Promise<void>;

export interface PrintServiceOptions {
  readonly now?: () => Date;
  readonly billing: BillingService;
  readonly day: DayService;
  readonly returns: ReturnService;
  readonly transport?: PrinterTransport;
  readonly listWindowsPrinters?: () => Promise<string[]>;
}

interface PrinterSettingsRow {
  readonly connection_type: PrinterConnectionType;
  readonly windows_printer_name: string;
  readonly network_host: string;
  readonly network_port: number;
  readonly serial_path: string;
  readonly serial_baud_rate: number;
  readonly paper_width_mm: 58 | 80;
  readonly drawer_pin: 0 | 1;
  readonly drawer_pulse_on: number;
  readonly drawer_pulse_off: number;
  readonly open_drawer_after_cash_sale: number;
  readonly updated_at: string;
  readonly updated_by_name: string | null;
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
}

const defaultTransport: PrinterTransport = (connection, bytes) => sendToPrinter(connection, bytes);

export class PrintService {
  private readonly db: Database.Database;
  private readonly now: () => Date;
  private readonly billing: BillingService;
  private readonly day: DayService;
  private readonly returns: ReturnService;
  private readonly transport: PrinterTransport;
  private readonly listPrinters: () => Promise<string[]>;
  private readonly drawerOpenedForSales = new Set<number>();

  constructor(db: Database.Database, options: PrintServiceOptions) {
    this.db = db;
    this.now = options.now ?? (() => new Date());
    this.billing = options.billing;
    this.day = options.day;
    this.returns = options.returns;
    this.transport = options.transport ?? defaultTransport;
    this.listPrinters = options.listWindowsPrinters ?? listInstalledWindowsPrinters;
  }

  getSettings(): PrinterSettingsView {
    const row = this.db
      .prepare(
        `SELECT p.*, u.name AS updated_by_name
         FROM printer_settings p
         LEFT JOIN users u ON u.id = p.updated_by
         WHERE p.id = 1`,
      )
      .get() as PrinterSettingsRow;
    return {
      connectionType: row.connection_type,
      windowsPrinterName: row.windows_printer_name,
      networkHost: row.network_host,
      networkPort: row.network_port,
      serialPath: row.serial_path,
      serialBaudRate: row.serial_baud_rate,
      paperWidthMm: row.paper_width_mm,
      drawerPin: row.drawer_pin,
      drawerPulseOn: row.drawer_pulse_on,
      drawerPulseOff: row.drawer_pulse_off,
      openDrawerAfterCashSale: row.open_drawer_after_cash_sale === 1,
      updatedAt: row.updated_at,
      updatedByName: row.updated_by_name,
    };
  }

  updateSettings(actor: Principal, input: PrinterSettingsData): PrinterSettingsView {
    const nowIso = this.now().toISOString();
    this.db
      .prepare(
        `UPDATE printer_settings SET
           connection_type = ?, windows_printer_name = ?, network_host = ?, network_port = ?,
           serial_path = ?, serial_baud_rate = ?, paper_width_mm = ?, drawer_pin = ?,
           drawer_pulse_on = ?, drawer_pulse_off = ?, open_drawer_after_cash_sale = ?,
           updated_at = ?, updated_by = ?
         WHERE id = 1`,
      )
      .run(
        input.connectionType,
        input.windowsPrinterName,
        input.networkHost,
        input.networkPort,
        input.serialPath,
        input.serialBaudRate,
        input.paperWidthMm,
        input.drawerPin,
        input.drawerPulseOn,
        input.drawerPulseOff,
        input.openDrawerAfterCashSale ? 1 : 0,
        nowIso,
        actor.id,
      );
    writeAudit(this.db, nowIso, actor.id, 'printer.settings_changed', {
      connectionType: input.connectionType,
      paperWidthMm: input.paperWidthMm,
      openDrawerAfterCashSale: input.openDrawerAfterCashSale,
    });
    return this.getSettings();
  }

  listWindowsPrinters(): Promise<string[]> {
    return this.listPrinters();
  }

  async testPrint(actor: Principal): Promise<PrintedResult> {
    const settings = this.getSettings();
    const connection = this.connectionFor(settings);
    const label = this.connectionLabel(settings.connectionType);
    const document = buildTestPageDocument(
      this.readShop(),
      settings.paperWidthMm,
      label,
      this.now().toISOString(),
    );
    await this.send(connection, encodeReceiptBytes(document));
    writeAudit(this.db, this.now().toISOString(), actor.id, 'printer.test_printed', {
      connectionType: settings.connectionType,
    });
    return { printed: true };
  }

  async printSaleReceipt(actor: Principal, input: SaleReceiptData): Promise<PrintedResult> {
    const source = this.billing.getReceiptSource(input.saleId);
    if (!source) {
      throw new AppError('NOT_FOUND', 'The sale could not be found.');
    }
    const settings = this.getSettings();
    const connection = this.connectionFor(settings);
    const document = buildReceiptDocument(
      {
        ...source.sale,
        shop: source.shop,
        vatTin: source.vatTin,
        copy: input.copy,
      },
      settings.paperWidthMm,
    );
    const details = { saleId: input.saleId, billNumber: source.sale.billNumber, copy: input.copy };
    try {
      await this.send(connection, encodeReceiptBytes(document));
    } catch (error) {
      writeAudit(this.db, this.now().toISOString(), actor.id, 'receipt.print_failed', {
        ...details,
        message: error instanceof AppError ? error.message : 'Unknown printer error',
      });
      throw this.asPrinterError(error);
    }
    writeAudit(this.db, this.now().toISOString(), actor.id, 'receipt.printed', details);
    return { printed: true };
  }

  async printReturnSlip(actor: Principal, returnId: number): Promise<PrintedResult> {
    const result = this.returns.getReturn(returnId);
    if (!result) {
      throw new AppError('NOT_FOUND', 'The return could not be found.');
    }
    const settings = this.getSettings();
    const connection = this.connectionFor(settings);
    const document = buildReturnSlipDocument(
      {
        shop: this.readShop(),
        returnNumber: result.returnNumber,
        billNumber: result.billNumber,
        createdAt: result.createdAt,
        processedByName: result.processedByName,
        reason: result.reason,
        cancelsSale: result.cancelsSale,
        refundCents: result.refundCents,
        lines: result.lines.map((line) => ({
          productName: line.productName,
          quantityThousandths: line.quantityThousandths,
          refundCents: line.refundCents,
          restock: line.restock,
        })),
      },
      settings.paperWidthMm,
    );
    await this.send(connection, encodeReceiptBytes(document));
    writeAudit(this.db, this.now().toISOString(), actor.id, 'return.slip_printed', {
      returnId,
      returnNumber: result.returnNumber,
    });
    return { printed: true };
  }

  async printDaySummary(actor: Principal, input: DayReceiptData): Promise<PrintedResult> {
    const summary = this.day.getClosedSummary(input.businessDayId);
    if (!summary) {
      throw new AppError('NOT_FOUND', 'The closed business day could not be found.');
    }
    const settings = this.getSettings();
    const connection = this.connectionFor(settings);
    const document = buildDaySummaryDocument(summary, this.readShop(), settings.paperWidthMm);
    await this.send(connection, encodeReceiptBytes(document));
    writeAudit(this.db, this.now().toISOString(), actor.id, 'day.summary_printed', {
      businessDayId: summary.id,
      businessDate: summary.businessDate,
    });
    return { printed: true };
  }

  /** Manual drawer open from settings. It needs the settings.printer permission and is audited. */
  async openDrawer(actor: Principal): Promise<DrawerOpenedResult> {
    const settings = this.getSettings();
    const connection = this.connectionFor(settings);
    try {
      await this.send(connection, this.drawerBytes(settings));
    } catch (error) {
      writeAudit(this.db, this.now().toISOString(), actor.id, 'drawer.open_failed', {
        source: 'manual',
      });
      throw this.asPrinterError(error);
    }
    writeAudit(this.db, this.now().toISOString(), actor.id, 'drawer.opened', { source: 'manual' });
    return { opened: true };
  }

  /**
   * Opens the drawer once per saved sale that took cash, when the setting is on.
   * The sale is already saved, so a drawer problem is audited and never raised to the sale.
   */
  async openDrawerAfterSale(actor: Principal, saleId: number): Promise<void> {
    const settings = this.getSettings();
    if (!settings.openDrawerAfterCashSale || settings.connectionType === 'none') {
      return;
    }
    if (this.drawerOpenedForSales.has(saleId)) {
      return;
    }
    const source = this.billing.getReceiptSource(saleId);
    if (!source || !source.sale.payments.some((payment) => payment.method === 'cash')) {
      return;
    }
    this.drawerOpenedForSales.add(saleId);
    try {
      await this.send(this.connectionFor(settings), this.drawerBytes(settings));
      writeAudit(this.db, this.now().toISOString(), actor.id, 'drawer.opened', {
        source: 'sale',
        saleId,
      });
    } catch {
      writeAudit(this.db, this.now().toISOString(), actor.id, 'drawer.open_failed', {
        source: 'sale',
        saleId,
      });
    }
  }

  private drawerBytes(settings: PrinterSettingsView): Uint8Array {
    return drawerPulseBytes({
      pin: settings.drawerPin,
      pulseOn: settings.drawerPulseOn,
      pulseOff: settings.drawerPulseOff,
    });
  }

  private connectionFor(settings: PrinterSettingsView): PrinterConnection {
    if (settings.connectionType === 'none') {
      throw new AppError('PRINTER_ERROR', 'No printer is set up. Set one up in Shop settings.');
    }
    return {
      connectionType: settings.connectionType,
      windowsPrinterName: settings.windowsPrinterName,
      networkHost: settings.networkHost,
      networkPort: settings.networkPort,
      serialPath: settings.serialPath,
      serialBaudRate: settings.serialBaudRate,
    };
  }

  private async send(connection: PrinterConnection, bytes: Uint8Array): Promise<void> {
    try {
      await this.transport(connection, bytes);
    } catch (error) {
      throw this.asPrinterError(error);
    }
  }

  private asPrinterError(error: unknown): AppError {
    if (error instanceof AppError) {
      return error;
    }
    return new AppError('PRINTER_ERROR', 'The printer did not respond. Check that it is on and connected.');
  }

  private connectionLabel(type: PrinterConnectionType): string {
    switch (type) {
      case 'windows':
        return 'Windows printer';
      case 'network':
        return 'Network';
      case 'serial':
        return 'Serial';
      case 'none':
        return 'None';
    }
  }

  private readShop(): ReceiptShop {
    const row = this.db
      .prepare(
        `SELECT shop_name, address_line_1, address_line_2, address_line_3, telephone_1, telephone_2,
                email_1, email_2, receipt_footer
         FROM shop_settings WHERE id = 1`,
      )
      .get() as ShopRow | undefined;
    if (!row) {
      throw new AppError('NOT_FOUND', 'Shop details have not been set up yet.');
    }
    return {
      shopName: row.shop_name,
      addressLines: [row.address_line_1, row.address_line_2, row.address_line_3].filter(
        (line) => line.length > 0,
      ),
      telephones: [row.telephone_1, row.telephone_2].filter((line) => line.length > 0),
      emails: [row.email_1, row.email_2].filter((line) => line.length > 0),
      receiptFooter: row.receipt_footer,
    };
  }
}
