-- When the bill was started (its first item), so the receipt history can show start and end times.
-- Older bills have no start time recorded.
ALTER TABLE sales ADD COLUMN bill_started_at TEXT
  CHECK (bill_started_at IS NULL OR length(bill_started_at) BETWEEN 1 AND 40);
