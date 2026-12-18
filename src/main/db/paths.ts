import os from 'node:os';
import path from 'node:path';

export function resolveDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
): string {
  const override = env.SHOPCOUNTER_DATA_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim();
    const base = localAppData || path.win32.join(homeDir, 'AppData', 'Local');
    return path.win32.join(base, 'ShopCounterPOS', 'data');
  }

  return path.join(homeDir, '.local', 'share', 'ShopCounterPOS', 'data');
}

export function resolveDatabasePath(dataDir: string): string {
  return path.join(dataDir, 'shop.db');
}

export function resolveBackupsDir(dataDir: string): string {
  return path.join(dataDir, '..', 'backups');
}
