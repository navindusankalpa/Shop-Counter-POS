import type { Principal } from '../../shared/auth';
import type { IpcError } from '../../shared/ipc';
import type { Permission } from '../../shared/permissions';

export type { Principal } from '../../shared/auth';

export type ChannelAccess =
  | { readonly kind: 'public' }
  | { readonly kind: 'authenticated' }
  | { readonly kind: 'permission'; readonly permission: Permission }
  | { readonly kind: 'anyPermission'; readonly permissions: readonly Permission[] }
  | { readonly kind: 'owner' };

export type AuthResult =
  | { readonly ok: true; readonly principal: Principal }
  | { readonly ok: false; readonly error: IpcError };

export function authorize(
  principal: Principal | null,
  access: ChannelAccess = { kind: 'authenticated' },
): AuthResult {
  if (!principal) {
    return {
      ok: false,
      error: { code: 'NOT_SIGNED_IN', message: 'Please sign in.' },
    };
  }

  if (access.kind === 'owner' && principal.role !== 'owner') {
    return {
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Only the Owner can do that.' },
    };
  }

  if (
    access.kind === 'permission' &&
    principal.role !== 'owner' &&
    !principal.permissions.has(access.permission)
  ) {
    return {
      ok: false,
      error: { code: 'FORBIDDEN', message: 'You do not have permission to do that.' },
    };
  }

  if (
    access.kind === 'anyPermission' &&
    principal.role !== 'owner' &&
    !access.permissions.some((permission) => principal.permissions.has(permission))
  ) {
    return {
      ok: false,
      error: { code: 'FORBIDDEN', message: 'You do not have permission to do that.' },
    };
  }

  return { ok: true, principal };
}
