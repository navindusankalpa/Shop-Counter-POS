import crypto from 'node:crypto';
import { AppError } from '../errors';

/** Encrypted backup files. The magic bytes tell this app's backups apart from any other file. */
export const BACKUP_EXTENSION = '.scpbk';
export const MIN_PASSPHRASE_LENGTH = 12;

const MAGIC = Buffer.from('SCPBKUP1', 'ascii');
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + SALT_BYTES;
const KEY_BYTES = 32;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/**
 * File layout: magic (9 bytes) | salt (16) | iv (12) | auth tag (16) | ciphertext.
 * AES-256-GCM. The magic and salt are authenticated, so changing them makes the file fail to open.
 */
export function newSalt(): Buffer {
  return crypto.randomBytes(SALT_BYTES);
}

/** Derives the 256-bit key from the passphrase with scrypt. The same passphrase and salt give the same key. */
export function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return crypto.scryptSync(passphrase.normalize('NFKC'), salt, KEY_BYTES, SCRYPT);
}

export function sealBackup(plain: Buffer, key: Buffer, salt: Buffer): Buffer {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const header = Buffer.concat([MAGIC, salt]);
  cipher.setAAD(header);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([header, iv, cipher.getAuthTag(), body]);
}

/** The salt a backup was sealed with, which tells the passphrase to derive the key from. */
export function backupSalt(sealed: Buffer): Buffer {
  if (sealed.length < HEADER_BYTES + IV_BYTES + TAG_BYTES || !sealed.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new AppError('INVALID_INPUT', 'That file is not a Shop Counter backup.');
  }
  return Buffer.from(sealed.subarray(MAGIC.length, HEADER_BYTES));
}

/** Opens a sealed backup. A wrong key and a changed file both fail the same way, on purpose. */
export function openBackup(sealed: Buffer, key: Buffer): Buffer {
  const salt = backupSalt(sealed);
  const header = Buffer.concat([MAGIC, salt]);
  const ivStart = HEADER_BYTES;
  const tagStart = ivStart + IV_BYTES;
  const bodyStart = tagStart + TAG_BYTES;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, sealed.subarray(ivStart, tagStart));
    decipher.setAAD(header);
    decipher.setAuthTag(sealed.subarray(tagStart, bodyStart));
    return Buffer.concat([decipher.update(sealed.subarray(bodyStart)), decipher.final()]);
  } catch {
    throw new AppError(
      'INVALID_CREDENTIALS',
      'The backup passphrase is not correct, or the backup file is damaged.',
    );
  }
}
