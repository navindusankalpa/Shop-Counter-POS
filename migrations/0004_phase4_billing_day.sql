CREATE TABLE counters (
  name TEXT PRIMARY KEY CHECK (length(trim(name)) BETWEEN 1 AND 30),
  value INTEGER NOT NULL CHECK (value >= 0)
) STRICT;

INSERT INTO counters (name, value) VALUES ('bill', 0);

CREATE TABLE business_days (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_date TEXT NOT NULL CHECK (
    business_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  ),
  opened_at TEXT NOT NULL,
  opened_by INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  opening_cash_cents INTEGER NOT NULL CHECK (opening_cash_cents >= 0),
  is_open INTEGER NOT NULL DEFAULT 1 CHECK (is_open IN (0, 1)),
  closed_at TEXT,
  closed_by INTEGER REFERENCES users (id) ON DELETE RESTRICT,
  expected_cash_cents INTEGER,
  counted_cash_cents INTEGER CHECK (counted_cash_cents IS NULL OR counted_cash_cents >= 0),
  difference_cents INTEGER,
  close_note TEXT NOT NULL DEFAULT '' CHECK (length(close_note) <= 300),
  sales_count INTEGER CHECK (sales_count IS NULL OR sales_count >= 0),
  total_sales_cents INTEGER CHECK (total_sales_cents IS NULL OR total_sales_cents >= 0),
  cash_sales_cents INTEGER CHECK (cash_sales_cents IS NULL OR cash_sales_cents >= 0),
  card_sales_cents INTEGER CHECK (card_sales_cents IS NULL OR card_sales_cents >= 0),
  paid_in_cents INTEGER CHECK (paid_in_cents IS NULL OR paid_in_cents >= 0),
  paid_out_cents INTEGER CHECK (paid_out_cents IS NULL OR paid_out_cents >= 0),
  CHECK (
    (is_open = 1 AND closed_at IS NULL AND closed_by IS NULL
      AND expected_cash_cents IS NULL AND counted_cash_cents IS NULL
      AND difference_cents IS NULL AND sales_count IS NULL
      AND total_sales_cents IS NULL AND cash_sales_cents IS NULL
      AND card_sales_cents IS NULL AND paid_in_cents IS NULL AND paid_out_cents IS NULL)
    OR
    (is_open = 0 AND closed_at IS NOT NULL AND closed_by IS NOT NULL
      AND expected_cash_cents IS NOT NULL AND counted_cash_cents IS NOT NULL
      AND difference_cents IS NOT NULL AND sales_count IS NOT NULL
      AND total_sales_cents IS NOT NULL AND cash_sales_cents IS NOT NULL
      AND card_sales_cents IS NOT NULL AND paid_in_cents IS NOT NULL
      AND paid_out_cents IS NOT NULL)
  ),
  CHECK (difference_cents IS NULL OR difference_cents = 0 OR length(trim(close_note)) > 0),
  CHECK (
    difference_cents IS NULL
    OR expected_cash_cents IS NULL
    OR difference_cents = counted_cash_cents - expected_cash_cents
  )
) STRICT;

CREATE UNIQUE INDEX business_days_single_open ON business_days (is_open) WHERE is_open = 1;
CREATE INDEX business_days_opened_at_idx ON business_days (opened_at);

CREATE TRIGGER business_days_closed_immutable
BEFORE UPDATE ON business_days
WHEN OLD.is_open = 0
BEGIN
  SELECT RAISE(ABORT, 'A closed business day cannot be changed.');
END;

CREATE TRIGGER business_days_no_delete
BEFORE DELETE ON business_days
BEGIN
  SELECT RAISE(ABORT, 'Business days are never deleted.');
END;

CREATE TABLE cash_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_day_id INTEGER NOT NULL REFERENCES business_days (id) ON DELETE RESTRICT,
  at TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 200),
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX cash_movements_day_idx ON cash_movements (business_day_id);

CREATE TABLE held_bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  open_slot INTEGER CHECK (open_slot IS NULL OR open_slot = 1),
  label TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 60),
  items_json TEXT NOT NULL CHECK (json_valid(items_json) AND json_type(items_json) = 'array'),
  bill_discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (bill_discount_cents >= 0),
  created_by INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  held_at TEXT,
  CHECK (
    (open_slot = 1 AND held_at IS NULL)
    OR (open_slot IS NULL AND held_at IS NOT NULL)
  )
) STRICT;

CREATE UNIQUE INDEX held_bills_single_open ON held_bills (open_slot);
CREATE INDEX held_bills_held_at_idx ON held_bills (held_at);

CREATE TABLE sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_number TEXT NOT NULL UNIQUE CHECK (length(bill_number) BETWEEN 3 AND 20),
  check_code TEXT NOT NULL CHECK (
    length(check_code) = 4
    AND check_code GLOB '[2-9A-HJ-KM-NP-Z][2-9A-HJ-KM-NP-Z][2-9A-HJ-KM-NP-Z][2-9A-HJ-KM-NP-Z]'
  ),
  client_request_id TEXT NOT NULL UNIQUE CHECK (length(trim(client_request_id)) BETWEEN 1 AND 100),
  business_day_id INTEGER NOT NULL REFERENCES business_days (id) ON DELETE RESTRICT,
  cashier_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  cashier_name TEXT NOT NULL CHECK (length(trim(cashier_name)) > 0),
  sold_at TEXT NOT NULL,
  shop_snapshot TEXT NOT NULL CHECK (json_valid(shop_snapshot)),
  vat_enabled INTEGER NOT NULL CHECK (vat_enabled IN (0, 1)),
  vat_rate_bps INTEGER NOT NULL CHECK (vat_rate_bps BETWEEN 0 AND 10000),
  vat_price_mode TEXT NOT NULL CHECK (vat_price_mode IN ('inclusive', 'exclusive')),
  vat_tin TEXT NOT NULL DEFAULT '',
  vat_branch_code TEXT NOT NULL DEFAULT '',
  gross_cents INTEGER NOT NULL CHECK (gross_cents >= 0),
  item_discount_cents INTEGER NOT NULL CHECK (item_discount_cents >= 0),
  bill_discount_cents INTEGER NOT NULL CHECK (bill_discount_cents >= 0),
  discount_total_cents INTEGER NOT NULL CHECK (discount_total_cents >= 0),
  net_cents INTEGER NOT NULL CHECK (net_cents >= 0),
  taxable_net_cents INTEGER NOT NULL CHECK (taxable_net_cents >= 0),
  vat_cents INTEGER NOT NULL CHECK (vat_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  value_excluding_vat_cents INTEGER NOT NULL CHECK (value_excluding_vat_cents >= 0),
  CHECK (discount_total_cents = item_discount_cents + bill_discount_cents),
  CHECK (total_cents = value_excluding_vat_cents + vat_cents),
  CHECK (vat_enabled = 1 OR vat_cents = 0)
) STRICT;

CREATE INDEX sales_day_idx ON sales (business_day_id);
CREATE INDEX sales_sold_at_idx ON sales (sold_at);

CREATE TRIGGER sales_no_update
BEFORE UPDATE ON sales
BEGIN
  SELECT RAISE(ABORT, 'Completed sales are never edited.');
END;

CREATE TRIGGER sales_no_delete
BEFORE DELETE ON sales
BEGIN
  SELECT RAISE(ABORT, 'Completed sales are never deleted.');
END;

CREATE TABLE sale_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales (id) ON DELETE RESTRICT,
  line_number INTEGER NOT NULL CHECK (line_number > 0),
  product_id INTEGER NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL CHECK (length(trim(product_name)) > 0),
  receipt_name TEXT NOT NULL CHECK (length(trim(receipt_name)) BETWEEN 1 AND 32),
  unit TEXT NOT NULL CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  weighed INTEGER NOT NULL CHECK (weighed IN (0, 1)),
  quantity_thousandths INTEGER NOT NULL CHECK (quantity_thousandths > 0),
  list_price_cents INTEGER NOT NULL CHECK (list_price_cents >= 0),
  paid_unit_price_cents INTEGER NOT NULL CHECK (paid_unit_price_cents >= 0),
  cost_cents INTEGER NOT NULL CHECK (cost_cents >= 0),
  gross_cents INTEGER NOT NULL CHECK (gross_cents >= 0),
  item_discount_cents INTEGER NOT NULL CHECK (item_discount_cents >= 0),
  bill_discount_cents INTEGER NOT NULL CHECK (bill_discount_cents >= 0),
  net_cents INTEGER NOT NULL CHECK (net_cents >= 0),
  vat_exempt INTEGER NOT NULL CHECK (vat_exempt IN (0, 1)),
  vat_cents INTEGER NOT NULL CHECK (vat_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  value_excluding_vat_cents INTEGER NOT NULL CHECK (value_excluding_vat_cents >= 0),
  CHECK (item_discount_cents <= gross_cents),
  CHECK (item_discount_cents + bill_discount_cents <= gross_cents),
  CHECK (net_cents = gross_cents - item_discount_cents - bill_discount_cents),
  CHECK (total_cents = value_excluding_vat_cents + vat_cents),
  UNIQUE (sale_id, line_number),
  UNIQUE (sale_id, product_id)
) STRICT;

CREATE INDEX sale_lines_sale_idx ON sale_lines (sale_id);
CREATE INDEX sale_lines_product_idx ON sale_lines (product_id);

CREATE TRIGGER sale_lines_no_update
BEFORE UPDATE ON sale_lines
BEGIN
  SELECT RAISE(ABORT, 'Completed sale lines are never edited.');
END;

CREATE TRIGGER sale_lines_no_delete
BEFORE DELETE ON sale_lines
BEGIN
  SELECT RAISE(ABORT, 'Completed sale lines are never deleted.');
END;

CREATE TABLE payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales (id) ON DELETE RESTRICT,
  method TEXT NOT NULL CHECK (method IN ('cash', 'card')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  tendered_cents INTEGER,
  change_cents INTEGER NOT NULL DEFAULT 0 CHECK (change_cents >= 0),
  created_at TEXT NOT NULL,
  CHECK (
    (method = 'card' AND tendered_cents IS NULL AND change_cents = 0)
    OR
    (method = 'cash' AND tendered_cents IS NOT NULL AND tendered_cents >= amount_cents
      AND change_cents = tendered_cents - amount_cents)
  ),
  UNIQUE (sale_id, method)
) STRICT;

CREATE INDEX payments_sale_idx ON payments (sale_id);

CREATE TRIGGER payments_no_update
BEFORE UPDATE ON payments
BEGIN
  SELECT RAISE(ABORT, 'Payments are never edited.');
END;

CREATE TRIGGER payments_no_delete
BEFORE DELETE ON payments
BEGIN
  SELECT RAISE(ABORT, 'Payments are never deleted.');
END;

CREATE TRIGGER stock_movements_never_negative
BEFORE INSERT ON stock_movements
WHEN (
  SELECT COALESCE(SUM(quantity_change_thousandths), 0)
  FROM stock_movements
  WHERE product_id = NEW.product_id
) + NEW.quantity_change_thousandths < 0
BEGIN
  SELECT RAISE(ABORT, 'Stock cannot go below zero.');
END;
