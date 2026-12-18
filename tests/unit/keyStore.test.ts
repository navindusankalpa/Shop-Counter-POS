import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFileKeyStore, type KeyProtector } from '../../src/main/backup/keyStore';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shopcounter-keystore-'));
  tempDirs.push(dir);
  return path.join(dir, 'backup-key.json');
}

/** A reversible stand-in for Windows protection, so the test can see what reaches the disk. */
const protector: KeyProtector = {
  available: async () => true,
  wrap: async (plain) => Buffer.concat([Buffer.from('WRAP:'), plain]),
  unwrap: async (wrapped) => wrapped.subarray(5),
};

describe('backup key store', () => {
  it('keeps the key across restarts, and never writes it to disk in the open', async () => {
    const file = tempFile();
    const salt = Buffer.alloc(16, 7);
    const key = Buffer.alloc(32, 9);
    await createFileKeyStore(file, protector).save(salt, key);

    const onDisk = fs.readFileSync(file, 'utf8');
    expect(onDisk.includes(key.toString('base64'))).toBe(false);

    const restarted = createFileKeyStore(file, protector);
    expect(restarted.load()).toBeNull();
    await restarted.prime();
    expect(restarted.load()?.key.equals(key)).toBe(true);
    expect(restarted.load()?.salt.equals(salt)).toBe(true);
  });

  it('reads nothing when the file is damaged, instead of failing', async () => {
    const file = tempFile();
    fs.writeFileSync(file, 'not a key file');
    const store = createFileKeyStore(file, protector);
    await store.prime();
    expect(store.load()).toBeNull();
  });

  it('refuses to save when Windows protection is not available', async () => {
    const store = createFileKeyStore(tempFile(), { ...protector, available: async () => false });
    await expect(store.save(Buffer.alloc(16), Buffer.alloc(32))).rejects.toThrow();
    expect(store.load()).toBeNull();
  });
});
