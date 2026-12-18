CREATE TABLE backup_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  secondary_dir TEXT,
  updated_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id)
) STRICT;

INSERT INTO backup_settings (id, secondary_dir, updated_at, updated_by)
VALUES (1, NULL, '1970-01-01T00:00:00.000Z', NULL);

CREATE TABLE backup_log (
  id INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('daily', 'manual', 'day-close', 'pre-update', 'pre-restore')),
  folder TEXT NOT NULL CHECK (folder IN ('primary', 'secondary')),
  file_path TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  verified INTEGER NOT NULL CHECK (verified IN (0, 1))
) STRICT;

CREATE INDEX backup_log_created ON backup_log (created_at);
