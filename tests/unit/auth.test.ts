import { afterEach, describe, expect, it } from 'vitest';
import { AuthService, failedAttemptDelaySeconds, normalizeRecoveryCode } from '../../src/main/services/authService';
import { argon2idHasher } from '../../src/main/services/hasher';
import { UserService } from '../../src/main/services/userService';
import { normalizeUsername } from '../../src/shared/auth';
import { PERMISSION_KEYS } from '../../src/shared/permissions';
import {
  createTestDatabase,
  createTestHasher,
  expectAppError,
  ownerInput,
  TEST_OWNER_PASSWORD,
  TEST_OWNER_PIN,
  TEST_SHOP,
} from './testSupport';

type TestDb = ReturnType<typeof createTestDatabase>;
const openDbs: TestDb[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close();
  }
});

function createWorld(hasher = createTestHasher()) {
  const db = createTestDatabase();
  openDbs.push(db);
  let current = new Date('2026-12-16T10:00:00.000Z');
  const now = (): Date => new Date(current);
  const auth = new AuthService(db, { now, hasher });
  const users = new UserService(db, { now, hasher });
  return {
    db,
    auth,
    users,
    advanceMs(ms: number) {
      current = new Date(current.getTime() + ms);
    },
    nowIso() {
      return current.toISOString();
    },
  };
}

describe('argon2id hasher', () => {
  it('hashes secrets with Argon2id and verifies them', async () => {
    const hash = await argon2idHasher.hash(TEST_OWNER_PASSWORD);
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(hash).not.toContain(TEST_OWNER_PASSWORD);
    expect(await argon2idHasher.verify(hash, TEST_OWNER_PASSWORD)).toBe(true);
    expect(await argon2idHasher.verify(hash, 'wrong password')).toBe(false);

    const second = await argon2idHasher.hash(TEST_OWNER_PASSWORD);
    expect(second).not.toBe(hash);
  });
});

describe('first-run setup', () => {
  it('reports setup required before an owner exists', () => {
    const { auth } = createWorld();
    expect(auth.getState()).toEqual({ setupRequired: true, status: 'signed-out', user: null });
    expect(auth.getPrincipal()).toBeNull();
  });

  it('creates the single Owner with Argon2id hashes, defaults and shop details', async () => {
    const { db, auth } = createWorld(argon2idHasher);

    const { recoveryCode } = await auth.setupOwner(ownerInput());
    expect(recoveryCode).toMatch(/^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){4}$/);

    const owner = db.prepare('SELECT * FROM users').get() as {
      id: number;
      name: string;
      username: string;
      role: string;
      password_hash: string;
      pin_hash: string;
      recovery_code_hash: string | null;
      active: number;
    };
    expect(owner).toMatchObject({
      name: 'Nimal Perera',
      username: 'nimal',
      role: 'owner',
      active: 1,
    });
    expect(owner.password_hash.startsWith('$argon2id$')).toBe(true);
    expect(owner.pin_hash.startsWith('$argon2id$')).toBe(true);
    expect(owner.recovery_code_hash?.startsWith('$argon2id$')).toBe(true);
    expect(owner.password_hash).not.toContain(TEST_OWNER_PASSWORD);
    expect(owner.pin_hash).not.toContain(TEST_OWNER_PIN);
    expect(owner.recovery_code_hash).not.toContain(recoveryCode);
    expect(await argon2idHasher.verify(owner.password_hash, TEST_OWNER_PASSWORD)).toBe(true);
    expect(await argon2idHasher.verify(owner.pin_hash, TEST_OWNER_PIN)).toBe(true);
    expect(
      await argon2idHasher.verify(
        owner.recovery_code_hash as string,
        normalizeRecoveryCode(recoveryCode),
      ),
    ).toBe(true);

    const permissions = db
      .prepare(
        'SELECT permission_key, discount_limit_percent FROM user_permissions WHERE user_id = ? ORDER BY permission_key',
      )
      .all(owner.id) as { permission_key: string; discount_limit_percent: number | null }[];
    expect(permissions.map((row) => row.permission_key).sort()).toEqual([...PERMISSION_KEYS].sort());
    expect(
      permissions.find((row) => row.permission_key === 'sales.discount')?.discount_limit_percent,
    ).toBe(100);
    expect(
      permissions
        .filter((row) => row.permission_key !== 'sales.discount')
        .every((row) => row.discount_limit_percent === null),
    ).toBe(true);

    const shop = db.prepare('SELECT * FROM shop_settings WHERE id = 1').get() as Record<
      string,
      unknown
    >;
    expect(shop).toMatchObject({
      shop_name: TEST_SHOP.shopName,
      address_line_1: TEST_SHOP.addressLines[0],
      address_line_2: TEST_SHOP.addressLines[1],
      address_line_3: '',
      telephone_1: TEST_SHOP.telephones[0],
      telephone_2: '',
      email_1: TEST_SHOP.emails[0],
      email_2: '',
      receipt_footer: TEST_SHOP.receiptFooter,
      vat_enabled: 0,
      vat_rate_bps: 1800,
      vat_price_mode: 'inclusive',
      vat_tin: '',
      vat_branch_code: '',
      auto_lock_minutes: 15,
    });

    const audit = db.prepare('SELECT * FROM audit_log').all() as {
      action: string;
      user_id: number;
      details: string;
    }[];
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'auth.setup', user_id: owner.id });

    expect(auth.getState()).toEqual({ setupRequired: false, status: 'signed-out', user: null });
    expect(auth.getPrincipal()).toBeNull();
  });

  it('normalises usernames and refuses a second setup', async () => {
    const { db, auth } = createWorld();
    await auth.setupOwner(ownerInput({ owner: { ...ownerInput().owner, username: '  Nimal  ' } }));
    const stored = db.prepare('SELECT username FROM users').get() as { username: string };
    expect(stored.username).toBe(normalizeUsername('  Nimal  '));

    await expectAppError(auth.setupOwner(ownerInput()), 'NOT_ALLOWED');
    const count = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
    expect(count.count).toBe(1);
  });
});

describe('sign-in and lockout', () => {
  it('signs the owner in, audits the session and signs out cleanly', async () => {
    const world = createWorld();
    const { db, auth } = world;
    await auth.setupOwner(ownerInput());

    const state = await auth.signIn({ username: 'NIMAL', password: TEST_OWNER_PASSWORD });
    expect(state.setupRequired).toBe(false);
    expect(state.status).toBe('signed-in');
    expect(state.user).toMatchObject({
      name: 'Nimal Perera',
      username: 'nimal',
      role: 'owner',
      discountLimitPercent: 100,
    });
    expect(state.user?.permissions).toEqual([...PERMISSION_KEYS]);

    const principal = auth.getPrincipal();
    expect(principal?.role).toBe('owner');
    expect(principal?.permissions.size).toBe(PERMISSION_KEYS.length);

    const session = db.prepare('SELECT * FROM sessions').get() as {
      user_id: number;
      signed_in_at: string;
      ended_at: string | null;
    };
    expect(session.user_id).toBe(principal?.id);
    expect(session.signed_in_at).toBe(world.nowIso());
    expect(session.ended_at).toBeNull();

    const signedOut = auth.signOut();
    expect(signedOut.status).toBe('signed-out');
    expect(auth.getPrincipal()).toBeNull();
    const ended = db.prepare('SELECT ended_at, end_reason FROM sessions WHERE id = 1').get() as {
      ended_at: string | null;
      end_reason: string | null;
    };
    expect(ended).toEqual({ ended_at: world.nowIso(), end_reason: 'signed_out' });

    const actions = (db.prepare('SELECT action FROM audit_log ORDER BY id').all() as {
      action: string;
    }[]).map((row) => row.action);
    expect(actions).toEqual(['auth.setup', 'auth.sign_in', 'auth.signed_out']);
  });

  it('refuses unknown usernames and wrong passwords, then delays after five failures', async () => {
    const world = createWorld();
    const { db, auth } = world;
    await auth.setupOwner(ownerInput());

    await expectAppError(
      auth.signIn({ username: 'nobody', password: 'whatever password' }),
      'INVALID_CREDENTIALS',
    );

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await expectAppError(
        auth.signIn({ username: 'nimal', password: 'wrong password' }),
        'INVALID_CREDENTIALS',
      );
      const row = db.prepare('SELECT failed_attempts, locked_until FROM users').get() as {
        failed_attempts: number;
        locked_until: string | null;
      };
      expect(row).toEqual({ failed_attempts: attempt, locked_until: null });
    }

    const fifth = await expectAppError(
      auth.signIn({ username: 'nimal', password: 'wrong password' }),
      'RATE_LIMITED',
    );
    expect(fifth.message).toContain('30 seconds');
    expect(failedAttemptDelaySeconds(5)).toBe(30);
    expect(failedAttemptDelaySeconds(6)).toBe(60);
    expect(failedAttemptDelaySeconds(7)).toBe(120);
    expect(failedAttemptDelaySeconds(10)).toBe(900);
    expect(failedAttemptDelaySeconds(11)).toBe(900);

    // Even the correct password is refused while the delay is active.
    await expectAppError(
      auth.signIn({ username: 'nimal', password: TEST_OWNER_PASSWORD }),
      'RATE_LIMITED',
    );

    world.advanceMs(30_000);
    const sixth = await expectAppError(
      auth.signIn({ username: 'nimal', password: 'wrong password' }),
      'RATE_LIMITED',
    );
    expect(sixth.message).toContain('60 seconds');

    world.advanceMs(60_000);
    const state = await auth.signIn({ username: 'nimal', password: TEST_OWNER_PASSWORD });
    expect(state.status).toBe('signed-in');
    const row = db.prepare('SELECT failed_attempts, locked_until FROM users').get() as {
      failed_attempts: number;
      locked_until: string | null;
    };
    expect(row).toEqual({ failed_attempts: 0, locked_until: null });

    const actions = (db.prepare('SELECT action FROM audit_log ORDER BY id').all() as {
      action: string;
    }[]).map((item) => item.action);
    // One unknown username plus five wrong passwords plus the sixth wrong password.
    expect(actions.filter((action) => action === 'auth.sign_in_failed')).toHaveLength(7);
    expect(actions).toContain('auth.sign_in');
  });

  it('refuses a disabled account until it is enabled again', async () => {
    const world = createWorld();
    const { db, auth, users } = world;
    await auth.setupOwner(ownerInput());
    await auth.signIn({ username: 'nimal', password: TEST_OWNER_PASSWORD });
    const ownerPrincipal = auth.getPrincipal();
    if (!ownerPrincipal) {
      throw new Error('Expected owner principal');
    }

    const cashier = await users.create(ownerPrincipal, {
      name: 'Kamala Silva',
      username: 'kamala',
      password: 'kamala password 1',
      pin: '135790',
      role: 'user',
    });

    const signedIn = await auth.signIn({ username: 'kamala', password: 'kamala password 1' });
    expect(signedIn.status).toBe('signed-in');

    // Disabling ends open sessions immediately.
    const disabled = users.update(ownerPrincipal, { userId: cashier.id, active: false });
    expect(disabled.active).toBe(false);
    expect(auth.getState().status).toBe('signed-out');
    const session = db
      .prepare('SELECT ended_at, end_reason FROM sessions WHERE user_id = ? ORDER BY id DESC')
      .get(cashier.id) as { ended_at: string | null; end_reason: string | null };
    expect(session.ended_at).toBe(world.nowIso());
    expect(session.end_reason).toBe('account_disabled');

    await expectAppError(
      auth.signIn({ username: 'kamala', password: 'kamala password 1' }),
      'INVALID_CREDENTIALS',
    );
    const failed = db
      .prepare("SELECT details FROM audit_log WHERE action = 'auth.sign_in_failed' ORDER BY id DESC")
      .get() as { details: string };
    expect(JSON.parse(failed.details)).toEqual({ reason: 'disabled' });

    users.update(ownerPrincipal, { userId: cashier.id, active: true });
    const enabled = await auth.signIn({ username: 'kamala', password: 'kamala password 1' });
    expect(enabled.status).toBe('signed-in');
    expect(enabled.user?.id).toBe(cashier.id);
  });
});

describe('lock and PIN unlock', () => {
  it('locks an existing session and unlocks it only with the correct PIN', async () => {
    const world = createWorld();
    const { db, auth } = world;
    await auth.setupOwner(ownerInput());
    await auth.signIn({ username: 'nimal', password: TEST_OWNER_PASSWORD });

    const locked = auth.lock();
    expect(locked.status).toBe('locked');
    expect(locked.user?.username).toBe('nimal');
    expect(auth.getPrincipal()).toBeNull();
    expect(auth.isLocked()).toBe(true);
    expect((db.prepare('SELECT locked_at FROM sessions WHERE id = 1').get() as {
      locked_at: string | null;
    }).locked_at).toBe(world.nowIso());

    await expectAppError(auth.unlock('000000'), 'INVALID_CREDENTIALS');
    expect(auth.getState().status).toBe('locked');

    const unlocked = await auth.unlock(TEST_OWNER_PIN);
    expect(unlocked.status).toBe('signed-in');
    expect(auth.getPrincipal()?.role).toBe('owner');
    expect(auth.isLocked()).toBe(false);
    expect((db.prepare('SELECT locked_at FROM sessions WHERE id = 1').get() as {
      locked_at: string | null;
    }).locked_at).toBeNull();

    const actions = (db.prepare('SELECT action FROM audit_log ORDER BY id').all() as {
      action: string;
    }[]).map((row) => row.action);
    expect(actions).toEqual([
      'auth.setup',
      'auth.sign_in',
      'auth.locked',
      'auth.unlock_failed',
      'auth.unlocked',
    ]);
  });

  it('does not unlock without a locked existing session', async () => {
    const { auth } = createWorld();
    await expectAppError(auth.unlock(TEST_OWNER_PIN), 'NOT_SIGNED_IN');
    await auth.setupOwner(ownerInput());
    await expectAppError(auth.unlock(TEST_OWNER_PIN), 'NOT_SIGNED_IN');
    await auth.signIn({ username: 'nimal', password: TEST_OWNER_PASSWORD });
    await expectAppError(auth.unlock(TEST_OWNER_PIN), 'NOT_SIGNED_IN');
    auth.signOut();
    await expectAppError(auth.unlock(TEST_OWNER_PIN), 'NOT_SIGNED_IN');
  });

  it('auto-locks after the idle timeout, keeping the session until unlocked', async () => {
    const { auth } = createWorld();
    expect(auth.lockIfIdle(900)).toBe(false);
    await auth.setupOwner(ownerInput());
    await auth.signIn({ username: 'nimal', password: TEST_OWNER_PASSWORD });

    expect(auth.lockIfIdle(899)).toBe(false);
    expect(auth.getState().status).toBe('signed-in');
    expect(auth.lockIfIdle(900)).toBe(true);
    expect(auth.getState()).toMatchObject({ status: 'locked', user: { username: 'nimal' } });
    expect(auth.lockIfIdle(900)).toBe(false);
  });

  it('refuses repeated wrong PINs with the same increasing delay', async () => {
    const world = createWorld();
    const { auth } = world;
    await auth.setupOwner(ownerInput());
    await auth.signIn({ username: 'nimal', password: TEST_OWNER_PASSWORD });
    auth.lock();

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await expectAppError(auth.unlock('000000'), 'INVALID_CREDENTIALS');
    }
    const fifth = await expectAppError(auth.unlock('000000'), 'RATE_LIMITED');
    expect(fifth.message).toContain('30 seconds');
    await expectAppError(auth.unlock(TEST_OWNER_PIN), 'RATE_LIMITED');
    world.advanceMs(30_000);
    expect((await auth.unlock(TEST_OWNER_PIN)).status).toBe('signed-in');
  });
});

describe('owner password recovery', () => {
  it('resets the password with the recovery code and issues a new one', async () => {
    const world = createWorld();
    const { db, auth } = world;
    const { recoveryCode } = await auth.setupOwner(ownerInput());
    await auth.signIn({ username: 'nimal', password: TEST_OWNER_PASSWORD });

    await expectAppError(
      auth.resetOwnerPassword({
        recoveryCode: 'AAAA-BBBB-CCCC-DDDD-EEEE',
        newPassword: 'new owner password 1',
      }),
      'INVALID_CREDENTIALS',
    );
    // The failed reset does not change the signed-in session or password.
    expect(auth.getState().status).toBe('signed-in');

    const typedCode = recoveryCode.toLowerCase().replace(/-/g, ' ');
    const reset = await auth.resetOwnerPassword({
      recoveryCode: typedCode,
      newPassword: 'new owner password 1',
    });
    expect(reset.recoveryCode).not.toBe(recoveryCode);
    expect(reset.recoveryCode).toMatch(/^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){4}$/);

    expect(auth.getState().status).toBe('signed-out');
    const session = db.prepare('SELECT ended_at, end_reason FROM sessions WHERE id = 1').get() as {
      ended_at: string | null;
      end_reason: string | null;
    };
    expect(session).toEqual({ ended_at: world.nowIso(), end_reason: 'password_reset' });

    await expectAppError(
      auth.signIn({ username: 'nimal', password: TEST_OWNER_PASSWORD }),
      'INVALID_CREDENTIALS',
    );
    expect(
      (await auth.signIn({ username: 'nimal', password: 'new owner password 1' })).status,
    ).toBe('signed-in');
    auth.signOut();

    // The old recovery code is spent; the new one works.
    await expectAppError(
      auth.resetOwnerPassword({
        recoveryCode,
        newPassword: 'another owner password 2',
      }),
      'INVALID_CREDENTIALS',
    );
    const secondReset = await auth.resetOwnerPassword({
      recoveryCode: reset.recoveryCode,
      newPassword: 'another owner password 2',
    });
    expect(secondReset.recoveryCode).not.toBe(reset.recoveryCode);
    expect(
      (await auth.signIn({ username: 'nimal', password: 'another owner password 2' })).status,
    ).toBe('signed-in');
  });

  it('refuses recovery when there is no owner', async () => {
    const { auth } = createWorld();
    await expectAppError(
      auth.resetOwnerPassword({
        recoveryCode: 'AAAA-BBBB-CCCC-DDDD-EEEE',
        newPassword: 'new owner password 1',
      }),
      'INVALID_CREDENTIALS',
    );
  });
});
