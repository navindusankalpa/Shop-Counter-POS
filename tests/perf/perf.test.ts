import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { closeAppDatabase, openAppDatabase } from '../../src/main/db/appDatabase';
import { openDatabase } from '../../src/main/db/database';
import { ExportService } from '../../src/main/services/exportService';
import { ReportService } from '../../src/main/services/reportService';
import { createReportWorld } from '../unit/reportSeed';

/**
 * Opt-in performance test (npm run perf). It fills a file database with a year of bills in the
 * same WAL, synchronous FULL setup the app uses, then times the screens and exports.
 * The figures are recorded in docs/performance.md. Run on the 4 GB target PC for the final check.
 */
const DAYS = Number(process.env.PERF_DAYS ?? 365);
const SALES_PER_DAY = Number(process.env.PERF_SALES_PER_DAY ?? 200);
const YEAR = 2026;
const SLOW_MS = Number(process.env.PERF_SLOW_MS ?? 3000);
const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shopcounter-perf-'));
  tempDirs.push(dir);
  return dir;
}

type Row = Record<string, unknown>;

function timed<T>(label: string, run: () => T, results: Record<string, number>): T {
  const started = performance.now();
  const value = run();
  results[label] = Math.round(performance.now() - started);
  return value;
}

/** A UTC timestamp that reads as the given Sri Lanka time (UTC+05:30, no daylight saving). */
function colomboIso(date: string, hour: number, minute: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day, hour - 5, minute - 30)).toISOString();
}

function insertFor(db: Database.Database, table: string, row: Row) {
  const keys = Object.keys(row).filter((key) => key !== 'id');
  const statement = db.prepare(
    `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
  );
  return (values: Row) => statement.run(...keys.map((key) => values[key] ?? null));
}

/** Copies the seeded week's first completed bill, its lines and payments, once per simulated bill. */
function fillYear(db: Database.Database): number {
  const template = db.prepare('SELECT * FROM sales ORDER BY id LIMIT 1').get() as Row;
  const lines = db.prepare('SELECT * FROM sale_lines WHERE sale_id = ? ORDER BY line_number').all(template.id) as Row[];
  const payments = db.prepare('SELECT * FROM payments WHERE sale_id = ? ORDER BY id').all(template.id) as Row[];
  const insertSale = insertFor(db, 'sales', template);
  const insertLine = insertFor(db, 'sale_lines', lines[0] ?? {});
  const insertPayment = insertFor(db, 'payments', payments[0] ?? {});

  const hours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21];
  const start = new Date(Date.UTC(YEAR, 0, 1));
  let number = 0;
  db.transaction(() => {
    for (let day = 0; day < DAYS; day += 1) {
      const date = new Date(start.getTime() + day * 86_400_000).toISOString().slice(0, 10);
      for (let bill = 0; bill < SALES_PER_DAY; bill += 1) {
        number += 1;
        const hour = hours[bill % hours.length] ?? 9;
        const minute = (bill * 7) % 60;
        const saleId = Number(
          insertSale({
            ...template,
            bill_number: `P-${String(number).padStart(6, '0')}`,
            client_request_id: `perf-${number}`,
            sold_at: colomboIso(date, hour, minute),
          }).lastInsertRowid,
        );
        for (const line of lines) {
          insertLine({ ...line, sale_id: saleId });
        }
        for (const payment of payments) {
          insertPayment({ ...payment, sale_id: saleId });
        }
      }
    }
  })();
  return number;
}

describe('performance at one year of trading', () => {
  it(`times the screens and exports with ${DAYS} days of ${SALES_PER_DAY} bills a day`, async () => {
    const results: Record<string, number> = {};
    const world = await createReportWorld();
    const dataDir = makeTempDir();
    const dbPath = path.join(dataDir, 'shop.db');
    world.db.exec(`VACUUM INTO '${dbPath.replace(/'/g, "''")}'`);
    world.db.close();

    const db = openDatabase(dbPath);
    const templateTotalCents = db.prepare('SELECT total_cents FROM sales ORDER BY id LIMIT 1').pluck().get() as number;
    const bills = timed('seed bills (ms)', () => fillYear(db), results);
    db.pragma('wal_checkpoint(TRUNCATE)');
    const fileBytes = fs.statSync(dbPath).size;
    db.close();

    const copyDir = makeTempDir();
    fs.copyFileSync(dbPath, path.join(copyDir, 'shop.db'));
    const startup = timed(
      'open database at startup (ms)',
      () => openAppDatabase({ dataDir: copyDir, migrationsDir: path.resolve('migrations') }),
      results,
    );
    const live = startup.db;
    const now = new Date(Date.UTC(YEAR, 11, 31, 6, 0));
    const reports = new ReportService(live, { now: () => now });
    const exporter = new ExportService(live, reports);

    timed('dashboard today (ms)', () => reports.dashboard('today', true), results);
    timed('dashboard week (ms)', () => reports.dashboard('week', true), results);
    timed('dashboard month (ms)', () => reports.dashboard('month', true), results);
    const daily = timed('daily report (ms)', () => reports.dailyReport('2026-06-15', true), results);
    timed('weekly report (ms)', () => reports.weeklyReport('2026-06-15', true), results);
    const monthly = timed('monthly report with comparison (ms)', () => reports.monthlyReport('2026-06', true), results);
    timed('products for the year (ms)', () => reports.productsReport({ from: `${YEAR}-01-01`, to: `${YEAR}-12-31` }, true), results);
    timed('VAT for the year (ms)', () => reports.vatReport({ from: `${YEAR}-01-01`, to: `${YEAR}-12-31` }), results);
    timed('stock value (ms)', () => reports.stock(true), results);
    timed('report page, monthly (ms)', () => exporter.reportPage({ kind: 'monthly', date: '2026-06' }, true), results);
    const exportFolder = makeTempDir();
    timed(
      'Power BI export for the year (ms)',
      () => exporter.exportPowerBi({ from: `${YEAR}-01-01`, to: `${YEAR}-12-31` }, true, exportFolder),
      results,
    );

    const plans = [
      ['sales in a date window', 'SELECT id FROM sales WHERE sold_at >= ? AND sold_at < ?', ['2026-06-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z']],
      ['returns in a date window', 'SELECT id FROM returns WHERE created_at >= ? AND created_at < ?', ['2026-06-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z']],
      ['returns of one bill', 'SELECT id FROM returns WHERE sale_id = ? AND cancels_sale = 1', [1]],
      ['cash movements in a window', 'SELECT id FROM cash_movements WHERE at >= ? AND at < ?', ['2026-06-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z']],
      ['stock movements in a window', 'SELECT id FROM stock_movements WHERE at >= ? AND at < ?', ['2026-06-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z']],
    ] as const;
    const scans: string[] = [];
    for (const [label, sql, params] of plans) {
      const detail = (live.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[])
        .map((row) => row.detail)
        .join(' | ');
      console.log(`${label}: ${detail}`);
      if (/SCAN (returns|cash_movements|stock_movements|sales|sale_lines|payments|return_lines)\b/.test(detail)) {
        scans.push(label);
      }
    }

    const memory = process.memoryUsage();
    console.log(JSON.stringify({ bills, fileMB: Math.round((fileBytes / 1_048_576) * 10) / 10, results, rssMB: Math.round(memory.rss / 1_048_576), heapMB: Math.round(memory.heapUsed / 1_048_576) }, null, 2));

    closeAppDatabase(live);

    expect(bills).toBe(DAYS * SALES_PER_DAY);
    expect(monthly.current.bills).toBe(30 * SALES_PER_DAY);
    expect(monthly.current.salesCents).toBe(30 * SALES_PER_DAY * templateTotalCents);
    expect(daily.bills).toBe(SALES_PER_DAY);
    for (const [label, ms] of Object.entries(results)) {
      if (label.includes('(ms)') && !label.startsWith('seed')) {
        expect(ms, label).toBeLessThan(label.startsWith('Power BI') ? SLOW_MS * 5 : SLOW_MS);
      }
    }
    expect(scans, `full table scans in: ${scans.join(', ')}`).toEqual([]);
  }, 900_000);
});
