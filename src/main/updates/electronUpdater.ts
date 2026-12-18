import { autoUpdater } from 'electron-updater';
import type { PolicySource, UpdaterPort } from '../services/updateService';

const POLICY_TIMEOUT_MS = 15_000;

/**
 * electron-updater, set so that nothing installs by itself. Downloads start only when the update
 * service asks. The install runs prepareInstall first, which takes a pre-update backup.
 */
export function createElectronUpdaterPort(prepareInstall: () => void): UpdaterPort {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowDowngrade = false;
  return {
    async checkForUpdates() {
      const result = await autoUpdater.checkForUpdates();
      if (result === null || !result.isUpdateAvailable) {
        return null;
      }
      return { version: result.updateInfo.version };
    },
    async downloadUpdate() {
      await autoUpdater.downloadUpdate();
    },
    installAndRestart() {
      prepareInstall();
      autoUpdater.quitAndInstall(false, true);
    },
  };
}

/** Reads policy.json from the latest GitHub release. Any failure is reported to the caller. */
export function createHttpPolicySource(url: string): PolicySource {
  return {
    async fetchPolicy() {
      const response = await fetch(url, { signal: AbortSignal.timeout(POLICY_TIMEOUT_MS) });
      if (!response.ok) {
        throw new Error(`The policy file could not be read (HTTP ${response.status}).`);
      }
      return response.json() as Promise<unknown>;
    },
  };
}
