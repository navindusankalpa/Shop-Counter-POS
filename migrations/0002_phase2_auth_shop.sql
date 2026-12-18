CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  username TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(username) BETWEEN 3 AND 32),
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'user')),
  password_hash TEXT NOT NULL CHECK (length(password_hash) > 0),
  pin_hash TEXT NOT NULL CHECK (length(pin_hash) > 0),
  recovery_code_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (role <> 'owner' OR active = 1),
  CHECK (role <> 'owner' OR recovery_code_hash IS NOT NULL),
  CHECK (role = 'owner' OR recovery_code_hash IS NULL)
) STRICT;

CREATE UNIQUE INDEX users_single_owner ON users (role) WHERE role = 'owner';

CREATE TRIGGER users_no_delete
BEFORE DELETE ON users
BEGIN
  SELECT RAISE(ABORT, 'Accounts are disabled, never deleted.');
END;

CREATE TRIGGER users_owner_cannot_be_disabled
BEFORE UPDATE OF active ON users
WHEN OLD.role = 'owner' AND NEW.active <> 1
BEGIN
  SELECT RAISE(ABORT, 'The Owner account cannot be disabled.');
END;

CREATE TRIGGER users_role_immutable
BEFORE UPDATE OF role ON users
WHEN NEW.role <> OLD.role
BEGIN
  SELECT RAISE(ABORT, 'User roles cannot be changed.');
END;

CREATE TABLE user_permissions (
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  permission_key TEXT NOT NULL CHECK (
    permission_key IN (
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
      'cost.view',
      'users.manage',
      'settings.printer',
      'backup.create'
    )
  ),
  discount_limit_percent INTEGER CHECK (
    discount_limit_percent IS NULL OR (discount_limit_percent BETWEEN 0 AND 100)
  ),
  PRIMARY KEY (user_id, permission_key),
  CHECK (
    (permission_key = 'sales.discount' AND discount_limit_percent IS NOT NULL)
    OR (permission_key <> 'sales.discount' AND discount_limit_percent IS NULL)
  )
) STRICT;

CREATE TRIGGER user_permissions_no_users_manage_for_user
BEFORE INSERT ON user_permissions
WHEN NEW.permission_key = 'users.manage'
  AND (SELECT role FROM users WHERE id = NEW.user_id) = 'user'
BEGIN
  SELECT RAISE(ABORT, 'Users cannot be given users.manage.');
END;

CREATE TRIGGER user_permissions_no_users_manage_update
BEFORE UPDATE ON user_permissions
WHEN NEW.permission_key = 'users.manage'
  AND (SELECT role FROM users WHERE id = NEW.user_id) = 'user'
BEGIN
  SELECT RAISE(ABORT, 'Users cannot be given users.manage.');
END;

CREATE TABLE sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  signed_in_at TEXT NOT NULL,
  locked_at TEXT,
  ended_at TEXT,
  end_reason TEXT
) STRICT;

CREATE INDEX sessions_user_id ON sessions (user_id);

CREATE TABLE shop_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  shop_name TEXT NOT NULL CHECK (length(trim(shop_name)) > 0),
  address_line_1 TEXT NOT NULL DEFAULT '',
  address_line_2 TEXT NOT NULL DEFAULT '',
  address_line_3 TEXT NOT NULL DEFAULT '',
  telephone_1 TEXT NOT NULL DEFAULT '',
  telephone_2 TEXT NOT NULL DEFAULT '',
  email_1 TEXT NOT NULL DEFAULT '',
  email_2 TEXT NOT NULL DEFAULT '',
  receipt_footer TEXT NOT NULL DEFAULT '',
  vat_enabled INTEGER NOT NULL DEFAULT 0 CHECK (vat_enabled IN (0, 1)),
  vat_rate_bps INTEGER NOT NULL DEFAULT 1800 CHECK (vat_rate_bps BETWEEN 0 AND 10000),
  vat_price_mode TEXT NOT NULL DEFAULT 'inclusive'
    CHECK (vat_price_mode IN ('inclusive', 'exclusive')),
  vat_tin TEXT NOT NULL DEFAULT '',
  vat_branch_code TEXT NOT NULL DEFAULT '',
  auto_lock_minutes INTEGER NOT NULL DEFAULT 15
    CHECK (auto_lock_minutes BETWEEN 1 AND 240),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  user_id INTEGER REFERENCES users (id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (length(action) > 0),
  details TEXT NOT NULL DEFAULT '{}'
) STRICT;

CREATE TRIGGER audit_log_no_update
BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'The audit log is read-only.');
END;

CREATE TRIGGER audit_log_no_delete
BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'The audit log is read-only.');
END;
