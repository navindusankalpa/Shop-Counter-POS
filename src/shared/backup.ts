import { z } from 'zod';

/** none: no passphrase set yet. locked: encrypted backups exist but this PC has no key. ready: backups can be made. */
export type BackupEncryption = 'none' | 'ready' | 'locked';

const PASSPHRASE_MIN = 12;

export const passphraseSchema = z
  .string()
  .min(PASSPHRASE_MIN, `The backup passphrase must be at least ${PASSPHRASE_MIN} characters.`)
  .max(200, 'The backup passphrase is too long.');

export const setBackupPassphraseSchema = z
  .object({
    ownerPassword: z.string().min(1, 'Enter the Owner password.').max(200),
    passphrase: passphraseSchema,
  })
  .strict();
export type SetBackupPassphraseInput = z.infer<typeof setBackupPassphraseSchema>;

export const unlockBackupsSchema = z
  .object({
    passphrase: z.string().min(1, 'Enter the backup passphrase.').max(200),
  })
  .strict();
export type UnlockBackupsInput = z.infer<typeof unlockBackupsSchema>;

/** The file to restore is the one the Owner chose in the file dialog. The renderer never sends a path. */
export const restoreBackupSchema = z
  .object({
    password: z.string().min(1, 'Enter the Owner password.').max(200),
    passphrase: z.string().min(1, 'Enter the backup passphrase.').max(200),
  })
  .strict();
export type RestoreBackupInput = z.infer<typeof restoreBackupSchema>;

/** Folders come from the folder dialog too: 'use-chosen' uses the last chosen folder. */
export const setSecondaryFolderSchema = z
  .object({
    action: z.enum(['use-chosen', 'remove']),
  })
  .strict();
export type SetSecondaryFolderInput = z.infer<typeof setSecondaryFolderSchema>;

export interface ChosenBackupFile {
  readonly cancelled: boolean;
  readonly path: string | null;
}

export interface RestoreStarted {
  readonly restarting: true;
  readonly backupName: string;
  readonly safetyBackupName: string;
}

export interface BackupRun {
  readonly primaryPath: string;
  readonly secondaryPath: string | null;
  readonly warning: string | null;
}

export interface BackupStatus {
  readonly primaryDir: string;
  readonly secondaryDir: string | null;
  readonly secondaryAvailable: boolean;
  readonly lastGoodBackupAt: string | null;
  readonly backupOld: boolean;
  readonly encryption: BackupEncryption;
  readonly warnings: readonly string[];
}
