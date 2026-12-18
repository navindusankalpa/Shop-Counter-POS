import fs from 'node:fs';
import { BrowserWindow } from 'electron';
import { AppError } from '../errors';

/**
 * Renders a report to an A4 PDF and writes it to the file the user chose.
 * Uses Electron's built-in PDF output, so no extra printer or PDF package is needed.
 * The PDF layout needs a manual check; see the README checklist.
 */
export async function writeReportPdf(html: string, filePath: string): Promise<void> {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
    },
  });
  try {
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const pdf = await window.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
    });
    fs.writeFileSync(filePath, pdf);
  } catch {
    throw new AppError('INTERNAL_ERROR', 'The PDF could not be made. Please try again.');
  } finally {
    window.close();
  }
}
