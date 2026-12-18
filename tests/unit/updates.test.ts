import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { UpdateService, type UpdaterPort, type PolicySource } from '../../src/main/services/updateService';
import { compareVersions, parsePolicy, POLICY_URL } from '../../src/shared/update';
import type { Principal } from '../../src/shared/auth';
import type { Permission } from '../../src/shared/permissions';
import { createTestDatabase, expectAppError } from './testSupport';

const openDbs: Database.Database[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close();
  }
});

function principal(id: number, role: Principal['role'], permissions: Permission[] = []): Principal {
  return { id, name: role, username: role, role, permissions: new Set(permissions), discountLimitPercent: null };
}

const OWNER = principal(1, 'owner');
const ADMIN = principal(2, 'admin', ['users.manage']);

class FakeUpdater implements UpdaterPort {
  available: string | null = null;
  checkError: Error | null = null;
  downloadError: Error | null = null;
  installError: Error | null = null;
  downloads = 0;
  installs = 0;
  checks = 0;

  async checkForUpdates(): Promise<{ version: string } | null> {
    this.checks += 1;
    if (this.checkError) {
      throw this.checkError;
    }
    return this.available === null ? null : { version: this.available };
  }

  async downloadUpdate(): Promise<void> {
    if (this.downloadError) {
      throw this.downloadError;
    }
    this.downloads += 1;
  }

  installAndRestart(): void {
    if (this.installError) {
      throw this.installError;
    }
    this.installs += 1;
  }
}

class FakePolicy implements PolicySource {
  body: unknown = null;
  error: Error | null = null;

  async fetchPolicy(): Promise<unknown> {
    if (this.error) {
      throw this.error;
    }
    return this.body;
  }
}

function createWorld(currentVersion = '1.0.0', enabled = true) {
  const db = createTestDatabase();
  openDbs.push(db);
  db.prepare(
    `INSERT INTO users
      (id, name, username, role, password_hash, pin_hash, recovery_code_hash, active, created_at, updated_at)
     VALUES (1, 'Nimal Perera', 'nimal', 'owner', 'hash', 'hash', 'recovery', 1, ?, ?)`,
  ).run('2026-12-16T03:00:00.000Z', '2026-12-16T03:00:00.000Z');
  const updater = new FakeUpdater();
  const policy = new FakePolicy();
  let openBill = false;
  const service = new UpdateService(db, {
    currentVersion,
    enabled,
    updater,
    policy,
    hasOpenBill: () => openBill,
    now: () => new Date('2026-12-16T03:00:00.000Z'),
  });
  return {
    db,
    service,
    updater,
    policy,
    setOpenBill(value: boolean) {
      openBill = value;
    },
  };
}

describe('version rules', () => {
  it('compares plain x.y.z versions numerically', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.2.0', '1.2.0')).toBe(0);
    expect(compareVersions('0.9.1', '1.0.0')).toBeLessThan(0);
  });

  it('accepts a policy file with a valid minimumSafeVersion and rejects anything else', () => {
    expect(parsePolicy({ minimumSafeVersion: '1.2.0' })).toEqual({ minimumSafeVersion: '1.2.0' });
    expect(parsePolicy({ minimumSafeVersion: '1.2' })).toBeNull();
    expect(parsePolicy({ minimumSafeVersion: 12 })).toBeNull();
    expect(parsePolicy('not json object')).toBeNull();
    expect(parsePolicy({})).toBeNull();
  });

  it('reads the policy from the latest release', () => {
    expect(POLICY_URL).toBe(
      'https://github.com/navindusankalpa/Shop-Counter-POS/releases/latest/download/policy.json',
    );
  });
});

describe('normal updates', () => {
  it('finds and downloads a normal update in the background, without installing it', async () => {
    const { service, updater, policy } = createWorld();
    policy.body = { minimumSafeVersion: '0.9.0' };
    updater.available = '1.1.0';
    const status = await service.check();
    expect(status).toMatchObject({ state: 'ready', availableVersion: '1.1.0', security: false, canSkip: true });
    expect(updater.downloads).toBe(1);
    expect(updater.installs).toBe(0);
  });

  it('lets the Owner skip a normal update, and hides it on the next check', async () => {
    const { service, updater, policy } = createWorld();
    policy.body = { minimumSafeVersion: '0.9.0' };
    updater.available = '1.1.0';
    await service.check();
    service.choose(OWNER, 'skip');
    const again = await service.check();
    expect(again.skippedVersion).toBe('1.1.0');
    expect(again.availableVersion).toBeNull();
  });

  it('installs a chosen normal update at day close only, and only once', async () => {
    const { service, updater, policy } = createWorld();
    policy.body = { minimumSafeVersion: '0.9.0' };
    updater.available = '1.1.0';
    await service.check();
    service.choose(OWNER, 'install-at-day-close');
    expect(updater.installs).toBe(0);
    expect(service.onDayClosed()).toBe(true);
    expect(service.onDayClosed()).toBe(false);
    expect(updater.installs).toBe(1);
  });

  it('does not install a normal update that the Owner has not chosen to install', async () => {
    const { service, updater, policy } = createWorld();
    policy.body = { minimumSafeVersion: '0.9.0' };
    updater.available = '1.1.0';
    await service.check();
    expect(service.onDayClosed()).toBe(false);
    expect(updater.installs).toBe(0);
  });

  it('only lets the Owner choose what happens to an update', async () => {
    const { service, updater, policy } = createWorld();
    policy.body = { minimumSafeVersion: '0.9.0' };
    updater.available = '1.1.0';
    await service.check();
    await expectAppError(() => service.choose(ADMIN, 'install-at-day-close'), 'FORBIDDEN');
  });
});

describe('security updates', () => {
  it('treats an installed version below minimumSafeVersion as a security update that cannot be skipped', async () => {
    const { service, updater, policy } = createWorld('1.0.0');
    policy.body = { minimumSafeVersion: '1.2.0' };
    updater.available = '1.2.0';
    const status = await service.check();
    expect(status).toMatchObject({ security: true, canSkip: false, minimumSafeVersion: '1.2.0' });
    await expectAppError(() => service.choose(OWNER, 'skip'), 'CONFLICT');
  });

  it('installs a security update at day close without a choice from the Owner', async () => {
    const { service, updater, policy } = createWorld('1.0.0');
    policy.body = { minimumSafeVersion: '1.2.0' };
    updater.available = '1.2.0';
    await service.check();
    expect(updater.installs).toBe(0);
    expect(service.onDayClosed()).toBe(true);
    expect(updater.installs).toBe(1);
  });

  it('remembers a pending security requirement while offline', async () => {
    const { service, updater, policy } = createWorld('1.0.0');
    policy.body = { minimumSafeVersion: '1.2.0' };
    updater.available = '1.2.0';
    await service.check();

    policy.error = new Error('offline');
    updater.checkError = new Error('offline');
    const offline = await service.check();
    expect(offline).toMatchObject({ state: 'offline', security: true, minimumSafeVersion: '1.2.0' });
  });

  it('clears the security requirement once the installed version is safe', async () => {
    const { service, policy } = createWorld('1.2.0');
    policy.body = { minimumSafeVersion: '1.2.0' };
    const status = await service.check();
    expect(status.security).toBe(false);
  });
});

describe('safety rules', () => {
  it('never installs while a bill is open, and keeps the update for later', async () => {
    const { service, updater, policy, setOpenBill } = createWorld();
    policy.body = { minimumSafeVersion: '0.9.0' };
    updater.available = '1.1.0';
    await service.check();
    service.choose(OWNER, 'install-at-day-close');
    setOpenBill(true);
    expect(service.onDayClosed()).toBe(false);
    expect(updater.installs).toBe(0);
    setOpenBill(false);
    expect(service.onDayClosed()).toBe(true);
  });

  it('does not start a second download while a check is already running', async () => {
    const { service, updater, policy } = createWorld();
    policy.body = { minimumSafeVersion: '0.9.0' };
    updater.available = '1.1.0';
    await Promise.all([service.check(), service.check()]);
    expect(updater.downloads).toBe(1);
  });

  it('keeps the current version and retries later when the download fails', async () => {
    const { service, updater, policy } = createWorld();
    policy.body = { minimumSafeVersion: '0.9.0' };
    updater.available = '1.1.0';
    updater.downloadError = new Error('network dropped');
    const failed = await service.check();
    expect(failed).toMatchObject({ state: 'error', availableVersion: '1.1.0' });
    expect(updater.installs).toBe(0);

    updater.downloadError = null;
    const retried = await service.check();
    expect(retried.state).toBe('ready');
  });

  it('keeps the current version when the install step fails', async () => {
    const { service, updater, policy } = createWorld();
    policy.body = { minimumSafeVersion: '0.9.0' };
    updater.available = '1.1.0';
    await service.check();
    service.choose(OWNER, 'install-at-day-close');
    updater.installError = new Error('backup failed');
    expect(service.onDayClosed()).toBe(false);
    expect(service.status().state).toBe('error');
  });

  it('ignores an invalid policy file and treats the update as normal', async () => {
    const { service, updater, policy } = createWorld();
    policy.body = { minimumSafeVersion: 'soon' };
    updater.available = '1.1.0';
    const status = await service.check();
    expect(status).toMatchObject({ security: false, minimumSafeVersion: null, canSkip: true });
  });

  it('on startup, installs a pending security update before sign-in, but not a normal one', async () => {
    const normal = createWorld('1.0.0');
    normal.policy.body = { minimumSafeVersion: '0.9.0' };
    normal.updater.available = '1.1.0';
    expect(await normal.service.onStartup()).toBe('none');
    expect(normal.updater.installs).toBe(0);

    const security = createWorld('1.0.0');
    security.policy.body = { minimumSafeVersion: '1.2.0' };
    security.updater.available = '1.2.0';
    expect(await security.service.onStartup()).toBe('installing');
    expect(security.updater.installs).toBe(1);
  });

  it('reports a pending security update at startup only when one was stored by an earlier check', async () => {
    const { service, policy, updater } = createWorld('1.0.0');
    expect(service.hasPendingSecurity()).toBe(false);
    policy.body = { minimumSafeVersion: '1.2.0' };
    updater.available = '1.2.0';
    await service.check();
    expect(service.hasPendingSecurity()).toBe(true);
  });

  it('on startup, a pending security update waits while offline and is remembered', async () => {
    const { service, updater, policy } = createWorld('1.0.0');
    policy.body = { minimumSafeVersion: '1.2.0' };
    updater.available = '1.2.0';
    await service.check();
    policy.error = new Error('offline');
    updater.checkError = new Error('offline');
    expect(await service.onStartup()).toBe('offline');
    expect(updater.installs).toBe(0);
    expect(service.status().security).toBe(true);
  });
});

describe('when the app is not installed', () => {
  it('does not contact the update server, and says why', async () => {
    const { service, updater, policy } = createWorld('1.0.0', false);
    policy.body = { minimumSafeVersion: '1.2.0' };
    updater.available = '1.2.0';
    const status = await service.check();
    expect(status.state).toBe('idle');
    expect(status.message).toBe('Updates are checked only in the installed version of the app.');
    expect(await service.onStartup()).toBe('none');
    expect(updater.checks).toBe(0);
    expect(updater.downloads).toBe(0);
  });
});
