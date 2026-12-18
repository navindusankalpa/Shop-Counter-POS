CREATE TABLE printer_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  connection_type TEXT NOT NULL DEFAULT 'none' CHECK (
    connection_type IN ('none', 'windows', 'network', 'serial')
  ),
  windows_printer_name TEXT NOT NULL DEFAULT '' CHECK (length(windows_printer_name) <= 200),
  network_host TEXT NOT NULL DEFAULT '' CHECK (length(network_host) <= 255),
  network_port INTEGER NOT NULL DEFAULT 9100 CHECK (network_port BETWEEN 1 AND 65535),
  serial_path TEXT NOT NULL DEFAULT '' CHECK (length(serial_path) <= 64),
  serial_baud_rate INTEGER NOT NULL DEFAULT 9600 CHECK (
    serial_baud_rate IN (9600, 19200, 38400, 57600, 115200)
  ),
  paper_width_mm INTEGER NOT NULL DEFAULT 80 CHECK (paper_width_mm IN (58, 80)),
  drawer_pin INTEGER NOT NULL DEFAULT 0 CHECK (drawer_pin IN (0, 1)),
  drawer_pulse_on INTEGER NOT NULL DEFAULT 25 CHECK (drawer_pulse_on BETWEEN 0 AND 255),
  drawer_pulse_off INTEGER NOT NULL DEFAULT 250 CHECK (drawer_pulse_off BETWEEN 0 AND 255),
  open_drawer_after_cash_sale INTEGER NOT NULL DEFAULT 0 CHECK (
    open_drawer_after_cash_sale IN (0, 1)
  ),
  updated_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users (id) ON DELETE RESTRICT,
  CHECK (
    connection_type <> 'network' OR length(trim(network_host)) > 0
  ),
  CHECK (
    connection_type <> 'serial' OR length(trim(serial_path)) > 0
  ),
  CHECK (
    connection_type <> 'windows' OR length(trim(windows_printer_name)) > 0
  )
) STRICT;

INSERT INTO printer_settings (id, updated_at) VALUES (1, '2026-01-01T00:00:00.000Z');

CREATE TRIGGER printer_settings_no_delete
BEFORE DELETE ON printer_settings
BEGIN
  SELECT RAISE(ABORT, 'Printer settings cannot be deleted.');
END;
