import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type {
  AuthState,
  AuthUser,
  Principal,
  RecoveryCodeResult,
  ResetOwnerPasswordInput,
  Role,
  SetupOwnerInput,
  SignInInput,
} from '../../shared/auth';
import { normalizeUsername } from '../../shared/auth';
import { PERMISSION_KEYS, type Permission } from '../../shared/permissions';
import { AppError } from '../errors';
import { writeAudit } from './audit';
import { argon2idHasher, type SecretHasher } from './hasher';

interface UserRow {
  readonly id: number;
  readonly name: string;
  readonly username: string;
  readonly role: Role;
  readonly password_hash: string;
  readonly pin_hash: string;
  readonly recovery_code_hash: string | null;
  readonly active: number;
  readonly failed_attempts: number;
  readonly locked_until: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface PermissionRow {
  readonly permission_key: Permission;
  readonly discount_limit_percent: number | null;
}

interface CurrentSession {
  readonly sessionId: number;
  readonly userId: number;
  locked: boolean;
}

export interface AuthServiceOptions {
  readonly now?: () => Date;
  readonly hasher?: SecretHasher;
}

const MAX_ATTEMPTS_BEFORE_DELAY = 5;
const BASE_DELAY_SECONDS = 30;
const MAX_DELAY_SECONDS = 900;
const RECOVERY_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const RECOVERY_GROUPS = 5;
const RECOVERY_GROUP_LENGTH = 4;
const MIN_AUTO_LOCK_MINUTES = 15;

export function failedAttemptDelaySeconds(attempts: number): number {
  const over = Math.max(0, attempts - MAX_ATTEMPTS_BEFORE_DELAY);
  return Math.min(MAX_DELAY_SECONDS, BASE_DELAY_SECONDS * 2 ** over);
}

export function generateRecoveryCode(): string {
  const groups: string[] = [];
  for (let groupIndex = 0; groupIndex < RECOVERY_GROUPS; groupIndex += 1) {
    let group = '';
    for (let charIndex = 0; charIndex < RECOVERY_GROUP_LENGTH; charIndex += 1) {
      group += RECOVERY_ALPHABET.charAt(crypto.randomInt(RECOVERY_ALPHABET.length));
    }
    groups.push(group);
  }
  return groups.join('-');
}

export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^0-9A-Z]/g, '');
}

export class AuthService {
  private readonly db: Database.Database;
  private readonly now: () => Date;
  private readonly hasher: SecretHasher;
  private current: CurrentSession | null = null;

  constructor(db: Database.Database, options: AuthServiceOptions = {}) {
    this.db = db;
    this.now = options.now ?? (() => new Date());
    this.hasher = options.hasher ?? argon2idHasher;
  }

  private getUserById(id: number): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  }

  private getUserByUsername(username: string): UserRow | undefined {
    return this.db
      .prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE')
      .get(normalizeUsername(username)) as UserRow | undefined;
  }

  private getOwner(): UserRow | undefined {
    return this.db.prepare("SELECT * FROM users WHERE role = 'owner'").get() as UserRow | undefined;
  }

  private permissionRows(userId: number): PermissionRow[] {
    return this.db
      .prepare(
        'SELECT permission_key, discount_limit_percent FROM user_permissions WHERE user_id = ?',
      )
      .all(userId) as PermissionRow[];
  }

  private toAuthUser(row: UserRow): AuthUser {
    const rows = this.permissionRows(row.id);
    const granted = new Set(rows.map((item) => item.permission_key));
    const permissions = PERMISSION_KEYS.filter((key) =>
      row.role === 'owner' ? true : granted.has(key),
    );
    const discountLimitPercent =
      row.role === 'owner'
        ? 100
        : (rows.find((item) => item.permission_key === 'sales.discount')?.discount_limit_percent ??
          null);
    return {
      id: row.id,
      name: row.name,
      username: row.username,
      role: row.role,
      permissions: [...permissions],
      discountLimitPercent,
    };
  }

  getState(): AuthState {
    const ownerExists = Boolean(this.getOwner());
    if (!this.current) {
      return { setupRequired: !ownerExists, status: 'signed-out', user: null };
    }
    const user = this.getUserById(this.current.userId);
    if (!user || user.active !== 1) {
      this.endCurrentSession('account_disabled');
      return { setupRequired: !ownerExists, status: 'signed-out', user: null };
    }
    return {
      setupRequired: !ownerExists,
      status: this.current.locked ? 'locked' : 'signed-in',
      user: this.toAuthUser(user),
    };
  }

  isLocked(): boolean {
    return this.current?.locked ?? false;
  }

  getPrincipal(): Principal | null {
    if (!this.current || this.current.locked) {
      return null;
    }
    const user = this.getUserById(this.current.userId);
    if (!user || user.active !== 1) {
      return null;
    }
    const authUser = this.toAuthUser(user);
    return {
      id: authUser.id,
      name: authUser.name,
      username: authUser.username,
      role: authUser.role,
      permissions: new Set(authUser.permissions),
      discountLimitPercent: authUser.discountLimitPercent,
    };
  }

  async setupOwner(input: SetupOwnerInput): Promise<RecoveryCodeResult> {
    if (this.getOwner()) {
      throw new AppError('NOT_ALLOWED', 'Setup is already complete. Sign in instead.');
    }

    const recoveryCode = generateRecoveryCode();
    const normalizedUsername = normalizeUsername(input.owner.username);
    const normalizedRecovery = normalizeRecoveryCode(recoveryCode);
    const [passwordHash, pinHash, recoveryHash] = await Promise.all([
      this.hasher.hash(input.owner.password),
      this.hasher.hash(input.owner.pin),
      this.hasher.hash(normalizedRecovery),
    ]);

    const nowIso = this.now().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.getOwner()) {
        throw new AppError('NOT_ALLOWED', 'Setup is already complete. Sign in instead.');
      }
      if (
        this.db
          .prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE')
          .get(normalizedUsername)
      ) {
        throw new AppError('CONFLICT', 'That username is already taken.');
      }

      const result = this.db
        .prepare(
          `INSERT INTO users
            (name, username, role, password_hash, pin_hash, recovery_code_hash, active, failed_attempts, locked_until, created_at, updated_at)
           VALUES (?, ?, 'owner', ?, ?, ?, 1, 0, NULL, ?, ?)`,
        )
        .run(
          input.owner.name,
          normalizedUsername,
          passwordHash,
          pinHash,
          recoveryHash,
          nowIso,
          nowIso,
        );
      const ownerId = Number(result.lastInsertRowid);

      const insertPermission = this.db.prepare(
        'INSERT INTO user_permissions (user_id, permission_key, discount_limit_percent) VALUES (?, ?, ?)',
      );
      for (const key of PERMISSION_KEYS) {
        insertPermission.run(ownerId, key, key === 'sales.discount' ? 100 : null);
      }

      const lines = input.shop.addressLines;
      const phones = input.shop.telephones;
      const emails = input.shop.emails;
      this.db
        .prepare(
          `INSERT INTO shop_settings
            (id, shop_name, address_line_1, address_line_2, address_line_3,
             telephone_1, telephone_2, email_1, email_2, receipt_footer,
             vat_enabled, vat_rate_bps, vat_price_mode, vat_tin, vat_branch_code,
             auto_lock_minutes, updated_at)
           VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1800, 'inclusive', '', '', ?, ?)`,
        )
        .run(
          input.shop.shopName,
          lines[0] ?? '',
          lines[1] ?? '',
          lines[2] ?? '',
          phones[0] ?? '',
          phones[1] ?? '',
          emails[0] ?? '',
          emails[1] ?? '',
          input.shop.receiptFooter,
          MIN_AUTO_LOCK_MINUTES,
          nowIso,
        );

      writeAudit(this.db, nowIso, ownerId, 'auth.setup', { shopName: input.shop.shopName });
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

    return { recoveryCode };
  }

  private assertNotRateLimited(user: UserRow, now: Date): void {
    if (!user.locked_until) {
      return;
    }
    const remainingMs = Date.parse(user.locked_until) - now.getTime();
    if (remainingMs > 0) {
      const seconds = Math.ceil(remainingMs / 1000);
      throw new AppError('RATE_LIMITED', `Too many attempts. Try again in ${seconds} seconds.`);
    }
  }

  private failAttempt(
    user: UserRow,
    now: Date,
    action: string,
    invalidMessage = 'Incorrect username or password.',
  ): never {
    const attempts = user.failed_attempts + 1;
    const delaySeconds = failedAttemptDelaySeconds(attempts);
    const lockedUntil =
      attempts >= MAX_ATTEMPTS_BEFORE_DELAY
        ? new Date(now.getTime() + delaySeconds * 1000).toISOString()
        : null;
    this.db
      .prepare(
        'UPDATE users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?',
      )
      .run(attempts, lockedUntil, now.toISOString(), user.id);
    writeAudit(this.db, now.toISOString(), user.id, action, { attempts });

    if (attempts >= MAX_ATTEMPTS_BEFORE_DELAY) {
      throw new AppError('RATE_LIMITED', `Too many attempts. Try again in ${delaySeconds} seconds.`);
    }
    throw new AppError('INVALID_CREDENTIALS', invalidMessage);
  }

  private endCurrentSession(reason: string): void {
    if (!this.current) {
      return;
    }
    this.db
      .prepare('UPDATE sessions SET ended_at = ?, end_reason = ? WHERE id = ?')
      .run(this.now().toISOString(), reason, this.current.sessionId);
    this.current = null;
  }

  async signIn(input: SignInInput): Promise<AuthState> {
    const now = this.now();
    const nowIso = now.toISOString();
    const user = this.getUserByUsername(input.username);
    if (!user) {
      writeAudit(this.db, nowIso, null, 'auth.sign_in_failed', { reason: 'invalid_credentials' });
      throw new AppError('INVALID_CREDENTIALS', 'Incorrect username or password.');
    }
    if (user.active !== 1) {
      writeAudit(this.db, nowIso, user.id, 'auth.sign_in_failed', { reason: 'disabled' });
      throw new AppError('INVALID_CREDENTIALS', 'Incorrect username or password.');
    }

    this.assertNotRateLimited(user, now);
    const valid = await this.hasher.verify(user.password_hash, input.password);
    if (!valid) {
      this.failAttempt(user, now, 'auth.sign_in_failed');
    }

    this.db
      .prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?')
      .run(nowIso, user.id);

    if (this.current) {
      this.endCurrentSession('replaced');
    }
    const sessionResult = this.db
      .prepare('INSERT INTO sessions (user_id, signed_in_at) VALUES (?, ?)')
      .run(user.id, nowIso);
    this.current = {
      sessionId: Number(sessionResult.lastInsertRowid),
      userId: user.id,
      locked: false,
    };
    writeAudit(this.db, nowIso, user.id, 'auth.sign_in', {});
    return this.getState();
  }

  lock(): AuthState {
    if (this.current && !this.current.locked) {
      const nowIso = this.now().toISOString();
      this.db
        .prepare('UPDATE sessions SET locked_at = ? WHERE id = ?')
        .run(nowIso, this.current.sessionId);
      this.current.locked = true;
      writeAudit(this.db, nowIso, this.current.userId, 'auth.locked', {});
    }
    return this.getState();
  }

  async unlock(pin: string): Promise<AuthState> {
    const now = this.now();
    if (!this.current || !this.current.locked) {
      throw new AppError('NOT_SIGNED_IN', 'Please sign in.');
    }
    const user = this.getUserById(this.current.userId);
    if (!user || user.active !== 1) {
      this.endCurrentSession('account_disabled');
      throw new AppError('NOT_SIGNED_IN', 'Please sign in.');
    }

    this.assertNotRateLimited(user, now);
    const valid = await this.hasher.verify(user.pin_hash, pin);
    if (!valid) {
      this.failAttempt(user, now, 'auth.unlock_failed', 'Incorrect PIN.');
    }

    const nowIso = now.toISOString();
    this.db
      .prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?')
      .run(nowIso, user.id);
    this.db.prepare('UPDATE sessions SET locked_at = NULL WHERE id = ?').run(this.current.sessionId);
    this.current.locked = false;
    writeAudit(this.db, nowIso, user.id, 'auth.unlocked', {});
    return this.getState();
  }

  signOut(): AuthState {
    if (this.current) {
      const nowIso = this.now().toISOString();
      this.db
        .prepare('UPDATE sessions SET ended_at = ?, end_reason = ? WHERE id = ?')
        .run(nowIso, 'signed_out', this.current.sessionId);
      writeAudit(this.db, nowIso, this.current.userId, 'auth.signed_out', {});
      this.current = null;
    }
    return this.getState();
  }

  async resetOwnerPassword(input: ResetOwnerPasswordInput): Promise<RecoveryCodeResult> {
    const now = this.now();
    const nowIso = now.toISOString();
    const owner = this.getOwner();
    if (!owner || !owner.recovery_code_hash) {
      throw new AppError('INVALID_CREDENTIALS', 'The recovery code is not valid.');
    }

    const valid = await this.hasher.verify(
      owner.recovery_code_hash,
      normalizeRecoveryCode(input.recoveryCode),
    );
    if (!valid) {
      writeAudit(this.db, nowIso, owner.id, 'auth.password_reset_failed', {});
      throw new AppError('INVALID_CREDENTIALS', 'The recovery code is not valid.');
    }

    const newRecoveryCode = generateRecoveryCode();
    const [newPasswordHash, newRecoveryHash] = await Promise.all([
      this.hasher.hash(input.newPassword),
      this.hasher.hash(normalizeRecoveryCode(newRecoveryCode)),
    ]);

    this.db
      .prepare(
        `UPDATE users
         SET password_hash = ?, recovery_code_hash = ?, failed_attempts = 0,
             locked_until = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(newPasswordHash, newRecoveryHash, nowIso, owner.id);
    if (this.current?.userId === owner.id) {
      this.endCurrentSession('password_reset');
    }
    writeAudit(this.db, nowIso, owner.id, 'auth.password_reset', {});
    return { recoveryCode: newRecoveryCode };
  }

  getAutoLockMinutes(): number {
    const row = this.db
      .prepare('SELECT auto_lock_minutes FROM shop_settings WHERE id = 1')
      .get() as { auto_lock_minutes: number } | undefined;
    return row?.auto_lock_minutes ?? MIN_AUTO_LOCK_MINUTES;
  }

  lockIfIdle(idleSeconds: number): boolean {
    if (!this.current || this.current.locked) {
      return false;
    }
    if (idleSeconds >= this.getAutoLockMinutes() * 60) {
      this.lock();
      return true;
    }
    return false;
  }
}
