import { afterEach, describe, expect, it } from 'vitest';
import { AuthService } from '../../src/main/services/authService';
import { UserService } from '../../src/main/services/userService';
import type { Principal } from '../../src/shared/auth';
import type { Permission } from '../../src/shared/permissions';
import { PERMISSION_KEYS } from '../../src/shared/permissions';
import {
  ADMIN_DEFAULT_PERMISSIONS,
  USER_DEFAULT_PERMISSIONS,
  type CreateUserInput,
} from '../../src/shared/users';
import {
  createTestDatabase,
  createTestHasher,
  expectAppError,
  ownerInput,
  TEST_OWNER_PASSWORD,
} from './testSupport';

type TestDb = ReturnType<typeof createTestDatabase>;
const openDbs: TestDb[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close();
  }
});

const ADMIN_PASSWORD = 'admin password 1';
const USER_PASSWORD = 'user password 1';

async function createWorld() {
  const db = createTestDatabase();
  openDbs.push(db);
  const hasher = createTestHasher();
  let current = new Date('2026-12-16T10:00:00.000Z');
  const now = (): Date => new Date(current);
  const auth = new AuthService(db, { now, hasher });
  const users = new UserService(db, { now, hasher });
  await auth.setupOwner(ownerInput());
  await auth.signIn({ username: 'nimal', password: TEST_OWNER_PASSWORD });
  const owner = auth.getPrincipal();
  if (!owner) {
    throw new Error('Expected owner principal');
  }
  return {
    db,
    auth,
    users,
    owner,
    advanceMs(ms: number) {
      current = new Date(current.getTime() + ms);
    },
    nowIso() {
      return current.toISOString();
    },
  };
}

async function signInAs(
  auth: AuthService,
  username: string,
  password: string,
): Promise<Principal> {
  const state = await auth.signIn({ username, password });
  expect(state.status).toBe('signed-in');
  const principal = auth.getPrincipal();
  if (!principal) {
    throw new Error(`Expected principal for ${username}`);
  }
  return principal;
}

function userInput(overrides: Partial<CreateUserInput> = {}): CreateUserInput {
  return {
    name: 'Kamala Silva',
    username: 'kamala',
    password: USER_PASSWORD,
    pin: '135790',
    role: 'user',
    ...overrides,
  };
}

async function createAdmin(
  world: Awaited<ReturnType<typeof createWorld>>,
  overrides: Partial<CreateUserInput> = {},
) {
  return world.users.create(world.owner, {
    name: 'Admin One',
    username: 'admin1',
    password: ADMIN_PASSWORD,
    pin: '111111',
    role: 'admin',
    ...overrides,
  });
}

describe('user defaults and visibility', () => {
  it('applies the documented Admin and User defaults', async () => {
    const world = await createWorld();
    const admin = await createAdmin(world);
    expect(admin.permissions).toEqual([...ADMIN_DEFAULT_PERMISSIONS]);
    expect(admin.permissions).toContain('users.manage');
    expect(admin.permissions).not.toContain('cost.view');
    expect(admin.discountLimitPercent).toBe(100);

    const user = await world.users.create(world.owner, userInput());
    expect(user.permissions).toEqual([...USER_DEFAULT_PERMISSIONS]);
    expect(user.permissions).not.toContain('users.manage');
    expect(user.permissions).not.toContain('sales.cancel');
    expect(user.discountLimitPercent).toBe(5);
  });

  it('shows Owner all staff, Admin only Users, and Users nobody', async () => {
    const world = await createWorld();
    await createAdmin(world);
    await world.users.create(world.owner, userInput());
    const admin = await signInAs(world.auth, 'admin1', ADMIN_PASSWORD);
    const user = await signInAs(world.auth, 'kamala', USER_PASSWORD);

    expect(world.users.list(world.owner).map((item) => item.username)).toEqual(['admin1', 'kamala']);
    expect(world.users.list(admin).map((item) => item.username)).toEqual(['kamala']);
    expect(world.users.list(user)).toEqual([]);
  });

  it('refuses duplicate usernames regardless of case', async () => {
    const world = await createWorld();
    await world.users.create(world.owner, userInput({ username: 'Kasun' }));
    await expectAppError(
      world.users.create(world.owner, userInput({ username: 'KASUN', name: 'Kasun Two' })),
      'CONFLICT',
    );
  });
});

describe('rank rules', () => {
  it('lets Owner create Admins and Users, Admin create Users, and nobody else', async () => {
    const world = await createWorld();
    await createAdmin(world);
    const admin = await signInAs(world.auth, 'admin1', ADMIN_PASSWORD);
    await world.users.create(world.owner, userInput());
    const user = await signInAs(world.auth, 'kamala', USER_PASSWORD);

    const byAdmin = await world.users.create(admin, userInput({ username: 'kamala2', name: 'Kamala Two' }));
    expect(byAdmin.role).toBe('user');
    expect(byAdmin.permissions).toEqual([...USER_DEFAULT_PERMISSIONS]);

    await expectAppError(
      world.users.create(admin, userInput({ username: 'admin2', role: 'admin' })),
      'FORBIDDEN',
    );

    // Even a tampered User account holding every permission cannot manage users.
    const forgedUser: Principal = {
      ...user,
      permissions: new Set<Permission>(PERMISSION_KEYS),
      discountLimitPercent: 100,
    };
    await expectAppError(world.users.create(forgedUser, userInput({ username: 'user2' })), 'FORBIDDEN');
    await expectAppError(
      () => world.users.update(forgedUser, { userId: user.id, name: 'Renamed' }),
      'FORBIDDEN',
    );

    await expectAppError(
      world.users.create(world.owner, {
        ...userInput({ username: 'owner2' }),
        role: 'owner' as unknown as CreateUserInput['role'],
      }),
      'FORBIDDEN',
    );
  });

  it('only lets a person manage lower ranks and never the Owner account', async () => {
    const world = await createWorld();
    const adminOne = await createAdmin(world);
    await createAdmin(world, { username: 'admin2', name: 'Admin Two' });
    await world.users.create(world.owner, userInput());
    const admin = await signInAs(world.auth, 'admin1', ADMIN_PASSWORD);
    const user = await signInAs(world.auth, 'kamala', USER_PASSWORD);

    // Admin can update a User but not another Admin.
    const renamed = world.users.update(admin, { userId: user.id, name: 'Kamala Perera' });
    expect(renamed.name).toBe('Kamala Perera');
    await expectAppError(
      () => world.users.update(admin, { userId: adminOne.id, name: 'Hacked' }),
      'FORBIDDEN',
    );

    // The Owner account is off limits even to the Owner through user management.
    await expectAppError(
      () => world.users.update(world.owner, { userId: world.owner.id, name: 'Someone Else' }),
      'FORBIDDEN',
    );
    // User ranks cannot manage anyone.
    await expectAppError(
      () => world.users.update(user, { userId: user.id, name: 'Self Edit' }),
      'FORBIDDEN',
    );
    await expectAppError(
      () => world.users.update(world.owner, { userId: 9999, name: 'Ghost' }),
      'NOT_FOUND',
    );
  });
});

describe('granting permissions and discount limits', () => {
  it('grants only permissions the actor holds and caps discount limits', async () => {
    const world = await createWorld();
    const adminAccount = await createAdmin(world);
    let admin = await signInAs(world.auth, 'admin1', ADMIN_PASSWORD);

    await world.users.create(admin, userInput());
    await expectAppError(
      world.users.create(admin, userInput({ username: 'costly', permissions: ['sales.create', 'cost.view'] })),
      'FORBIDDEN',
    );

    // Lower the Admin's own discount limit to 20%.
    world.users.update(world.owner, { userId: adminAccount.id, discountLimitPercent: 20 });
    admin = await signInAs(world.auth, 'admin1', ADMIN_PASSWORD);
    expect(admin.discountLimitPercent).toBe(20);

    await expectAppError(
      world.users.create(
        admin,
        userInput({ username: 'generous', discountLimitPercent: 25 }),
      ),
      'FORBIDDEN',
    );
    const capped = await world.users.create(
      admin,
      userInput({ username: 'capped', discountLimitPercent: 20 }),
    );
    expect(capped.discountLimitPercent).toBe(20);

    // Default discount above the actor's own limit is refused too.
    world.users.update(world.owner, { userId: adminAccount.id, discountLimitPercent: 2 });
    admin = await signInAs(world.auth, 'admin1', ADMIN_PASSWORD);
    await expectAppError(
      world.users.create(admin, userInput({ username: 'defaults' })),
      'FORBIDDEN',
    );

    // Owner can grant cost.view and any limit.
    world.users.update(world.owner, {
      userId: adminAccount.id,
      permissions: [...ADMIN_DEFAULT_PERMISSIONS, 'cost.view'],
      discountLimitPercent: 100,
    });
    admin = await signInAs(world.auth, 'admin1', ADMIN_PASSWORD);
    const costly = await world.users.create(
      admin,
      userInput({ username: 'costly', permissions: ['sales.create', 'cost.view'] }),
    );
    expect(costly.permissions).toEqual(['sales.create', 'cost.view']);

    const generous = await world.users.create(
      world.owner,
      userInput({ username: 'generous', discountLimitPercent: 100 }),
    );
    expect(generous.discountLimitPercent).toBe(100);
  });

  it('does not apply the discount ceiling when the discount itself is unchanged', async () => {
    const world = await createWorld();
    // Owner creates a User with a 50% limit, above the Admin's own 20% limit.
    await world.users.create(
      world.owner,
      userInput({ username: 'senior', discountLimitPercent: 50 }),
    );
    const senior = world.users
      .list(world.owner)
      .find((item) => item.username === 'senior');
    if (!senior) {
      throw new Error('Expected user');
    }
    const adminAccount = await createAdmin(world);
    world.users.update(world.owner, { userId: adminAccount.id, discountLimitPercent: 20 });
    const admin = await signInAs(world.auth, 'admin1', ADMIN_PASSWORD);

    // Admin may change another permission while keeping the existing 50% discount.
    const updated = world.users.update(admin, {
      userId: senior.id,
      permissions: [...USER_DEFAULT_PERMISSIONS, 'inventory.view'],
    });
    expect(updated.permissions).toContain('inventory.view');
    expect(updated.discountLimitPercent).toBe(50);

    // Raising it above the Admin's limit is refused.
    await expectAppError(
      () => world.users.update(admin, { userId: senior.id, discountLimitPercent: 21 }),
      'FORBIDDEN',
    );

    // Removing sales.discount clears the discount limit.
    const withoutDiscount = world.users.update(admin, {
      userId: senior.id,
      permissions: ['sales.create'],
    });
    expect(withoutDiscount.permissions).toEqual(['sales.create']);
    expect(withoutDiscount.discountLimitPercent).toBeNull();
  });

  it('never grants users.manage to a User', async () => {
    const world = await createWorld();
    await expectAppError(
      world.users.create(world.owner, userInput({ permissions: ['sales.create', 'users.manage'] })),
      'FORBIDDEN',
    );
    const user = await world.users.create(world.owner, userInput());
    await expectAppError(
      () =>
        world.users.update(world.owner, {
          userId: user.id,
          permissions: [...USER_DEFAULT_PERMISSIONS, 'users.manage'],
        }),
      'FORBIDDEN',
    );

    const admin = await createAdmin(world);
    expect(admin.permissions).toContain('users.manage');
    const adminPrincipal = await signInAs(world.auth, 'admin1', ADMIN_PASSWORD);
    await expectAppError(
      () =>
        world.users.update(adminPrincipal, {
          userId: user.id,
          permissions: [...USER_DEFAULT_PERMISSIONS, 'users.manage'],
        }),
      'FORBIDDEN',
    );
  });
});

describe('permission removal from an Admin', () => {
  it('leaves Users untouched until an Owner or permitted Admin changes them', async () => {
    const world = await createWorld();
    const adminAccount = await createAdmin(world);
    const cashier = await world.users.create(
      world.owner,
      userInput({ permissions: ['sales.create', 'sales.cancel', 'day.manage'] }),
    );
    await signInAs(world.auth, 'admin1', ADMIN_PASSWORD);

    world.users.update(world.owner, {
      userId: adminAccount.id,
      permissions: ADMIN_DEFAULT_PERMISSIONS.filter((key) => key !== 'sales.cancel'),
    });
    const admin = await signInAs(world.auth, 'admin1', ADMIN_PASSWORD);
    expect(admin.permissions.has('sales.cancel')).toBe(false);
    expect(admin.permissions.has('users.manage')).toBe(true);

    const cashierStill = world.users.list(world.owner).find((item) => item.id === cashier.id);
    expect(cashierStill?.permissions).toContain('sales.cancel');

    // The Admin can still edit the User without touching the removed permission.
    const renamed = world.users.update(admin, { userId: cashier.id, name: 'Kamala S.' });
    expect(renamed.permissions).toContain('sales.cancel');

    // The Admin cannot remove or add sales.cancel because they no longer hold it.
    await expectAppError(
      () =>
        world.users.update(admin, {
          userId: cashier.id,
          permissions: ['sales.create', 'day.manage', 'inventory.view'],
        }),
      'FORBIDDEN',
    );
    await expectAppError(
      () =>
        world.users.update(admin, {
          userId: cashier.id,
          permissions: ['sales.create', 'day.manage'],
        }),
      'FORBIDDEN',
    );

    // Keeping sales.cancel while adding a permission the Admin holds is allowed.
    const extended = world.users.update(admin, {
      userId: cashier.id,
      permissions: ['sales.create', 'day.manage', 'sales.cancel', 'inventory.view'],
    });
    expect(extended.permissions).toEqual(
      expect.arrayContaining(['sales.cancel', 'inventory.view']),
    );

    // The Owner can remove sales.cancel.
    const removed = world.users.update(world.owner, {
      userId: cashier.id,
      permissions: ['sales.create', 'day.manage'],
    });
    expect(removed.permissions).not.toContain('sales.cancel');
  });
});

describe('disabling accounts and audit trail', () => {
  it('disables accounts without deleting them and never disables the Owner', async () => {
    const world = await createWorld();
    const account = await world.users.create(world.owner, userInput());
    await signInAs(world.auth, 'kamala', USER_PASSWORD);

    const disabled = world.users.update(world.owner, { userId: account.id, active: false });
    expect(disabled.active).toBe(false);
    expect(world.auth.getState().status).toBe('signed-out');

    const row = world.db.prepare('SELECT active FROM users WHERE id = ?').get(account.id) as {
      active: number;
    };
    expect(row.active).toBe(0);
    expect(world.users.list(world.owner).find((item) => item.id === account.id)?.active).toBe(false);

    const session = world.db
      .prepare('SELECT ended_at, end_reason FROM sessions WHERE user_id = ? ORDER BY id DESC')
      .get(account.id) as { ended_at: string | null; end_reason: string | null };
    expect(session.ended_at).toBe(world.nowIso());
    expect(session.end_reason).toBe('account_disabled');

    await expectAppError(
      world.auth.signIn({ username: 'kamala', password: USER_PASSWORD }),
      'INVALID_CREDENTIALS',
    );

    const enabled = world.users.update(world.owner, { userId: account.id, active: true });
    expect(enabled.active).toBe(true);
    await signInAs(world.auth, 'kamala', USER_PASSWORD);

    await expectAppError(
      () => world.users.update(world.owner, { userId: world.owner.id, active: false }),
      'FORBIDDEN',
    );
    expect(
      (world.db.prepare("SELECT active FROM users WHERE role = 'owner'").get() as { active: number })
        .active,
    ).toBe(1);
  });

  it('records user changes in the read-only audit log without secrets', async () => {
    const world = await createWorld();
    const created = await world.users.create(world.owner, userInput());
    await world.users.update(world.owner, {
      userId: created.id,
      permissions: ['sales.create', 'day.manage'],
      active: false,
    });

    const rows = world.db
      .prepare('SELECT action, details FROM audit_log ORDER BY id')
      .all() as { action: string; details: string }[];
    const actions = rows.map((row) => row.action);
    expect(actions).toEqual(['auth.setup', 'auth.sign_in', 'user.created', 'user.updated']);

    const serialized = JSON.stringify(rows.map((row) => row.details));
    expect(serialized).not.toContain(USER_PASSWORD);
    expect(serialized).not.toContain('135790');
    expect(serialized).not.toContain('testhash:');
    expect(serialized).not.toContain('password');
    expect(serialized).not.toContain('pin');

    const updated = JSON.parse(rows[3]?.details ?? '{}') as Record<string, unknown>;
    expect(updated).toMatchObject({
      userId: created.id,
      active: false,
      permissions: ['sales.create', 'day.manage'],
    });
  });
});
