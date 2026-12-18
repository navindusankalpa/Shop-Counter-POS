ALTER TABLE business_days ADD COLUMN cash_refunds_cents INTEGER NOT NULL DEFAULT 0 CHECK (
  cash_refunds_cents >= 0
);

ALTER TABLE shop_settings ADD COLUMN tax_invoice_confirmed_at TEXT;
ALTER TABLE shop_settings ADD COLUMN tax_invoice_confirmed_by INTEGER REFERENCES users (id) ON DELETE RESTRICT;

INSERT INTO counters (name, value) VALUES ('return', 0);

CREATE TABLE returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_number TEXT NOT NULL UNIQUE CHECK (
    return_number GLOB 'R-[0-9][0-9][0-9][0-9][0-9][0-9]'
  ),
  client_request_id TEXT NOT NULL UNIQUE CHECK (length(trim(client_request_id)) BETWEEN 1 AND 100),
  sale_id INTEGER NOT NULL REFERENCES sales (id) ON DELETE RESTRICT,
  business_day_id INTEGER NOT NULL REFERENCES business_days (id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  processed_by_name TEXT NOT NULL CHECK (length(trim(processed_by_name)) > 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 200),
  cancels_sale INTEGER NOT NULL DEFAULT 0 CHECK (cancels_sale IN (0, 1)),
  refund_cents INTEGER NOT NULL CHECK (refund_cents > 0),
  refund_vat_cents INTEGER NOT NULL CHECK (refund_vat_cents >= 0),
  refund_value_excluding_vat_cents INTEGER NOT NULL CHECK (refund_value_excluding_vat_cents >= 0)
) STRICT;

CREATE TABLE return_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id INTEGER NOT NULL REFERENCES returns (id) ON DELETE RESTRICT,
  sale_line_id INTEGER NOT NULL REFERENCES sale_lines (id) ON DELETE RESTRICT,
  product_id INTEGER NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  quantity_thousandths INTEGER NOT NULL CHECK (quantity_thousandths > 0),
  refund_cents INTEGER NOT NULL CHECK (refund_cents >= 0),
  refund_vat_cents INTEGER NOT NULL CHECK (refund_vat_cents >= 0),
  restock INTEGER NOT NULL CHECK (restock IN (0, 1)),
  UNIQUE (return_id, sale_line_id)
) STRICT;

CREATE TRIGGER returns_no_update
BEFORE UPDATE ON returns
BEGIN
  SELECT RAISE(ABORT, 'Returns cannot be changed.');
END;

CREATE TRIGGER returns_no_delete
BEFORE DELETE ON returns
BEGIN
  SELECT RAISE(ABORT, 'Returns cannot be deleted.');
END;

CREATE TRIGGER return_lines_no_update
BEFORE UPDATE ON return_lines
BEGIN
  SELECT RAISE(ABORT, 'Return lines cannot be changed.');
END;

CREATE TRIGGER return_lines_no_delete
BEFORE DELETE ON return_lines
BEGIN
  SELECT RAISE(ABORT, 'Return lines cannot be deleted.');
END;

-- A line can never be returned for more than was sold, counting earlier returns.
CREATE TRIGGER return_lines_not_over_sold
BEFORE INSERT ON return_lines
WHEN NEW.quantity_thousandths > (
  SELECT sl.quantity_thousandths - COALESCE(SUM(rl.quantity_thousandths), 0)
  FROM sale_lines sl
  LEFT JOIN return_lines rl ON rl.sale_line_id = sl.id
  WHERE sl.id = NEW.sale_line_id
  GROUP BY sl.id
)
BEGIN
  SELECT RAISE(ABORT, 'Cannot return more than was sold.');
END;

CREATE TABLE invoice_counters (
  period TEXT NOT NULL CHECK (period GLOB '[0-9][0-9][A-Z][A-Z][A-Z]'),
  branch_code TEXT NOT NULL CHECK (branch_code GLOB '[A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9]'),
  value INTEGER NOT NULL CHECK (value >= 0),
  PRIMARY KEY (period, branch_code)
) STRICT;

CREATE TABLE tax_invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL UNIQUE REFERENCES sales (id) ON DELETE RESTRICT,
  serial TEXT NOT NULL UNIQUE CHECK (
    serial GLOB '[0-9][0-9][A-Z][A-Z][A-Z]_[A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9]_[0-9][0-9][0-9][0-9][0-9]'
  ),
  supplier_tin TEXT NOT NULL CHECK (length(supplier_tin) = 9 AND supplier_tin NOT GLOB '*[^0-9]*'),
  supplier_branch_code TEXT NOT NULL CHECK (length(supplier_branch_code) = 4),
  purchaser_tin TEXT NOT NULL CHECK (
    purchaser_tin = '' OR (length(purchaser_tin) = 9 AND purchaser_tin NOT GLOB '*[^0-9]*')
  ),
  purchaser_name TEXT NOT NULL CHECK (length(trim(purchaser_name)) BETWEEN 1 AND 120),
  purchaser_address TEXT NOT NULL CHECK (length(trim(purchaser_address)) BETWEEN 1 AND 240),
  purchaser_phone TEXT NOT NULL DEFAULT '' CHECK (length(purchaser_phone) <= 30),
  supply_date TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  issued_by INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  vat_rate_bps INTEGER NOT NULL CHECK (vat_rate_bps BETWEEN 0 AND 10000),
  value_excluding_vat_cents INTEGER NOT NULL CHECK (value_excluding_vat_cents >= 0),
  vat_cents INTEGER NOT NULL CHECK (vat_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0)
) STRICT;

CREATE TRIGGER tax_invoices_no_update
BEFORE UPDATE ON tax_invoices
BEGIN
  SELECT RAISE(ABORT, 'Tax invoices cannot be changed.');
END;

CREATE TRIGGER tax_invoices_no_delete
BEFORE DELETE ON tax_invoices
BEGIN
  SELECT RAISE(ABORT, 'Tax invoices cannot be deleted.');
END;
