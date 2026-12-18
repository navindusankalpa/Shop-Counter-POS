import type Database from 'better-sqlite3';
import type { AuditEntry } from '../../shared/audit';

export function writeAudit(
  db: Database.Database,
  at: string,
  userId: number | null,
  action: string,
  details: Record<string, unknown> = {},
): void {
  db.prepare('INSERT INTO audit_log (at, user_id, action, details) VALUES (?, ?, ?, ?)').run(
    at,
    userId,
    action,
    JSON.stringify(details),
  );
}

interface AuditRow {
  readonly id: number;
  readonly at: string;
  readonly user_id: number | null;
  readonly user_name: string | null;
  readonly action: string;
  readonly details: string;
}

function parseDetails(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to an empty object for malformed legacy rows.
  }
  return {};
}

export function listAuditLog(db: Database.Database, limit: number): AuditEntry[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.at, a.user_id, u.name AS user_name, a.action, a.details
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.user_id
       ORDER BY a.id DESC
       LIMIT ?`,
    )
    .all(limit) as AuditRow[];

  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    userId: row.user_id,
    userName: row.user_name,
    action: row.action,
    details: parseDetails(row.details),
  }));
}
