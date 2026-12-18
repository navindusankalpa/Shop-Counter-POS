CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(trim(name)) BETWEEN 1 AND 60),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(trim(name)) BETWEEN 1 AND 100),
  phone TEXT NOT NULL DEFAULT ''
    CHECK (length(phone) <= 30),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  receipt_name TEXT NOT NULL CHECK (length(trim(receipt_name)) BETWEEN 1 AND 32),
  barcode TEXT CHECK (
    barcode IS NULL OR (
      length(barcode) BETWEEN 4 AND 64
      AND instr(barcode, ' ') = 0
      AND NOT (
        barcode GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]-[0-9A-Za-z][0-9A-Za-z][0-9A-Za-z][0-9A-Za-z]'
      )
    )
  ),
  category_id INTEGER NOT NULL REFERENCES categories (id) ON DELETE RESTRICT,
  unit TEXT NOT NULL DEFAULT 'pcs' CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  weighed INTEGER NOT NULL DEFAULT 0 CHECK (weighed IN (0, 1)),
  cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  vat_exempt INTEGER NOT NULL DEFAULT 0 CHECK (vat_exempt IN (0, 1)),
  low_stock_level_thousandths INTEGER NOT NULL DEFAULT 0
    CHECK (low_stock_level_thousandths >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (weighed = 1 OR low_stock_level_thousandths % 1000 = 0)
) STRICT;

CREATE UNIQUE INDEX products_barcode_unique ON products (barcode) WHERE barcode IS NOT NULL;
CREATE INDEX products_name_idx ON products (name COLLATE NOCASE);
CREATE INDEX products_category_idx ON products (category_id);

CREATE TABLE goods_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_id INTEGER REFERENCES suppliers (id) ON DELETE RESTRICT,
  reference TEXT NOT NULL DEFAULT '' CHECK (length(reference) <= 60),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  total_cost_cents INTEGER NOT NULL CHECK (total_cost_cents >= 0),
  received_at TEXT NOT NULL,
  received_by INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX goods_receipts_received_at_idx ON goods_receipts (received_at);

CREATE TABLE goods_receipt_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_id INTEGER NOT NULL REFERENCES goods_receipts (id) ON DELETE RESTRICT,
  product_id INTEGER NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  quantity_thousandths INTEGER NOT NULL CHECK (quantity_thousandths > 0),
  unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
  line_total_cents INTEGER NOT NULL CHECK (line_total_cents >= 0),
  UNIQUE (receipt_id, product_id)
) STRICT;

CREATE INDEX goods_receipt_lines_receipt_idx ON goods_receipt_lines (receipt_id);
CREATE INDEX goods_receipt_lines_product_idx ON goods_receipt_lines (product_id);

CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  at TEXT NOT NULL,
  movement_type TEXT NOT NULL CHECK (
    movement_type IN ('goods_received', 'adjustment', 'sale', 'return', 'opening')
  ),
  quantity_change_thousandths INTEGER NOT NULL CHECK (quantity_change_thousandths <> 0),
  unit_cost_cents INTEGER CHECK (unit_cost_cents IS NULL OR unit_cost_cents >= 0),
  goods_receipt_line_id INTEGER REFERENCES goods_receipt_lines (id) ON DELETE RESTRICT,
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  user_id INTEGER REFERENCES users (id) ON DELETE RESTRICT,
  CHECK (movement_type <> 'adjustment' OR length(trim(reason)) > 0),
  CHECK (movement_type <> 'goods_received' OR goods_receipt_line_id IS NOT NULL),
  CHECK (movement_type = 'goods_received' OR goods_receipt_line_id IS NULL)
) STRICT;

CREATE INDEX stock_movements_product_idx ON stock_movements (product_id);
CREATE INDEX stock_movements_receipt_line_idx ON stock_movements (goods_receipt_line_id);
