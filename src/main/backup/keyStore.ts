import fs from 'node:fs';
import path from 'node:path';

export interface StoredKey {
  readonly salt: Buffer;
  readonly key: Buffer;
}

/**
 * Keeps the current backup key on this PC. The key is never stored in the backups folder.
 * prime() reads the saved key once at startup; load() then returns it synchronously.
 */
export interface BackupKeyStore {
  prime(): Promise<void>;
  load(): StoredKey | null;
  save(salt: Buffer, key: Buffer): Promise<void>;
}

/** Wraps and unwraps bytes with the operating system's protection (Windows DPAPI in production). */
export interface KeyProtector {
  available(): Promise<boolean>;
  wrap(plain: Buffer): Promise<Buffer>;
  unwrap(wrapped: Buffer): Promise<Buffer>;
}

interface KeyFile {
  readonly version: 1;
  readonly salt: string;
  readonly wrapped: string;
}

export function createFileKeyStore(filePath: string, protector: KeyProtector): BackupKeyStore {
  let cached: StoredKey | null = null;
  return {
    async prime(): Promise<void> {
      cached = null;
      if (!fs.existsSync(filePath)) {
        return;
      }
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as KeyFile;
        if (parsed.version !== 1) {
          return;
        }
        cached = {
          salt: Buffer.from(parsed.salt, 'base64'),
          key: await protector.unwrap(Buffer.from(parsed.wrapped, 'base64')),
        };
      } catch {
        // A key that cannot be read leaves backups locked until the passphrase unlocks them again.
        cached = null;
      }
    },
    load(): StoredKey | null {
      return cached;
    },
    async save(salt: Buffer, key: Buffer): Promise<void> {
      if (!(await protector.available())) {
        throw new Error('Windows protection for the backup key is not available on this PC.');
      }
      const file: KeyFile = {
        version: 1,
        salt: salt.toString('base64'),
        wrapped: (await protector.wrap(key)).toString('base64'),
      };
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const temp = `${filePath}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(file), { encoding: 'utf8' });
      fs.renameSync(temp, filePath);
      cached = { salt: Buffer.from(salt), key: Buffer.from(key) };
    },
  };
}
