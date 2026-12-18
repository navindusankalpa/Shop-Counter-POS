import type Database from 'better-sqlite3';
import type { Principal } from '../../shared/auth';
import {
  countedCashCents,
  formatBusinessDate,
  type BusinessDayView,
  type CashMovementData,
  type CashMovementView,
  type ClosedDayResult,
  type ClosedDaySummary,
  type CloseDayData,
  type DayState,
  type OpenDayData,
} from '../../shared/day';
import { AppError } from '../errors';
import { createVerifiedBackup } from '../db/backup';
import type { BackupService } from './backupService';
import { writeAudit } from './audit';

interface BusinessDayRow {
  readonly id: number;
  readonly business_date: string;
  readonly opened_at: string;
  readonly opened_by: number;
  readonly opening_cash_cents: number;
  readonly is_open: number;
  readonly closed_at: string | null;
  readonly closed_by: number | null;
  readonly expected_cash_cents: number | null;
  readonly counted_cash_cents: number | null;
  readonly difference_cents: number | null;
  readonly close_note: string;
  readonly sales_count: number | null;
  readonly total_sales_cents: number | null;
  readonly cash_sales_cents: number | null;
  readonly card_sales_cents: number | null;
  readonly paid_in_cents: number | null;
  readonly paid_out_cents: number | null;
  readonly cash_refunds_cents: number;
  readonly opened_by_name: string;
  readonly closed_by_name: string | null;
}

interface CashMovementRow {
  readonly id: number;
  readonly at: string;
  readonly direction: 'in' | 'out';
  readonly amount_cents: number;
  readonly reason: string;
  readonly user_name: string;
}

interface SalesTotalsRow {
  readonly sales_count: number;
  readonly total_sales_cents: number;
}

interface PaymentTotalsRow {
  readonly cash_sales_cents: number;
  readonly card_sales_cents: number;
}

export interface DayServiceOptions {
  readonly now?: () => Date;
  readonly backups?: BackupService;
  readonly backupDir?: string;
  readonly onBackupError?: (error: unknown) => void;
}

export class DayService {
  private readonly db: Database.Database;
  private readonly now: () => Date;
  private readonly backups: BackupService | undefined;
  private readonly backupDir: string | undefined;
  private readonly onBackupError: ((error: unknown) => void) | undefined;

  constructor(db: Database.Database, options: DayServiceOptions = {}) {
    this.db = db;
    this.now = options.now ?? (() => new Date());
    this.backups = options.backups;
    this.backupDir = options.backupDir;
    this.onBackupError = options.onBackupError;
  }

  private runTransaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.inTransaction) {
        this.db.exec('ROLLBACK');
      }
      throw error;
    }
  }

  private getOpenRow(): BusinessDayRow | undefined {
    return this.db
      .prepare(
        `SELECT d.*, ou.name AS opened_by_name, cu.name AS closed_by_name
         FROM business_days d
         JOIN users ou ON ou.id = d.opened_by
         LEFT JOIN users cu ON cu.id = d.closed_by
         WHERE d.is_open = 1`,
      )
      .get() as BusinessDayRow | undefined;
  }

  private getRowById(id: number): BusinessDayRow | undefined {
    return this.db
      .prepare(
        `SELECT d.*, ou.name AS opened_by_name, cu.name AS closed_by_name
         FROM business_days d
         JOIN users ou ON ou.id = d.opened_by
         LEFT JOIN users cu ON cu.id = d.closed_by
         WHERE d.id = ?`,
      )
      .get(id) as BusinessDayRow | undefined;
  }

  private getCurrentView(row: BusinessDayRow): BusinessDayView {
    const salesTotals = this.db
      .prepare(
        `SELECT COUNT(*) AS sales_count, COALESCE(SUM(total_cents), 0) AS total_sales_cents
         FROM sales
         WHERE business_day_id = ?`,
      )
      .get(row.id) as SalesTotalsRow;
    const paymentTotals = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN p.method = 'cash' THEN p.amount_cents ELSE 0 END), 0) AS cash_sales_cents,
           COALESCE(SUM(CASE WHEN p.method = 'card' THEN p.amount_cents ELSE 0 END), 0) AS card_sales_cents
         FROM payments p
         JOIN sales s ON s.id = p.sale_id
         WHERE s.business_day_id = ?`,
      )
      .get(row.id) as PaymentTotalsRow;
    const movementRows = this.db
      .prepare(
        `SELECT m.id, m.at, m.direction, m.amount_cents, m.reason, u.name AS user_name
         FROM cash_movements m
         JOIN users u ON u.id = m.user_id
         WHERE m.business_day_id = ?
         ORDER BY m.at ASC, m.id ASC`,
      )
      .all(row.id) as CashMovementRow[];
    const cashMovements: CashMovementView[] = movementRows.map((movement) => ({
      id: movement.id,
      at: movement.at,
      direction: movement.direction,
      amountCents: movement.amount_cents,
      reason: movement.reason,
      userName: movement.user_name,
    }));
    let paidInCents = 0;
    let paidOutCents = 0;
    for (const movement of cashMovements) {
      if (movement.direction === 'in') {
        paidInCents += movement.amountCents;
      } else {
        paidOutCents += movement.amountCents;
      }
    }
    const refundRow = this.db
      .prepare('SELECT COALESCE(SUM(refund_cents), 0) AS total FROM returns WHERE business_day_id = ?')
      .get(row.id) as { total: number };
    const cashRefundsCents = refundRow.total;
    const expectedCashCents =
      row.opening_cash_cents +
      paymentTotals.cash_sales_cents +
      paidInCents -
      paidOutCents -
      cashRefundsCents;
    return {
      id: row.id,
      businessDate: row.business_date,
      openedAt: row.opened_at,
      openedByName: row.opened_by_name,
      openingCashCents: row.opening_cash_cents,
      salesCount: salesTotals.sales_count,
      totalSalesCents: salesTotals.total_sales_cents,
      cashSalesCents: paymentTotals.cash_sales_cents,
      cardSalesCents: paymentTotals.card_sales_cents,
      paidInCents,
      paidOutCents,
      cashRefundsCents,
      expectedCashCents,
      cashMovements,
    };
  }

  private toClosedSummary(row: BusinessDayRow): ClosedDaySummary {
    return {
      id: row.id,
      businessDate: row.business_date,
      openedAt: row.opened_at,
      openedByName: row.opened_by_name,
      openingCashCents: row.opening_cash_cents,
      closedAt: row.closed_at as string,
      closedByName: row.closed_by_name as string,
      salesCount: row.sales_count as number,
      totalSalesCents: row.total_sales_cents as number,
      cashSalesCents: row.cash_sales_cents as number,
      cardSalesCents: row.card_sales_cents as number,
      paidInCents: row.paid_in_cents as number,
      paidOutCents: row.paid_out_cents as number,
      cashRefundsCents: row.cash_refunds_cents,
      expectedCashCents: row.expected_cash_cents as number,
      countedCashCents: row.counted_cash_cents as number,
      differenceCents: row.difference_cents as number,
      closeNote: row.close_note,
    };
  }

  getClosedSummary(businessDayId: number): ClosedDaySummary | null {
    const row = this.getRowById(businessDayId);
    if (!row || row.is_open !== 0) {
      return null;
    }
    return this.toClosedSummary(row);
  }

  getState(): DayState {
    const openRow = this.getOpenRow();
    const current = openRow ? this.getCurrentView(openRow) : null;
    const lastClosedRow = this.db
      .prepare(
        `SELECT d.*, ou.name AS opened_by_name, cu.name AS closed_by_name
         FROM business_days d
         JOIN users ou ON ou.id = d.opened_by
         LEFT JOIN users cu ON cu.id = d.closed_by
         WHERE d.is_open = 0
         ORDER BY d.closed_at DESC, d.id DESC
         LIMIT 1`,
      )
      .get() as BusinessDayRow | undefined;
    return {
      current,
      lastClosed: lastClosedRow ? this.toClosedSummary(lastClosedRow) : null,
    };
  }

  openDay(actor: Principal, input: OpenDayData): BusinessDayView {
    return this.runTransaction(() => {
      if (this.getOpenRow()) {
        throw new AppError('CONFLICT', 'The business day is already open.');
      }
      const now = this.now();
      const nowIso = now.toISOString();
      const businessDate = formatBusinessDate(now);
      const result = this.db
        .prepare(
          `INSERT INTO business_days
            (business_date, opened_at, opened_by, opening_cash_cents, is_open)
           VALUES (?, ?, ?, ?, 1)`,
        )
        .run(businessDate, nowIso, actor.id, input.openingCashCents);
      const id = Number(result.lastInsertRowid);
      writeAudit(this.db, nowIso, actor.id, 'day.opened', {
        businessDayId: id,
        businessDate,
        openingCashCents: input.openingCashCents,
      });
      return this.getCurrentView(this.getRowById(id) as BusinessDayRow);
    });
  }

  addCashMovement(actor: Principal, input: CashMovementData): BusinessDayView {
    const reason = input.reason.trim();
    if (reason.length === 0 || reason.length > 200) {
      throw new AppError('INVALID_INPUT', 'A reason is required.');
    }
    if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
      throw new AppError('INVALID_INPUT', 'Amount must be more than zero.');
    }
    if (input.direction !== 'in' && input.direction !== 'out') {
      throw new AppError('INVALID_INPUT', 'Direction must be paid in or paid out.');
    }
    return this.runTransaction(() => {
      const open = this.getOpenRow();
      if (!open) {
        throw new AppError('DAY_NOT_OPEN', 'Open the business day first.');
      }
      const nowIso = this.now().toISOString();
      this.db
        .prepare(
          `INSERT INTO cash_movements
            (business_day_id, at, direction, amount_cents, reason, user_id)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(open.id, nowIso, input.direction, input.amountCents, reason, actor.id);
      writeAudit(
        this.db,
        nowIso,
        actor.id,
        input.direction === 'in' ? 'cash.paid_in' : 'cash.paid_out',
        {
          businessDayId: open.id,
          amountCents: input.amountCents,
          reason,
        },
      );
      return this.getCurrentView(open);
    });
  }

  closeDay(actor: Principal, input: CloseDayData): ClosedDayResult {
    const now = this.now();
    const summary = this.runTransaction(() => {
      const open = this.getOpenRow();
      if (!open) {
        throw new AppError('DAY_NOT_OPEN', 'There is no open business day to close.');
      }
      const view = this.getCurrentView(open);
      const expectedCashCents =
        view.openingCashCents +
        view.cashSalesCents +
        view.paidInCents -
        view.paidOutCents -
        view.cashRefundsCents;
      let countedCash: number;
      try {
        countedCash = countedCashCents(input.counts);
      } catch (error) {
        if (error instanceof RangeError) {
          throw new AppError('INVALID_INPUT', error.message);
        }
        throw error;
      }
      const differenceCents = countedCash - expectedCashCents;
      const closeNote = input.closeNote.trim();
      if (differenceCents !== 0 && closeNote.length === 0) {
        throw new AppError('INVALID_INPUT', 'Enter a reason for the cash difference.');
      }
      if (closeNote.length > 300) {
        throw new AppError('INVALID_INPUT', 'Note is too long.');
      }
      const nowIso = now.toISOString();
      const result = this.db
        .prepare(
          `UPDATE business_days SET
             is_open = 0,
             closed_at = ?,
             closed_by = ?,
             expected_cash_cents = ?,
             counted_cash_cents = ?,
             difference_cents = ?,
             close_note = ?,
             sales_count = ?,
             total_sales_cents = ?,
             cash_sales_cents = ?,
             card_sales_cents = ?,
             paid_in_cents = ?,
             paid_out_cents = ?,
             cash_refunds_cents = ?
           WHERE id = ? AND is_open = 1`,
        )
        .run(
          nowIso,
          actor.id,
          expectedCashCents,
          countedCash,
          differenceCents,
          closeNote,
          view.salesCount,
          view.totalSalesCents,
          view.cashSalesCents,
          view.cardSalesCents,
          view.paidInCents,
          view.paidOutCents,
          view.cashRefundsCents,
          open.id,
        );
      if (result.changes !== 1) {
        throw new AppError('CONFLICT', 'The business day was already closed.');
      }
      writeAudit(this.db, nowIso, actor.id, 'day.closed', {
        businessDayId: open.id,
        expectedCashCents,
        countedCashCents: countedCash,
        differenceCents,
        salesCount: view.salesCount,
        totalSalesCents: view.totalSalesCents,
        closeNote,
      });
      const closed: ClosedDaySummary = {
        id: open.id,
        businessDate: open.business_date,
        openedAt: open.opened_at,
        openedByName: open.opened_by_name,
        openingCashCents: open.opening_cash_cents,
        closedAt: nowIso,
        closedByName: actor.name,
        salesCount: view.salesCount,
        totalSalesCents: view.totalSalesCents,
        cashSalesCents: view.cashSalesCents,
        cardSalesCents: view.cardSalesCents,
        paidInCents: view.paidInCents,
        paidOutCents: view.paidOutCents,
        cashRefundsCents: view.cashRefundsCents,
        expectedCashCents,
        countedCashCents: countedCash,
        differenceCents,
        closeNote,
      };
      return closed;
    });

    let backupPath: string | null = null;
    if (this.backups !== undefined) {
      try {
        backupPath = this.backups.createBackup('day-close').primaryPath;
      } catch (error) {
        this.onBackupError?.(error);
        backupPath = null;
      }
    } else if (this.backupDir !== undefined) {
      try {
        backupPath = createVerifiedBackup(this.db, this.backupDir, 'day-close', now);
      } catch (error) {
        this.onBackupError?.(error);
        backupPath = null;
      }
    }
    return { ...summary, backupPath };
  }
}
