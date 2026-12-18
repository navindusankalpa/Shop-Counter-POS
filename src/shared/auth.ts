import { z } from 'zod';
import type { Permission } from './permissions';
import { shopDetailsSchema } from './shop';

export const ROLES = ['owner', 'admin', 'user'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

export const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,32}$/;
export const PIN_PATTERN = /^\d{6}$/;

export const usernameSchema = z
  .string()
  .trim()
  .regex(USERNAME_PATTERN, 'Username must be 3 to 32 letters, numbers, dots, dashes or underscores.');
export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters.')
  .max(200, 'Password is too long.');
export const pinSchema = z.string().regex(PIN_PATTERN, 'PIN must be exactly 6 digits.');

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

export interface Principal {
  readonly id: number;
  readonly name: string;
  readonly username: string;
  readonly role: Role;
  readonly permissions: ReadonlySet<Permission>;
  readonly discountLimitPercent: number | null;
}

export interface AuthUser {
  readonly id: number;
  readonly name: string;
  readonly username: string;
  readonly role: Role;
  readonly permissions: Permission[];
  readonly discountLimitPercent: number | null;
}

export interface DiscountApprover {
  readonly id: number;
  readonly name: string;
  readonly username: string;
  readonly discountLimitPercent: number;
}

export type SessionStatus = 'signed-out' | 'locked' | 'signed-in';

export interface AuthState {
  readonly setupRequired: boolean;
  readonly status: SessionStatus;
  readonly user: AuthUser | null;
}

export interface RecoveryCodeResult {
  readonly recoveryCode: string;
}

export const setupOwnerSchema = z
  .object({
    owner: z
      .object({
        name: z.string().trim().min(1, 'Owner name is required.').max(80, 'Name is too long.'),
        username: usernameSchema,
        password: passwordSchema,
        pin: pinSchema,
      })
      .strict(),
    shop: shopDetailsSchema,
  })
  .strict();

export type SetupOwnerInput = z.infer<typeof setupOwnerSchema>;

export const signInSchema = z
  .object({
    username: z.string().trim().min(1, 'Username is required.').max(32),
    password: z.string().min(1, 'Password is required.').max(200),
  })
  .strict();

export type SignInInput = z.infer<typeof signInSchema>;

export const unlockSchema = z.object({ pin: pinSchema }).strict();
export type UnlockInput = z.infer<typeof unlockSchema>;

export const resetOwnerPasswordSchema = z
  .object({
    recoveryCode: z.string().trim().min(1, 'Recovery code is required.').max(64),
    newPassword: passwordSchema,
  })
  .strict();

export type ResetOwnerPasswordInput = z.infer<typeof resetOwnerPasswordSchema>;
