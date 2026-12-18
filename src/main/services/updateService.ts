import type Database from 'better-sqlite3';
import type { Principal } from '../../shared/auth';
import {
  compareVersions,
  isPlainVersion,
  parsePolicy,
  type UpdateChoice,
  type UpdateState,
  type UpdateStatus,
} from '../../shared/update';
import { AppError } from '../errors';
import { writeAudit } from './audit';

/** The part of electron-updater this service uses. Tests replace it with a fake. */
export interface UpdaterPort {
  checkForUpdates(): Promise<{ readonly version: string } | null>;
  downloadUpdate(): Promise<void>;
  /** Closes the database cleanly and restarts into the new version. */
  installAndRestart(): void;
}

export interface PolicySource {
  fetchPolicy(): Promise<unknown>;
}

export interface UpdateServiceOptions {
  readonly currentVersion: string;
  /** False when the app is not installed (for example during development): nothing is checked then. */
  readonly enabled?: boolean;
  readonly updater: UpdaterPort;
  readonly policy: PolicySource;
  readonly hasOpenBill: () => boolean;
  readonly now?: () => Date;
}

const KEY_MINIMUM = 'update.minimum_safe_version';
const KEY_SKIPPED = 'update.skipped_version';
const KEY_INSTALL = 'update.install_at_day_close';
const KEY_CHECKED = 'update.last_checked_at';

const NOT_INSTALLED = 'Updates are checked only in the installed version of the app.';
const OFFLINE_MESSAGE = 'Could not reach the update server. Shop Counter POS will try again.';
const DOWNLOAD_FAILED =
  'The update could not be downloaded. The current version keeps running and the download will be tried again later.';
const INSTALL_FAILED =
  'The update could not be installed. The current version keeps running and the install will be tried again later.';

/**
 * Update rules: nothing installs during work. A normal update installs at day close only if the Owner
 * chose that. A security update installs at day close, or at startup before sign-in. Nothing installs
 * while a bill is open. A failed download or install keeps the current version.
 */
export class UpdateService {
  private readonly db: Database.Database;
  private readonly options: UpdateServiceOptions;
  private readonly now: () => Date;
  private state: UpdateState = 'idle';
  private found: string | null = null;
  private message: string | null = null;

  constructor(db: Database.Database, options: UpdateServiceOptions) {
    this.db = db;
    this.options = options;
    this.now = options.now ?? (() => new Date());
  }

  status(): UpdateStatus {
    const minimum = this.stored(KEY_MINIMUM);
    const skipped = this.stored(KEY_SKIPPED);
    const security = this.isSecurity();
    const visible = this.found !== null && (security || this.found !== skipped) ? this.found : null;
    return {
      currentVersion: this.options.currentVersion,
      state: this.state,
      availableVersion: visible,
      security,
      minimumSafeVersion: minimum,
      skippedVersion: skipped,
      installAtDayClose: this.found !== null && this.stored(KEY_INSTALL) === this.found,
      canSkip: !security && this.found !== null,
      lastCheckedAt: this.stored(KEY_CHECKED),
      message: this.message,
    };
  }

  /** True when a retry is due: the network was down, or a download or install failed. */
  needsRetry(): boolean {
    return this.state === 'offline' || this.state === 'error';
  }

  async check(): Promise<UpdateStatus> {
    if (this.options.enabled === false) {
      this.state = 'idle';
      this.message = NOT_INSTALLED;
      return this.status();
    }
    if (this.state === 'checking' || this.state === 'downloading') {
      return this.status();
    }
    this.state = 'checking';
    this.message = null;

    try {
      const policy = parsePolicy(await this.options.policy.fetchPolicy());
      if (policy !== null) {
        this.store(KEY_MINIMUM, policy.minimumSafeVersion);
      }
    } catch {
      // The policy is read again on the next check. A security requirement already stored still applies.
    }

    let result: { readonly version: string } | null;
    try {
      result = await this.options.updater.checkForUpdates();
    } catch {
      this.state = 'offline';
      this.message = OFFLINE_MESSAGE;
      return this.status();
    }

    if (result === null || !isPlainVersion(result.version)) {
      this.found = null;
      this.state = 'up-to-date';
      this.store(KEY_CHECKED, this.now().toISOString());
      return this.status();
    }
    if (compareVersions(result.version, this.options.currentVersion) <= 0) {
      this.found = null;
      this.state = 'up-to-date';
      this.store(KEY_CHECKED, this.now().toISOString());
      return this.status();
    }

    this.found = result.version;
    if (!this.isSecurity() && this.stored(KEY_SKIPPED) === this.found) {
      this.state = 'up-to-date';
      return this.status();
    }

    this.state = 'downloading';
    try {
      await this.options.updater.downloadUpdate();
      this.state = 'ready';
      this.store(KEY_CHECKED, this.now().toISOString());
    } catch {
      this.state = 'error';
      this.message = DOWNLOAD_FAILED;
    }
    return this.status();
  }

  /** Owner only. Skipping applies to that version only, and is never allowed for a security update. */
  choose(actor: Principal, choice: UpdateChoice): UpdateStatus {
    if (actor.role !== 'owner') {
      throw new AppError('FORBIDDEN', 'Only the Owner can choose what happens to an update.');
    }
    if (this.found === null) {
      throw new AppError('NOT_FOUND', 'No update is waiting.');
    }
    if (choice === 'skip') {
      if (this.isSecurity()) {
        throw new AppError('CONFLICT', 'A security update cannot be skipped. It installs at day close.');
      }
      this.store(KEY_SKIPPED, this.found);
      this.remove(KEY_INSTALL);
    } else if (choice === 'install-at-day-close') {
      this.remove(KEY_SKIPPED);
      this.store(KEY_INSTALL, this.found);
    }
    writeAudit(this.db, this.now().toISOString(), actor.id, 'update.choice', {
      choice,
      version: this.found,
    });
    return this.status();
  }

  /** Called after a day closes. Returns true when the install was started. */
  onDayClosed(): boolean {
    if (this.found === null || this.state !== 'ready') {
      return false;
    }
    const chosen = this.stored(KEY_INSTALL) === this.found;
    if (!this.isSecurity() && !chosen) {
      return false;
    }
    if (this.options.hasOpenBill()) {
      return false;
    }
    return this.install();
  }

  /** Called at startup before sign-in. Installs a pending security update, and never a normal one. */
  async onStartup(): Promise<'none' | 'installing' | 'offline'> {
    const securityPending = this.isSecurity();
    const status = await this.check();
    if (status.state === 'offline') {
      return securityPending ? 'offline' : 'none';
    }
    if (this.state === 'ready' && this.isSecurity() && this.install()) {
      return 'installing';
    }
    return 'none';
  }

  /** True when the installed version is below the policy's minimum, from a stored policy. */
  hasPendingSecurity(): boolean {
    return this.isSecurity();
  }

  private install(): boolean {
    try {
      this.options.updater.installAndRestart();
      this.state = 'installing';
      this.remove(KEY_INSTALL);
      return true;
    } catch {
      this.state = 'error';
      this.message = INSTALL_FAILED;
      return false;
    }
  }

  private isSecurity(): boolean {
    const minimum = this.stored(KEY_MINIMUM);
    return minimum !== null && compareVersions(this.options.currentVersion, minimum) < 0;
  }

  private stored(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  private store(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  private remove(key: string): void {
    this.db.prepare('DELETE FROM app_meta WHERE key = ?').run(key);
  }
}
