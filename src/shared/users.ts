import { z } from 'zod';
import { passwordSchema, pinSchema, usernameSchema, type Role } from './auth';
import { PERMISSION_KEYS, type Permission } from './permissions';

export const ADMIN_DEFAULT_PERMISSIONS = [
  'sales.create',
  'sales.discount',
  'sales.cancel',
  'returns.accept',
  'day.manage',
  'inventory.view',
  'products.edit',
  'stock.receive',
  'stock.adjust',
  'dashboard.view',
  'reports.view',
  'users.manage',
  'settings.printer',
  'backup.create',
] as const satisfies readonly Permission[];

export const USER_DEFAULT_PERMISSIONS = [
  'sales.create',
  'sales.discount',
  'day.manage',
] as const satisfies readonly Permission[];

export const ROLE_DEFAULT_DISCOUNT_PERCENT: Readonly<Record<'admin' | 'user', number>> = {
  admin: 100,
  user: 5,
};

export function defaultPermissionsForRole(role: 'admin' | 'user'): Permission[] {
  return role === 'admin' ? [...ADMIN_DEFAULT_PERMISSIONS] : [...USER_DEFAULT_PERMISSIONS];
}

export const assignableRoleSchema = z.enum(['admin', 'user']);
export const permissionKeySchema = z.enum(PERMISSION_KEYS);
export const discountLimitSchema = z
  .number()
  .int('Discount limit must be a whole number.')
  .min(0, 'Discount limit cannot be negative.')
  .max(100, 'Discount limit cannot be more than 100%.');

export const createUserSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required.').max(80, 'Name is too long.'),
    username: usernameSchema,
    password: passwordSchema,
    pin: pinSchema,
    role: assignableRoleSchema,
    permissions: z.array(permissionKeySchema).max(PERMISSION_KEYS.length).optional(),
    discountLimitPercent: discountLimitSchema.optional(),
  })
  .strict();

export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    userId: z.number().int().positive(),
    name: z.string().trim().min(1, 'Name is required.').max(80, 'Name is too long.').optional(),
    active: z.boolean().optional(),
    permissions: z.array(permissionKeySchema).max(PERMISSION_KEYS.length).optional(),
    discountLimitPercent: discountLimitSchema.optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.name !== undefined ||
      value.active !== undefined ||
      value.permissions !== undefined ||
      value.discountLimitPercent !== undefined,
    { message: 'Provide at least one change.' },
  );

export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export interface UserSummary {
  readonly id: number;
  readonly name: string;
  readonly username: string;
  readonly role: Role;
  readonly active: boolean;
  readonly permissions: Permission[];
  readonly discountLimitPercent: number | null;
  readonly createdAt: string;
}
