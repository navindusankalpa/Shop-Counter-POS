import { BrowserWindow } from 'electron';
import { AppError } from '../errors';

/**
 * Prints a tax invoice on an A4 printer through the normal Windows print dialog.
 * A4 invoices are laser or inkjet jobs, so they go through the printer driver, not ESC/POS.
 * Needs a real printer to check; see the README checklist.
 */
export function printInvoiceHtml(html: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const window = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false,
      },
    });
    const finish = (error?: AppError): void => {
      window.close();
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    window.webContents.once('did-fail-load', () => {
      finish(new AppError('PRINTER_ERROR', 'The tax invoice could not be prepared for printing.'));
    });
    window.webContents.once('did-finish-load', () => {
      window.webContents.print({ silent: false, printBackground: true, pageSize: 'A4' }, (success, reason) => {
        if (success) {
          finish();
        } else {
          finish(
            new AppError(
              'PRINTER_ERROR',
              reason && reason !== 'cancelled'
                ? `The tax invoice did not print: ${reason}.`
                : 'The tax invoice was not printed.',
            ),
          );
        }
      });
    });
    window
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      .catch(() => finish(new AppError('PRINTER_ERROR', 'The tax invoice could not be prepared for printing.')));
  });
}
