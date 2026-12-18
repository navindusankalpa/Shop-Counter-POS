-- Units offered when adding a product. Shops can add their own; the defaults are seeded here.
-- Units already used by products are added too, so existing products keep a valid unit.
CREATE TABLE units (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(trim(name)) BETWEEN 1 AND 20),
  created_at TEXT NOT NULL
) STRICT;

INSERT INTO units (name, created_at) VALUES
  ('Kg', '2026-12-18T00:00:00.000Z'),
  ('g', '2026-12-18T00:00:00.000Z'),
  ('mL', '2026-12-18T00:00:00.000Z'),
  ('L', '2026-12-18T00:00:00.000Z'),
  ('pcs', '2026-12-18T00:00:00.000Z');

INSERT OR IGNORE INTO units (name, created_at)
  SELECT DISTINCT trim(unit), '2026-12-18T00:00:00.000Z'
  FROM products
  WHERE length(trim(unit)) BETWEEN 1 AND 20;
