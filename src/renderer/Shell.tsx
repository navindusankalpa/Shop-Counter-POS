import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { AuditEntry } from '../shared/audit';
import type { AuthUser } from '../shared/auth';
import type { AppStatus } from '../shared/ipc';
import { PERMISSION_KEYS, PERMISSION_LABELS, type Permission } from '../shared/permissions';
import {
  bpsToPercent,
  percentToBps,
  type ShopDetails,
  type TaxPriceMode,
} from '../shared/shop';
import {
  ROLE_DEFAULT_DISCOUNT_PERCENT,
  defaultPermissionsForRole,
  type CreateUserInput,
  type UpdateUserInput,
  type UserSummary,
} from '../shared/users';
import { actionLabel, formatDateTime, ROLE_LABELS } from './format';
import { BillingPage } from './BillingPage';
import { DayPage } from './DayPage';
import { PrinterPage } from './PrinterPage';
import { ReturnsPage } from './ReturnsPage';
import { InventoryPage } from './InventoryPage';
import { DashboardPage, ReportsPage } from './ReportsPages';
import { ErrorAlert, SuccessAlert } from './alerts';
import { AboutPage } from './AboutPage';
import { ReceiptsPage } from './ReceiptsPage';
import { RestoreBackupCard } from './RestoreBackupCard';
import { BackupsCard } from './BackupsCard';
import { UpdateBanner, UpdatesCard } from './UpdatesCard';

type PageId =
  | 'overview'
  | 'billing'
  | 'receipts'
  | 'returns'
  | 'day'
  | 'inventory'
  | 'dashboard'
  | 'reports'
  | 'users'
  | 'printer'
  | 'settings'
  | 'activity'
  | 'about';

interface ShellProps {
  readonly user: AuthUser;
  readonly onLock: () => Promise<string | null>;
  readonly onSignOut: () => Promise<string | null>;
}

interface NavItem {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly enabled: boolean;
  readonly title?: string;
}

const PAGE_TITLES: Readonly<Record<PageId, string>> = {
  overview: 'Overview',
  billing: 'Billing',
  day: 'Day',
  dashboard: 'Dashboard',
  reports: 'Reports',
  returns: 'Returns',
  printer: 'Printer',
  inventory: 'Inventory',
  users: 'Users',
  settings: 'Shop settings',
  activity: 'Activity log',
  about: 'About',
  receipts: 'Receipts',
};

export function Shell({ user, onLock, onSignOut }: ShellProps): React.JSX.Element {
  const [page, setPage] = useState<PageId>('overview');
  const [shellError, setShellError] = useState<string | null>(null);
  const [version, setVersion] = useState('');

  useEffect(() => {
    let active = true;
    window.pos
      .getAppStatus()
      .then((result) => {
        if (active && result.ok) {
          setVersion(result.data.appVersion);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  const isOwner = user.role === 'owner';
  const canManageUsers = isOwner || user.permissions.includes('users.manage');
  const canViewInventory = isOwner || user.permissions.includes('inventory.view');
  const canBill = isOwner || user.permissions.includes('sales.create');
  const canManageDay = isOwner || user.permissions.includes('day.manage');
  const canPrinter = isOwner || user.permissions.includes('settings.printer');
  const canReturns =
    isOwner || user.permissions.includes('returns.accept') || user.permissions.includes('sales.create');
  const canDashboard = isOwner || user.permissions.includes('dashboard.view');
  const canReports = isOwner || user.permissions.includes('reports.view');
  const canOpenPage = (candidate: PageId): boolean => {
    if (candidate === 'overview' || candidate === 'about') {
      return true;
    }
    if (candidate === 'dashboard') {
      return canDashboard;
    }
    if (candidate === 'reports') {
      return canReports;
    }
    if (candidate === 'billing') {
      return canBill;
    }
    if (candidate === 'receipts') {
      return true;
    }
    if (candidate === 'day') {
      return canManageDay;
    }
    if (candidate === 'inventory') {
      return canViewInventory;
    }
    if (candidate === 'users') {
      return canManageUsers;
    }
    if (candidate === 'printer') {
      return canPrinter;
    }
    if (candidate === 'returns') {
      return canReturns;
    }
    return isOwner;
  };
  const activePage: PageId = canOpenPage(page) ? page : 'overview';

  const navItems: readonly NavItem[] = [
    { id: 'overview', label: 'Overview', icon: 'home', enabled: true },
    {
      id: 'billing',
      label: 'Billing',
      icon: 'point_of_sale',
      enabled: canBill,
      ...(canBill ? {} : { title: 'Requires sales permission' }),
    },
    {
      id: 'day',
      label: 'Day',
      icon: 'today',
      enabled: canManageDay,
      ...(canManageDay ? {} : { title: 'Requires day management permission' }),
    },
    {
      id: 'inventory',
      label: 'Inventory',
      icon: 'inventory_2',
      enabled: canViewInventory,
      ...(canViewInventory ? {} : { title: 'Requires inventory view permission' }),
    },
    {
      id: 'dashboard',
      label: 'Dashboard',
      icon: 'dashboard',
      enabled: canDashboard,
      ...(canDashboard ? {} : { title: 'Requires dashboard permission' }),
    },
    {
      id: 'reports',
      label: 'Reports',
      icon: 'bar_chart',
      enabled: canReports,
      ...(canReports ? {} : { title: 'Requires reports permission' }),
    },
    {
      id: 'users',
      label: 'Users',
      icon: 'group',
      enabled: canManageUsers,
      ...(canManageUsers ? {} : { title: 'Requires user management permission' }),
    },
    {
      id: 'receipts',
      label: 'Receipts',
      icon: 'receipt_long',
      enabled: true,
    },
    {
      id: 'returns',
      label: 'Returns',
      icon: 'assignment_return',
      enabled: canReturns,
      ...(canReturns ? {} : { title: 'Requires sales or returns permission' }),
    },
    {
      id: 'printer',
      label: 'Printer',
      icon: 'print',
      enabled: canPrinter,
      ...(canPrinter ? {} : { title: 'Requires printer settings permission' }),
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: 'settings',
      enabled: isOwner,
      ...(isOwner ? {} : { title: 'Owner only' }),
    },
    {
      id: 'activity',
      label: 'Activity log',
      icon: 'history',
      enabled: isOwner,
      ...(isOwner ? {} : { title: 'Owner only' }),
    },
    { id: 'about', label: 'About', icon: 'info', enabled: true },
  ];

  async function handleLock(): Promise<void> {
    setShellError(null);
    try {
      const message = await onLock();
      if (message !== null) {
        setShellError(message);
      }
    } catch {
      setShellError('The secure connection to the app is unavailable. Please try again.');
    }
  }

  async function handleSignOut(): Promise<void> {
    setShellError(null);
    try {
      const message = await onSignOut();
      if (message !== null) {
        setShellError(message);
      }
    } catch {
      setShellError('The secure connection to the app is unavailable. Please try again.');
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-header">
          <div className="brand-mark" aria-hidden="true">
            <span className="material-symbols-outlined">storefront</span>
          </div>
          <div>
            <div className="brand-name">Shop Counter</div>
            <div className="brand-sub">POS</div>
          </div>
        </div>
        <nav className="nav" aria-label="Main navigation">
          {navItems.map((item) => {
            const current = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={current ? 'nav-item nav-item-current' : 'nav-item'}
                disabled={!item.enabled}
                aria-current={current ? 'page' : undefined}
                title={item.title}
                onClick={() => {
                  if (item.enabled) {
                    setPage(item.id as PageId);
                  }
                }}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  {item.icon}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
        <div className="sidebar-footer">
          <span className="material-symbols-outlined" aria-hidden="true">
            offline_bolt
          </span>
          <span style={{ display: 'flex', flex: 1, justifyContent: 'space-between' }}>
            Works offline <span style={{ opacity: 0.7 }}>v{version}</span>
          </span>
        </div>
        {/* <div className="sidebar-copyright">
          {COPYRIGHT_LINE}
          <br />
          Version {version}
        </div> */}
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-title">{PAGE_TITLES[activePage]}</div>
          <div className="topbar-actions">
            <div className="user-chip" title={`${user.name} (${ROLE_LABELS[user.role]})`}>
              <span className="material-symbols-outlined" aria-hidden="true">
                account_circle
              </span>
              <span className="user-name">{user.name}</span>
              <span className="role-badge">{ROLE_LABELS[user.role]}</span>
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void handleLock()}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                lock
              </span>
              Lock
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void handleSignOut()}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                logout
              </span>
              Sign out
            </button>
          </div>
        </header>

        <main className="content">
          <div className="page-stack">
            {shellError !== null && <ErrorAlert message={shellError} />}
            {isOwner && <UpdateBanner />}
            {activePage === 'overview' && <OverviewPage user={user} />}
            {activePage === 'billing' && <BillingPage actor={user} />}
            {activePage === 'day' && <DayPage />}
            {activePage === 'printer' && <PrinterPage actor={user} />}
            {activePage === 'returns' && <ReturnsPage actor={user} />}
            {activePage === 'inventory' && <InventoryPage actor={user} />}
            {activePage === 'dashboard' && <DashboardPage />}
            {activePage === 'reports' && <ReportsPage />}
            {activePage === 'users' && <UsersPage actor={user} />}
            {activePage === 'settings' && <SettingsPage />}
            {activePage === 'activity' && <ActivityPage />}
            {activePage === 'receipts' && <ReceiptsPage />}
            {activePage === 'about' && <AboutPage />}
          </div>
        </main>
      </div>
    </div>
  );
}

function OverviewPage({ user }: { readonly user: AuthUser }): React.JSX.Element {
  const [status, setStatus] = useState<
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly data: AppStatus }
    | { readonly kind: 'error'; readonly message: string }
  >({ kind: 'loading' });

  useEffect(() => {
    let active = true;
    window.pos
      .getAppStatus()
      .then((result) => {
        if (!active) {
          return;
        }
        if (result.ok) {
          setStatus({ kind: 'ready', data: result.data });
        } else {
          setStatus({ kind: 'error', message: result.error.message });
        }
      })
      .catch(() => {
        if (active) {
          setStatus({
            kind: 'error',
            message: 'The secure connection to the app is unavailable.',
          });
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const isOwner = user.role === 'owner';
  const hasDiscount = user.permissions.includes('sales.discount');

  return (
    <div className="page">
      <section className="card hero-card">
        <div className="hero-icon" aria-hidden="true">
          <span className="material-symbols-outlined">storefront</span>
        </div>
        <h1>Welcome, {user.name}</h1>
        <p className="lead">
          You are signed in as {ROLE_LABELS[user.role]}.
        </p>

        <div className="status-panel" role="status" aria-live="polite">
          {status.kind === 'loading' && (
            <div className="status-row">
              <span className="material-symbols-outlined" aria-hidden="true">
                hourglass_top
              </span>
              <div>
                <strong>Checking the local database…</strong>
              </div>
            </div>
          )}
          {status.kind === 'ready' && (
            <div className="status-row">
              <span className="material-symbols-outlined status-icon-ok" aria-hidden="true">
                check_circle
              </span>
              <div>
                <strong>Local database ready</strong>
                <div className="status-detail">
                  Version {status.data.appVersion} · Schema v{status.data.schemaVersion} · Works
                  offline
                </div>
              </div>
            </div>
          )}
          {status.kind === 'error' && (
            <div className="status-row">
              <span className="material-symbols-outlined status-icon-error" aria-hidden="true">
                error
              </span>
              <div>
                <strong>Could not check the app status</strong>
                <div className="status-detail">{status.message}</div>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="card" aria-labelledby="access-heading">
        <h2 className="section-title" id="access-heading">
          Your access
        </h2>
        {isOwner ? (
          <p className="card-lead">
            The Owner has all permissions, including shop details, VAT settings, staff management
            and restoring backups.
          </p>
        ) : (
          <>
            {user.permissions.length === 0 ? (
              <p className="card-lead">No permissions are assigned to this account.</p>
            ) : (
              <ul className="access-list">
                {PERMISSION_KEYS.filter((key) => user.permissions.includes(key)).map((key) => (
                  <li key={key}>
                    <span className="material-symbols-outlined" aria-hidden="true">
                      check
                    </span>
                    <span>{PERMISSION_LABELS[key]}</span>
                  </li>
                ))}
              </ul>
            )}
            {hasDiscount && user.discountLimitPercent !== null && (
              <p className="card-lead">
                Discount limit: <strong>{user.discountLimitPercent}%</strong>. A larger discount
                needs approval from someone allowed to give it.
              </p>
            )}
          </>
        )}
        <div className="divider" />
        <p className="card-lead">
          <span className="material-symbols-outlined inline-icon" aria-hidden="true">
            lock_clock
          </span>{' '}
          This session locks automatically after 15 minutes without activity. Use Lock or Sign out
          when you leave the counter.
        </p>
      </section>
    </div>
  );
}

function UsersPage({ actor }: { readonly actor: AuthUser }): React.JSX.Element {
  const [users, setUsers] = useState<UserSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<number | null>(null);
  const [dialog, setDialog] = useState<
    { readonly mode: 'create' } | { readonly mode: 'edit'; readonly target: UserSummary } | null
  >(null);

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const result = await window.pos.usersList();
      if (result.ok) {
        setUsers(result.data);
      } else {
        setLoadError(result.error.message);
      }
    } catch {
      setLoadError('The secure connection to the app is unavailable. Please try again.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleActive(target: UserSummary): Promise<void> {
    setActionError(null);
    setBusyUserId(target.id);
    try {
      const result = await window.pos.usersUpdate({
        userId: target.id,
        active: !target.active,
      });
      if (!result.ok) {
        setActionError(result.error.message);
      } else {
        await load();
      }
    } catch {
      setActionError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setBusyUserId(null);
    }
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Users</h1>
          <p>
            Create and manage Admins and Users. Accounts are disabled, never deleted. A person can
            manage only lower ranks and grant only permissions they hold.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setActionError(null);
            setDialog({ mode: 'create' });
          }}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            person_add
          </span>
          Add user
        </button>
      </div>

      {actionError !== null && <ErrorAlert message={actionError} />}

      {loadError !== null ? (
        <div className="card">
          <ErrorAlert message={loadError} />
          <div className="form-actions">
            <button type="button" className="btn btn-secondary" onClick={() => void load()}>
              Try again
            </button>
          </div>
        </div>
      ) : users === null ? (
        <div className="card">
          <p className="card-lead">Loading users…</p>
        </div>
      ) : users.length === 0 ? (
        <div className="card empty-state">
          <span className="material-symbols-outlined" aria-hidden="true">
            group
          </span>
          <h2 className="section-title">No staff accounts yet</h2>
          <p className="card-lead">Use Add user to create an Admin or a User.</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Username</th>
                <th scope="col">Role</th>
                <th scope="col">Discount limit</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((item) => (
                <tr key={item.id}>
                  <td>{item.name}</td>
                  <td>{item.username}</td>
                  <td>
                    <span className="role-badge">{ROLE_LABELS[item.role]}</span>
                  </td>
                  <td>
                    {item.permissions.includes('sales.discount') &&
                    item.discountLimitPercent !== null
                      ? `${item.discountLimitPercent}%`
                      : '—'}
                  </td>
                  <td>
                    <span
                      className={
                        item.active ? 'status-badge status-badge-active' : 'status-badge status-badge-disabled'
                      }
                    >
                      {item.active ? 'Active' : 'Disabled'}
                    </span>
                  </td>
                  <td className="row-actions">
                    <button
                      type="button"
                      className="btn-inline"
                      aria-label={`Edit ${item.name}`}
                      onClick={() => {
                        setActionError(null);
                        setDialog({ mode: 'edit', target: item });
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn-inline"
                      aria-label={`${item.active ? 'Disable' : 'Enable'} ${item.name}`}
                      disabled={busyUserId === item.id}
                      onClick={() => void toggleActive(item)}
                    >
                      {busyUserId === item.id ? 'Saving…' : item.active ? 'Disable' : 'Enable'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {dialog !== null && (
        <UserDialog
          actor={actor}
          {...(dialog.mode === 'edit' ? { target: dialog.target } : {})}
          onClose={() => setDialog(null)}
          onSaved={async () => {
            setDialog(null);
            await load();
          }}
        />
      )}
    </div>
  );
}

interface UserDialogProps {
  readonly actor: AuthUser;
  readonly target?: UserSummary;
  readonly onClose: () => void;
  readonly onSaved: () => void | Promise<void>;
}

function UserDialog({ actor, target, onClose, onSaved }: UserDialogProps): React.JSX.Element {
  const editing = target !== undefined;
  const actorIsOwner = actor.role === 'owner';
  const actorCan = (key: Permission): boolean =>
    actorIsOwner || actor.permissions.includes(key);
  const editableRoles: readonly ('admin' | 'user')[] = actorIsOwner
    ? ['admin', 'user']
    : ['user'];
  const initialRole: 'admin' | 'user' =
    target !== undefined && target.role === 'admin' ? 'admin' : 'user';

  const initialPermissions = (): Set<Permission> => {
    if (target !== undefined) {
      return new Set(target.permissions);
    }
    return new Set(
      defaultPermissionsForRole(initialRole).filter(
        (key) => actorCan(key) && !(initialRole === 'user' && key === 'users.manage'),
      ),
    );
  };

  const initialDiscount = (): string => {
    if (target !== undefined) {
      return String(
        target.discountLimitPercent ?? ROLE_DEFAULT_DISCOUNT_PERCENT[initialRole],
      );
    }
    return String(ROLE_DEFAULT_DISCOUNT_PERCENT[initialRole]);
  };

  const [name, setName] = useState(target?.name ?? '');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [role, setRole] = useState<'admin' | 'user'>(initialRole);
  const [permissions, setPermissions] = useState<Set<Permission>>(initialPermissions);
  const [discountLimit, setDiscountLimit] = useState(initialDiscount);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const hasDiscount = permissions.has('sales.discount');

  function changeRole(nextRole: 'admin' | 'user'): void {
    setRole(nextRole);
    setPermissions(
      new Set(
        defaultPermissionsForRole(nextRole).filter(
          (key) => actorCan(key) && !(nextRole === 'user' && key === 'users.manage'),
        ),
      ),
    );
    setDiscountLimit(String(ROLE_DEFAULT_DISCOUNT_PERCENT[nextRole]));
  }

  function togglePermission(key: Permission, checked: boolean): void {
    setPermissions((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  }

  function permissionLocked(key: Permission): boolean {
    if (role === 'user' && key === 'users.manage') {
      return true;
    }
    if (actorIsOwner) {
      return false;
    }
    if (editing) {
      const existing = target?.permissions.includes(key) ?? false;
      // A permission the actor lacks can be kept if the User already has it, but not added or removed.
      return !actor.permissions.includes(key) && !existing;
    }
    return !actor.permissions.includes(key);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);

    let parsedLimit = 0;
    if (hasDiscount) {
      const trimmed = discountLimit.trim();
      parsedLimit = Number(trimmed);
      if (
        !/^\d{1,3}$/.test(trimmed) ||
        !Number.isInteger(parsedLimit) ||
        parsedLimit < 0 ||
        parsedLimit > 100
      ) {
        setError('Enter a discount limit from 0 to 100.');
        return;
      }
    }

    const selected = PERMISSION_KEYS.filter((key) => permissions.has(key));
    setSaving(true);
    try {
      if (target === undefined) {
        const input: CreateUserInput = {
          name,
          username,
          password,
          pin,
          role,
          permissions: selected,
          ...(hasDiscount ? { discountLimitPercent: parsedLimit } : {}),
        };
        const result = await window.pos.usersCreate(input);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
      } else {
        const hadDiscount = target.permissions.includes('sales.discount');
        const changedDiscount =
          hasDiscount && (!hadDiscount || parsedLimit !== target.discountLimitPercent);
        const input: UpdateUserInput = {
          userId: target.id,
          name,
          permissions: selected,
          ...(changedDiscount ? { discountLimitPercent: parsedLimit } : {}),
        };
        const result = await window.pos.usersUpdate(input);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
      }
      await onSaved();
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="user-dialog-title">
        <div className="modal-header">
          <h2 className="section-title" id="user-dialog-title">
            {editing ? 'Edit user' : 'Add user'}
          </h2>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            onClick={onClose}
            disabled={saving}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        {error !== null && <ErrorAlert message={error} />}

        <form className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
          <div className="form-grid-two">
            <div className="field">
              <label htmlFor="user-name">Full name</label>
              <input
                id="user-name"
                className="input"
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            {!editing && (
              <div className="field">
                <label htmlFor="user-username">Username</label>
                <input
                  id="user-username"
                  className="input"
                  autoComplete="off"
                  spellCheck={false}
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                />
                <span className="hint">3 to 32 letters, numbers, dots, dashes or underscores.</span>
              </div>
            )}
            {!editing && (
              <div className="field">
                <label htmlFor="user-password">Password</label>
                <input
                  id="user-password"
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <span className="hint">At least 10 characters.</span>
              </div>
            )}
            {!editing && (
              <div className="field">
                <label htmlFor="user-pin">PIN</label>
                <input
                  id="user-pin"
                  className="input"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  value={pin}
                  onChange={(event) => setPin(event.target.value)}
                />
                <span className="hint">6 digits.</span>
              </div>
            )}
            <div className="field">
              <label htmlFor="user-role">Role</label>
              {editing ? (
                <input
                  id="user-role"
                  className="input"
                  value={ROLE_LABELS[role]}
                  disabled
                  readOnly
                />
              ) : (
                <select
                  id="user-role"
                  className="input"
                  value={role}
                  onChange={(event) =>
                    changeRole(event.target.value === 'admin' ? 'admin' : 'user')
                  }
                >
                  {editableRoles.map((option) => (
                    <option key={option} value={option}>
                      {ROLE_LABELS[option]}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="field">
              <label htmlFor="user-discount">Discount limit (%)</label>
              <input
                id="user-discount"
                className="input"
                type="number"
                min={0}
                max={100}
                step={1}
                value={discountLimit}
                disabled={!hasDiscount}
                onChange={(event) => setDiscountLimit(event.target.value)}
              />
              <span className="hint">
                {hasDiscount
                  ? actorIsOwner
                    ? 'Maximum discount this person can give on a bill.'
                    : `You can grant up to ${actor.discountLimitPercent ?? 0}%.`
                  : 'Requires the Give discounts permission.'}
              </span>
            </div>
          </div>

          <fieldset>
            <legend>Permissions</legend>
            {!actorIsOwner && (
              <p className="hint fieldset-hint">
                You can grant only permissions you hold. Locked permissions cannot be added or
                removed.
              </p>
            )}
            <div className="permission-grid">
              {PERMISSION_KEYS.map((key) => {
                const id = `permission-${key.replace('.', '-')}`;
                const locked = permissionLocked(key);
                return (
                  <label className="permission-option" htmlFor={id} key={key}>
                    <input
                      id={id}
                      type="checkbox"
                      checked={permissions.has(key)}
                      disabled={locked}
                      onChange={(event) => togglePermission(key, event.target.checked)}
                    />
                    <span>{PERMISSION_LABELS[key]}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div className="form-actions">
            <button
              className="btn btn-secondary"
              type="button"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            <button className="btn btn-primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save changes' : 'Create user'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function SettingsPage(): React.JSX.Element {
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Shop settings</h1>
          <p>
            Shop details and VAT settings are visible only to the Owner. They are printed on bills
            and stored with every sale.
          </p>
        </div>
      </div>
      <ShopDetailsCard />
      <TaxSettingsCard />
      <TaxInvoiceFormatCard />
      <UpdatesCard />
      <BackupsCard />
      <RestoreBackupCard />
    </div>
  );
}

function TaxInvoiceFormatCard(): React.JSX.Element {
  const [status, setStatus] = useState<
    | { readonly confirmed: boolean; readonly confirmedAt: string | null; readonly confirmedByName: string | null }
    | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void window.pos.taxInvoiceGetStatus().then((result) => {
      if (result.ok) {
        setStatus(result.data);
      } else {
        setError(result.error.message);
      }
    });
  }, []);

  async function change(confirmed: boolean): Promise<void> {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      const result = await window.pos.taxInvoiceSetConfirmed({ confirmed });
      if (result.ok) {
        setStatus(result.data);
        setSuccess(confirmed ? 'Tax invoice format confirmed.' : 'Tax invoice format confirmation removed.');
      } else {
        setError(result.error.message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" aria-labelledby="tax-invoice-format-heading">
      <h2 className="section-title" id="tax-invoice-format-heading">
        Tax invoice format
      </h2>
      <p className="card-lead">
        Tax invoices stay blocked until the Owner confirms that the invoice layout and fields have been
        checked against the IRD Gazette by the accountant. Until then, the invoice is a draft.
      </p>
      {error !== null && <ErrorAlert message={error} />}
      {success !== null && <SuccessAlert message={success} />}
      {status !== null && (
        <>
          <p className="card-lead">
            {status.confirmed && status.confirmedAt !== null
              ? `Confirmed by ${status.confirmedByName ?? 'the Owner'} on ${formatDateTime(status.confirmedAt)}.`
              : 'Not confirmed yet. Tax invoices cannot be issued.'}
          </p>
          <div className="form-actions">
            {status.confirmed ? (
              <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => void change(false)}>
                Remove confirmation
              </button>
            ) : (
              <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void change(true)}>
                <span className="material-symbols-outlined" aria-hidden="true">
                  verified
                </span>
                Confirm the accountant has checked the format
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

interface ShopFormFields {
  readonly shopName: string;
  readonly addressLines: readonly [string, string, string];
  readonly telephones: readonly [string, string];
  readonly emails: readonly [string, string];
  readonly receiptFooter: string;
}

function shopDetailsToFields(details: ShopDetails): ShopFormFields {
  return {
    shopName: details.shopName,
    addressLines: [
      details.addressLines[0] ?? '',
      details.addressLines[1] ?? '',
      details.addressLines[2] ?? '',
    ],
    telephones: [details.telephones[0] ?? '', details.telephones[1] ?? ''],
    emails: [details.emails[0] ?? '', details.emails[1] ?? ''],
    receiptFooter: details.receiptFooter,
  };
}

function ShopDetailsCard(): React.JSX.Element {
  const [fields, setFields] = useState<ShopFormFields | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const result = await window.pos.shopGetDetails();
      if (result.ok) {
        setFields(shopDetailsToFields(result.data));
      } else {
        setLoadError(result.error.message);
      }
    } catch {
      setLoadError('The secure connection to the app is unavailable. Please try again.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function setField<K extends keyof ShopFormFields>(key: K, value: ShopFormFields[K]): void {
    setFields((current) => (current === null ? current : { ...current, [key]: value }));
  }

  function setLine(
    key: 'addressLines' | 'telephones' | 'emails',
    index: number,
    value: string,
  ): void {
    setFields((current) => {
      if (current === null) {
        return current;
      }
      const lines = [...current[key]] as string[];
      lines[index] = value;
      return { ...current, [key]: lines } as ShopFormFields;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (fields === null) {
      return;
    }
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      const details: ShopDetails = {
        shopName: fields.shopName,
        addressLines: fields.addressLines.map((line) => line.trim()).filter(Boolean),
        telephones: fields.telephones.map((phone) => phone.trim()).filter(Boolean),
        emails: fields.emails.map((email) => email.trim()).filter(Boolean),
        receiptFooter: fields.receiptFooter,
      };
      const result = await window.pos.shopUpdateDetails(details);
      if (result.ok) {
        setFields(shopDetailsToFields(result.data));
        setSuccess('Shop details saved.');
      } else {
        setError(result.error.message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" aria-labelledby="shop-details-heading">
      <h2 className="section-title" id="shop-details-heading">
        Shop details
      </h2>
      <p className="card-lead">
        Printed on bills. Each sale keeps a copy, so reprints show the details as they were.
      </p>

      {loadError !== null && <ErrorAlert message={loadError} />}
      {fields === null && loadError === null && <p className="card-lead">Loading shop details…</p>}

      {fields !== null && (
        <form className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
          {error !== null && <ErrorAlert message={error} />}
          {success !== null && <SuccessAlert message={success} />}
          <div className="form-grid-two">
            <div className="field field-span">
              <label htmlFor="settings-shop-name">Shop name</label>
              <input
                id="settings-shop-name"
                className="input"
                value={fields.shopName}
                onChange={(event) => setField('shopName', event.target.value)}
              />
            </div>
            {[0, 1, 2].map((index) => (
              <div className="field" key={`address-${index}`}>
                <label htmlFor={`settings-address-${index + 1}`}>Address line {index + 1}</label>
                <input
                  id={`settings-address-${index + 1}`}
                  className="input"
                  value={fields.addressLines[index] ?? ''}
                  onChange={(event) => setLine('addressLines', index, event.target.value)}
                />
              </div>
            ))}
            {[0, 1].map((index) => (
              <div className="field" key={`phone-${index}`}>
                <label htmlFor={`settings-phone-${index + 1}`}>Telephone {index + 1}</label>
                <input
                  id={`settings-phone-${index + 1}`}
                  className="input"
                  value={fields.telephones[index] ?? ''}
                  onChange={(event) => setLine('telephones', index, event.target.value)}
                />
              </div>
            ))}
            {[0, 1].map((index) => (
              <div className="field" key={`email-${index}`}>
                <label htmlFor={`settings-email-${index + 1}`}>Email {index + 1}</label>
                <input
                  id={`settings-email-${index + 1}`}
                  className="input"
                  type="email"
                  value={fields.emails[index] ?? ''}
                  onChange={(event) => setLine('emails', index, event.target.value)}
                />
              </div>
            ))}
            <div className="field field-span">
              <label htmlFor="settings-receipt-footer">Receipt footer</label>
              <input
                id="settings-receipt-footer"
                className="input"
                value={fields.receiptFooter}
                onChange={(event) => setField('receiptFooter', event.target.value)}
              />
            </div>
          </div>
          <div className="form-actions">
            <button className="btn btn-primary" type="submit" disabled={saving}>
              <span className="material-symbols-outlined" aria-hidden="true">
                save
              </span>
              {saving ? 'Saving…' : 'Save shop details'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function TaxSettingsCard(): React.JSX.Element {
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [vatEnabled, setVatEnabled] = useState(false);
  const [ratePercent, setRatePercent] = useState('18');
  const [priceMode, setPriceMode] = useState<TaxPriceMode>('inclusive');
  const [vatTin, setVatTin] = useState('');
  const [branchCode, setBranchCode] = useState('');

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const result = await window.pos.settingsGetTax();
      if (result.ok) {
        setVatEnabled(result.data.vatEnabled);
        setRatePercent(bpsToPercent(result.data.vatRateBps));
        setPriceMode(result.data.vatPriceMode);
        setVatTin(result.data.vatTin);
        setBranchCode(result.data.vatBranchCode);
        setLoaded(true);
      } else {
        setLoadError(result.error.message);
      }
    } catch {
      setLoadError('The secure connection to the app is unavailable. Please try again.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    const bps = percentToBps(ratePercent);
    if (bps === null) {
      setError('Enter a VAT rate from 0 to 100 with up to two decimal places.');
      return;
    }
    if (bps > 10000) {
      setError('VAT rate cannot be more than 100%.');
      return;
    }
    setSaving(true);
    try {
      const result = await window.pos.settingsUpdateTax({
        vatEnabled,
        vatRateBps: bps,
        vatPriceMode: priceMode,
        vatTin,
        vatBranchCode: branchCode,
      });
      if (result.ok) {
        setVatEnabled(result.data.vatEnabled);
        setRatePercent(bpsToPercent(result.data.vatRateBps));
        setPriceMode(result.data.vatPriceMode);
        setVatTin(result.data.vatTin);
        setBranchCode(result.data.vatBranchCode);
        setSuccess('VAT settings saved.');
      } else {
        setError(result.error.message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" aria-labelledby="vat-settings-heading">
      <h2 className="section-title" id="vat-settings-heading">
        VAT settings
      </h2>
      <p className="card-lead">
        VAT is off by default. The rate starts at 18% and is stored in basis points (1800 = 18%).
      </p>

      {loadError !== null && <ErrorAlert message={loadError} />}
      {!loaded && loadError === null && <p className="card-lead">Loading VAT settings…</p>}

      {loaded && (
        <form className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
          {error !== null && <ErrorAlert message={error} />}
          {success !== null && <SuccessAlert message={success} />}
          <div className="field">
            <label className="checkbox-row" htmlFor="settings-vat-enabled">
              <input
                id="settings-vat-enabled"
                type="checkbox"
                checked={vatEnabled}
                onChange={(event) => setVatEnabled(event.target.checked)}
              />
              <span>VAT enabled</span>
            </label>
            <span className="hint">
              Turn this on only when your shop is registered for VAT.
            </span>
          </div>
          <div className="form-grid-two">
            <div className="field">
              <label htmlFor="settings-vat-rate">VAT rate (%)</label>
              <input
                id="settings-vat-rate"
                className="input"
                inputMode="decimal"
                value={ratePercent}
                onChange={(event) => setRatePercent(event.target.value)}
              />
              <span className="hint">For example 18 or 7.5.</span>
            </div>
            <fieldset className="radio-fieldset">
              <legend>VAT price mode</legend>
              <label className="checkbox-row" htmlFor="settings-vat-inclusive">
                <input
                  id="settings-vat-inclusive"
                  type="radio"
                  name="vat-price-mode"
                  checked={priceMode === 'inclusive'}
                  onChange={() => setPriceMode('inclusive')}
                />
                <span>Prices include VAT</span>
              </label>
              <label className="checkbox-row" htmlFor="settings-vat-exclusive">
                <input
                  id="settings-vat-exclusive"
                  type="radio"
                  name="vat-price-mode"
                  checked={priceMode === 'exclusive'}
                  onChange={() => setPriceMode('exclusive')}
                />
                <span>Prices exclude VAT</span>
              </label>
            </fieldset>
            <div className="field">
              <label htmlFor="settings-vat-tin">TIN</label>
              <input
                id="settings-vat-tin"
                className="input"
                inputMode="numeric"
                maxLength={9}
                value={vatTin}
                onChange={(event) => setVatTin(event.target.value)}
              />
              <span className="hint">9 digits, printed on tax invoices.</span>
            </div>
            <div className="field">
              <label htmlFor="settings-vat-branch">Branch code</label>
              <input
                id="settings-vat-branch"
                className="input"
                maxLength={10}
                spellCheck={false}
                value={branchCode}
                onChange={(event) => setBranchCode(event.target.value)}
              />
              <span className="hint">Up to 10 letters, numbers or dashes.</span>
            </div>
          </div>
          <div className="form-actions">
            <button className="btn btn-primary" type="submit" disabled={saving}>
              <span className="material-symbols-outlined" aria-hidden="true">
                save
              </span>
              {saving ? 'Saving…' : 'Save VAT settings'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function ActivityPage(): React.JSX.Element {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setError(null);
    setLoading(true);
    try {
      const result = await window.pos.auditList({ limit: 100 });
      if (result.ok) {
        setEntries(result.data);
      } else {
        setError(result.error.message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Activity log</h1>
          <p>
            Read-only record of sign-ins, account changes and settings changes. The latest entries
            are shown first.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => void load()}
          disabled={loading}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            refresh
          </span>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error !== null && <ErrorAlert message={error} />}

      {entries === null && error === null ? (
        <div className="card">
          <p className="card-lead">Loading activity…</p>
        </div>
      ) : entries !== null && entries.length === 0 ? (
        <div className="card empty-state">
          <span className="material-symbols-outlined" aria-hidden="true">
            history
          </span>
          <h2 className="section-title">No activity recorded yet</h2>
        </div>
      ) : entries !== null ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">User</th>
                <th scope="col">Action</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td>{formatDateTime(entry.at)}</td>
                  <td>{entry.userName ?? 'System'}</td>
                  <td>
                    <span title={entry.action}>{actionLabel(entry.action)}</span>
                  </td>
                  <td>
                    {Object.keys(entry.details).length === 0 ? (
                      '—'
                    ) : (
                      <code className="audit-details">{JSON.stringify(entry.details)}</code>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
