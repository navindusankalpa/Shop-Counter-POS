import { z } from 'zod';

export const CONNECTION_TYPES = ['none', 'windows', 'network', 'serial'] as const;
export type PrinterConnectionType = (typeof CONNECTION_TYPES)[number];

export const SERIAL_BAUD_RATES = [9600, 19200, 38400, 57600, 115200] as const;

const HOST_PATTERN =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const SERIAL_PORT_PATTERN = /^COM\d{1,3}$/i;

const byteSchema = z
  .number()
  .int('Value must be a whole number.')
  .min(0, 'Value must be from 0 to 255.')
  .max(255, 'Value must be from 0 to 255.');

export const printerSettingsSchema = z
  .object({
    connectionType: z.enum(CONNECTION_TYPES),
    windowsPrinterName: z.string().trim().max(200, 'Printer name is too long.'),
    networkHost: z
      .string()
      .trim()
      .max(255, 'Address is too long.')
      .refine(
        (value) => value === '' || HOST_PATTERN.test(value),
        'Enter an IP address or host name, for example 192.168.1.50.',
      ),
    networkPort: z
      .number()
      .int('Port must be a whole number.')
      .min(1, 'Port must be from 1 to 65535.')
      .max(65535, 'Port must be from 1 to 65535.'),
    serialPath: z
      .string()
      .trim()
      .max(16, 'Serial port name is too long.')
      .refine((value) => value === '' || SERIAL_PORT_PATTERN.test(value), 'Enter a COM port such as COM3.'),
    serialBaudRate: z
      .number()
      .int()
      .refine(
        (value) => (SERIAL_BAUD_RATES as readonly number[]).includes(value),
        'Choose a supported baud rate.',
      ),
    paperWidthMm: z.union([z.literal(58), z.literal(80)]),
    drawerPin: z.union([z.literal(0), z.literal(1)]),
    drawerPulseOn: byteSchema,
    drawerPulseOff: byteSchema,
    openDrawerAfterCashSale: z.boolean(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.connectionType === 'windows' && value.windowsPrinterName.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['windowsPrinterName'],
        message: 'Choose the Windows printer.',
      });
    }
    if (value.connectionType === 'network' && value.networkHost.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['networkHost'],
        message: 'Enter the printer IP address or host name.',
      });
    }
    if (value.connectionType === 'serial' && value.serialPath.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['serialPath'],
        message: 'Choose the serial port.',
      });
    }
  });

export type PrinterSettingsInput = z.input<typeof printerSettingsSchema>;
export type PrinterSettingsData = z.output<typeof printerSettingsSchema>;

export const saleReceiptSchema = z
  .object({
    saleId: z.number().int().positive(),
    copy: z.boolean().default(false),
  })
  .strict();
export type SaleReceiptInput = z.input<typeof saleReceiptSchema>;
export type SaleReceiptData = z.output<typeof saleReceiptSchema>;

export const dayReceiptSchema = z
  .object({
    businessDayId: z.number().int().positive(),
  })
  .strict();
export type DayReceiptInput = z.input<typeof dayReceiptSchema>;
export type DayReceiptData = z.output<typeof dayReceiptSchema>;

export interface PrinterSettingsView extends PrinterSettingsData {
  readonly updatedAt: string;
  readonly updatedByName: string | null;
}

export interface PrintedResult {
  readonly printed: true;
}

export interface DrawerOpenedResult {
  readonly opened: true;
}
