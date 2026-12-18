import type Database from 'better-sqlite3';
import { normalizeUsername, type Principal, type Role } from '../../shared/auth';
import { PERMISSION_KEYS, type Permission } from '../../shared/permissions';
import {
  ROLE_DEFAULT_DISCOUNT_PERCENT,
  defaultPermissionsForRole,
  type CreateUserInput,
  type UpdateUserInput,
  type UserSummary,
} from '../../shared/users';
import { AppError } from '../errors';
import { writeAudit } from './audit';
import { argon2idHasher, type SecretHasher } from './hasher';

interface UserRow {
  readonly id: number;
  readonly name: string;
  readonly username: string;
  readonly role: Role;
  readonly active: number;
  readonly created_at: string;
}

interface PermissionRow {
  readonly permission_key: Permission;
  readonly discount_limit_percent: number | null;
}

interface PermissionSet {
  readonly keys: Permission[];
  readonly discountLimit: number | null;
}

const ROLE_RANK: Readonly<Record<Role, number>> = {
  owner: 3,
  admin: 2,
  user: 1,
};

export interface UserServiceOptions {
  readonly now?: () => Date;
  readonly hasher?: SecretHasher;
}

export class UserService {
  private readonly db: Database.Database;
  private readonly now: () => Date;
  private readonly hasher: SecretHasher;

  constructor(db: Database.Database, options: UserServiceOptions = {}) {
    this.db = db;
    this.now = options.now ?? (() => new Date());
    this.hasher = options.hasher ?? argon2idHasher;
  }

  private existingPermissions(userId: number): PermissionSet {
    const rows = this.db
      .prepare(
        'SELECT permission_key, discount_limit_percent FROM user_permissions WHERE user_id = ?',
      )
      .all(userId) as PermissionRow[];
    const granted = new Set(rows.map((row) => row.permission_key));
    const discountRow = rows.find((row) => row.permission_key === 'sales.discount');
    return {
      keys: PERMISSION_KEYS.filter((key) => granted.has(key)),
      discountLimit: discountRow?.discount_limit_percent ?? null,
    };
  }

  private toSummary(row: UserRow): UserSummary {
    const permissions = this.existingPermissions(row.id);
    return {
      id: row.id,
      name: row.name,
      username: row.username,
      role: row.role,
      active: row.active === 1,
      permissions: permissions.keys,
      discountLimitPercent: permissions.discountLimit,
      createdAt: row.created_at,
    };
  }

  private resolvePermissions(
    actor: Principal,
    role: Role,
    permissionsInput: Permission[] | undefined,
    discountInput: number | undefined,
    existing?: PermissionSet,
  ): PermissionSet {
    const targetRole = role === 'admin' ? 'admin' : 'user';
    const requested =
      permissionsInput === undefined
        ? existing
          ? [...existing.keys]
          : defaultPermissionsForRole(targetRole)
        : [...new Set(permissionsInput)];

    if (role === 'user' && requested.includes('users.manage')) {
      throw new AppError('FORBIDDEN', 'Users cannot be given users.manage.');
    }

    if (actor.role !== 'owner') {
      for (const key of requested) {
        const alreadyGranted = existing?.keys.includes(key) ?? false;
        if (!actor.permissions.has(key) && !alreadyGranted) {
          throw new AppError('FORBIDDEN', 'You can only grant permissions you hold.');
        }
      }
      if (existing) {
        for (const key of existing.keys) {
          if (!requested.includes(key) && !actor.permissions.has(key)) {
            throw new AppError('FORBIDDEN', 'You cannot change permissions you do not hold.');
          }
        }
      }
    }

    let discountLimit: number | null = null;
    if (requested.includes('sales.discount')) {
      const defaultLimit = ROLE_DEFAULT_DISCOUNT_PERCENT[targetRole];
      discountLimit = discountInput ?? existing?.discountLimit ?? defaultLimit;
      const isGrantingNewLimit = existing === undefined || discountInput !== undefined;
      if (
        isGrantingNewLimit &&
        actor.role !== 'owner' &&
        discountLimit > (actor.discountLimitPercent ?? 0)
      ) {
        throw new AppError(
          'FORBIDDEN',
          'You cannot grant a discount limit higher than your own.',
        );
      }
    } else if (discountInput !== undefined) {
      throw new AppError('INVALID_INPUT', 'Discount limit requires the sales.discount permission.');
    }

    return {
      keys: PERMISSION_KEYS.filter((key) => requested.includes(key)),
      discountLimit,
    };
  }

  private writePermissions(userId: number, permissions: PermissionSet): void {
    this.db.prepare('DELETE FROM user_permissions WHERE user_id = ?').run(userId);
    const insert = this.db.prepare(
      'INSERT INTO user_permissions (user_id, permission_key, discount_limit_percent) VALUES (?, ?, ?)',
    );
    for (const key of permissions.keys) {
      insert.run(
        userId,
        key,
        key === 'sales.discount' ? permissions.discountLimit : null,
      );
    }
  }

  list(actor: Principal): UserSummary[] {
    let rows: UserRow[];
    if (actor.role === 'owner') {
      rows = this.db
        .prepare(
          `SELECT id, name, username, role, active, created_at
           FROM users
           WHERE role IN ('admin', 'user')
           ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, name COLLATE NOCASE`,
        )
        .all() as UserRow[];
    } else if (actor.role === 'admin') {
      rows = this.db
        .prepare(
          `SELECT id, name, username, role, active, created_at
           FROM users
           WHERE role = 'user'
           ORDER BY name COLLATE NOCASE`,
        )
        .all() as UserRow[];
    } else {
      rows = [];
    }
    return rows.map((row) => this.toSummary(row));
  }

  async create(actor: Principal, input: CreateUserInput): Promise<UserSummary> {
    if (ROLE_RANK[input.role] >= ROLE_RANK[actor.role]) {
      throw new AppError('FORBIDDEN', 'You can only manage lower ranks.');
    }

    const permissions = this.resolvePermissions(
      actor,
      input.role,
      input.permissions,
      input.discountLimitPercent,
    );
    const username = normalizeUsername(input.username);
    if (this.db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE').get(username)) {
      throw new AppError('CONFLICT', 'That username is already taken.');
    }

    const [passwordHash, pinHash] = await Promise.all([
      this.hasher.hash(input.password),
      this.hasher.hash(input.pin),
    ]);
    const nowIso = this.now().toISOString();

    this.db.exec('BEGIN IMMEDIATE');
    let userId: number;
    try {
      if (this.db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE').get(username)) {
        throw new AppError('CONFLICT', 'That username is already taken.');
      }
      const result = this.db
        .prepare(
          `INSERT INTO users
            (name, username, role, password_hash, pin_hash, recovery_code_hash, active, failed_attempts, locked_until, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, NULL, 1, 0, NULL, ?, ?)`,
        )
        .run(input.name, username, input.role, passwordHash, pinHash, nowIso, nowIso);
      userId = Number(result.lastInsertRowid);
      this.writePermissions(userId, permissions);
      writeAudit(this.db, nowIso, actor.id, 'user.created', {
        userId,
        role: input.role,
        permissions: permissions.keys,
      });
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.inTransaction) {
        this.db.exec('ROLLBACK');
      }
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed')) {
        throw new AppError('CONFLICT', 'That username is already taken.');
      }
      throw error;
    }

    const row = this.db
      .prepare('SELECT id, name, username, role, active, created_at FROM users WHERE id = ?')
      .get(userId) as UserRow;
    return this.toSummary(row);
  }

  update(actor: Principal, input: UpdateUserInput): UserSummary {
    const target = this.db
      .prepare('SELECT id, name, username, role, active, created_at FROM users WHERE id = ?')
      .get(input.userId) as UserRow | undefined;
    if (!target) {
      throw new AppError('NOT_FOUND', 'User not found.');
    }
    if (target.role === 'owner') {
      throw new AppError('FORBIDDEN', 'The Owner account cannot be changed.');
    }
    if (ROLE_RANK[target.role] >= ROLE_RANK[actor.role]) {
      throw new AppError('FORBIDDEN', 'You can only manage lower ranks.');
    }

    const existing = this.existingPermissions(target.id);
    let resolved: PermissionSet | null = null;
    if (input.permissions !== undefined || input.discountLimitPercent !== undefined) {
      resolved = this.resolvePermissions(
        actor,
        target.role,
        input.permissions,
        input.discountLimitPercent,
        existing,
      );
    }

    const nowIso = this.now().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const name = input.name ?? target.name;
      const active = input.active === undefined ? target.active : input.active ? 1 : 0;
      this.db
        .prepare('UPDATE users SET name = ?, active = ?, updated_at = ? WHERE id = ?')
        .run(name, active, nowIso, target.id);
      if (resolved) {
        this.writePermissions(target.id, resolved);
      }
      if (active === 0) {
        this.db
          .prepare(
            "UPDATE sessions SET ended_at = ?, end_reason = 'account_disabled' WHERE user_id = ? AND ended_at IS NULL",
          )
          .run(nowIso, target.id);
      }
      writeAudit(this.db, nowIso, actor.id, 'user.updated', {
        userId: target.id,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        ...(resolved
          ? { permissions: resolved.keys, discountLimitPercent: resolved.discountLimit }
          : {}),
      });
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.inTransaction) {
        this.db.exec('ROLLBACK');
      }
      throw error;
    }

    const updated = this.db
      .prepare('SELECT id, name, username, role, active, created_at FROM users WHERE id = ?')
      .get(target.id) as UserRow;
    return this.toSummary(updated);
  }
}
