import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DATA_DICTIONARY, ExportService } from '../../src/main/services/exportService';
import { reportHtml, periodTables, tableToCsv, type ReportTable } from '../../src/shared/reportTables';
import { createReportWorld, type ReportWorld } from './reportSeed';

let world: ReportWorld | null = null;
const tempDirs: string[] = [];

afterEach(() => {
  world?.db.close();
  world = null;
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shopcounter-export-'));
  tempDirs.push(dir);
  return dir;
}

function table(tables: ReportTable[], name: string): ReportTable {
  const found = tables.find((item) => item.name === name);
  if (!found) {
    throw new Error(`No table ${name}`);
  }
  return found;
}

function column(item: ReportTable, header: string): (string | number | boolean | null)[] {
  const index = item.headers.indexOf(header);
  if (index < 0) {
    throw new Error(`No column ${header} in ${item.name}`);
  }
  return item.rows.map((row) => row[index] ?? null);
}

function sumOf(values: (string | number | boolean | null)[]): number {
  return values.reduce<number>((total, value) => total + Number(value ?? 0), 0);
}

const WEEK = { from: '2026-12-14', to: '2026-12-20' };

describe('Power BI export of the seeded week', () => {
  it('writes one flat table per data set, with the same totals as the reports', async () => {
    world = await createReportWorld();
    const exporter = new ExportService(world.db, world.reports);
    const tables = exporter.powerBiTables(WEEK, true);
    expect(tables.map((item) => item.name)).toEqual([
      'sales',
      'sale_lines',
      'payments',
      'returns',
      'return_lines',
      'cash_movements',
      'stock_movements',
      'products',
      'business_days',
      'data_dictionary',
    ]);

    const sales = table(tables, 'sales');
    expect(sales.rows).toHaveLength(7);
    const status = column(sales, 'status');
    expect(status.filter((value) => value === 'cancelled_by_return')).toHaveLength(1);
    // Completed bills sum to the week's sales in the reports (1,022,000 cents, 10,220.00 rupees).
    const completedCents = sales.rows
      .filter((row) => row[sales.headers.indexOf('status')] === 'completed')
      .reduce((total, row) => total + Number(row[sales.headers.indexOf('total_cents')]), 0);
    expect(completedCents).toBe(1_022_000);
    expect(sumOf(column(sales, 'total_rs'))).toBe(10_720);
    expect(sumOf(column(sales, 'discount_cents'))).toBe(0);

    const lines = table(tables, 'sale_lines');
    expect(lines.rows).toHaveLength(7);
    expect(sumOf(column(lines, 'line_total_cents'))).toBe(1_072_000);

    const payments = table(tables, 'payments');
    expect(payments.rows).toHaveLength(7);
    expect(sumOf(column(payments, 'amount_cents'))).toBe(1_072_000);

    const returns = table(tables, 'returns');
    expect(returns.rows).toHaveLength(3);
    expect(column(returns, 'refund_cents')).toEqual([125_000, 50_000, 118_000]);
    expect(column(returns, 'bill_status')).toEqual(['completed', 'cancelled_by_return', 'completed']);
    expect(column(returns, 'cancels_bill')).toEqual([false, true, false]);

    const returnLines = table(tables, 'return_lines');
    expect(column(returnLines, 'restocked')).toEqual([true, true, false]);

    // The 13 December opening stock is before this week, so the week has 7 sale and 2 return movements.
    expect(table(tables, 'stock_movements').rows).toHaveLength(9);

    const products = table(tables, 'products');
    // Sorted by name: Fresh Milk 1L, Milk Powder 400g, Samba Rice 5kg.
    expect(column(products, 'stock_on_hand')).toEqual([4, 6, 7]);
    expect(sumOf(column(products, 'stock_value_rs'))).toBe(13_600);

    const days = table(tables, 'business_days');
    expect(days.rows).toHaveLength(4);
    expect(sumOf(column(days, 'difference_rs'))).toBe(-10);
  });

  it('keeps cost columns out of the files for users without cost.view', async () => {
    world = await createReportWorld();
    const exporter = new ExportService(world.db, world.reports);
    const tables = exporter.powerBiTables(WEEK, false);
    for (const name of ['sale_lines', 'return_lines', 'products']) {
      const headers = table(tables, name).headers;
      expect(headers.some((header) => header.includes('cost') || header.includes('stock_value'))).toBe(false);
    }
    const withCost = exporter.powerBiTables(WEEK, true);
    expect(table(withCost, 'sale_lines').headers).toEqual(expect.arrayContaining(['unit_cost_rs', 'cost_of_goods_rs']));
  });

  it('documents every column that is exported, so the dictionary never goes stale', async () => {
    world = await createReportWorld();
    const exporter = new ExportService(world.db, world.reports);
    for (const canViewCost of [true, false]) {
      const tables = exporter.powerBiTables(WEEK, canViewCost);
      const documented = new Set(DATA_DICTIONARY.map((entry) => `${entry.table}.${entry.column}`));
      for (const item of tables) {
        for (const header of item.headers) {
          expect(documented.has(`${item.name}.${header}`), `${item.name}.${header} is not in the dictionary`).toBe(true);
        }
      }
      const dictionary = table(tables, 'data_dictionary');
      expect(dictionary.rows.length).toBe(tables.slice(0, -1).reduce((sum, item) => sum + item.headers.length, 0) + 3);
    }
  });

  it('writes UTF-8 CSV files with a byte-order mark and protects text that starts with a formula character', async () => {
    world = await createReportWorld();
    world.db.prepare("UPDATE products SET name = '=HYPERLINK(\"http://evil\")' WHERE id = 3").run();
    const exporter = new ExportService(world.db, world.reports);
    const folder = tempDir();
    const files = exporter.exportPowerBi(WEEK, true, folder);
    expect(files).toHaveLength(10);
    const products = fs.readFileSync(path.join(folder, 'powerbi_2026-12-14_2026-12-20_products.csv'));
    expect(products.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const text = products.toString('utf8');
    expect(text).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(text.split('\r\n')[0]).toContain('product_id,name,receipt_name');
  });

  it('exports the same report tables that are on screen, as CSV', async () => {
    world = await createReportWorld();
    const exporter = new ExportService(world.db, world.reports);
    const folder = tempDir();
    const weekly = exporter.exportReportCsv({ kind: 'weekly', date: '2026-12-16' }, true, folder);
    expect(weekly.map((file) => path.basename(file))).toEqual(
      expect.arrayContaining(['weekly_2026-12-14_2026-12-20_summary.csv', 'weekly_2026-12-14_2026-12-20_day_close.csv']),
    );
    const summaryFile = fs.readFileSync(weekly.find((file) => file.endsWith('_summary.csv')) as string, 'utf8');
    const summaryOnScreen = tableToCsv(exporter.reportTables({ kind: 'weekly', date: '2026-12-16' }, true)[0] as ReportTable);
    expect(summaryFile).toBe(summaryOnScreen);
    expect(summaryFile).toContain('Net sales (incl. VAT),7790');
    expect(summaryFile).toContain('Gross profit (excluding VAT),328.64');
  });

  it('gives the same figures in the dashboard, the report tables, the PDF HTML and the CSV', async () => {
    world = await createReportWorld();
    const exporter = new ExportService(world.db, world.reports);
    const week = world.reports.weeklyReport('2026-12-16', true);
    const tables = periodTables(week, true);
    const html = reportHtml('Weekly report', 'Monday 14 to Sunday 20 December 2026', tables);
    expect(html).toContain('7,790.00');
    expect(html).toContain('3,610.00');
    expect(html).toContain('328.64');
    const powerBiSales = table(exporter.powerBiTables(WEEK, true), 'sales');
    const completed = powerBiSales.rows.filter((row) => row[powerBiSales.headers.indexOf('status')] === 'completed');
    const salesTotal = completed.reduce((total, row) => total + Number(row[powerBiSales.headers.indexOf('total_cents')]), 0);
    expect(salesTotal - Number(world.reports.weeklyReport('2026-12-16', true).returnsCents)).toBe(
      week.netSalesCents,
    );
    expect(html).toContain('Free POS software by');
  });
});
