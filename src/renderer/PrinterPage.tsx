import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { AuthUser } from '../shared/auth';
import {
  SERIAL_BAUD_RATES,
  type PrinterConnectionType,
  type PrinterSettingsInput,
  type PrinterSettingsView,
} from '../shared/printing';
import { formatDateTime } from './format';

interface FormState {
  readonly connectionType: PrinterConnectionType;
  readonly windowsPrinterName: string;
  readonly networkHost: string;
  readonly networkPort: string;
  readonly serialPath: string;
  readonly serialBaudRate: string;
  readonly paperWidthMm: '58' | '80';
  readonly drawerPin: '0' | '1';
  readonly drawerPulseOn: string;
  readonly drawerPulseOff: string;
  readonly openDrawerAfterCashSale: boolean;
}

const CONNECTION_LABELS: Readonly<Record<PrinterConnectionType, string>> = {
  none: 'No printer',
  windows: 'Windows printer (USB or installed)',
  network: 'Network printer (IP address)',
  serial: 'Serial printer (COM port)',
};

function toForm(settings: PrinterSettingsView): FormState {
  return {
    connectionType: settings.connectionType,
    windowsPrinterName: settings.windowsPrinterName,
    networkHost: settings.networkHost,
    networkPort: String(settings.networkPort),
    serialPath: settings.serialPath,
    serialBaudRate: String(settings.serialBaudRate),
    paperWidthMm: settings.paperWidthMm === 58 ? '58' : '80',
    drawerPin: settings.drawerPin === 1 ? '1' : '0',
    drawerPulseOn: String(settings.drawerPulseOn),
    drawerPulseOff: String(settings.drawerPulseOff),
    openDrawerAfterCashSale: settings.openDrawerAfterCashSale,
  };
}

function toInput(form: FormState): PrinterSettingsInput {
  return {
    connectionType: form.connectionType,
    windowsPrinterName: form.windowsPrinterName.trim(),
    networkHost: form.networkHost.trim(),
    networkPort: Number(form.networkPort),
    serialPath: form.serialPath.trim().toUpperCase(),
    serialBaudRate: Number(form.serialBaudRate),
    paperWidthMm: form.paperWidthMm === '58' ? 58 : 80,
    drawerPin: form.drawerPin === '1' ? 1 : 0,
    drawerPulseOn: Number(form.drawerPulseOn),
    drawerPulseOff: Number(form.drawerPulseOff),
    openDrawerAfterCashSale: form.openDrawerAfterCashSale,
  };
}

function Alert({
  kind,
  message,
}: {
  readonly kind: 'error' | 'success';
  readonly message: string;
}): React.JSX.Element {
  return (
    <div className={kind === 'error' ? 'alert alert-error' : 'alert alert-success'} role={kind === 'error' ? 'alert' : 'status'}>
      <span className="material-symbols-outlined" aria-hidden="true">
        {kind === 'error' ? 'error' : 'check_circle'}
      </span>
      <span>{message}</span>
    </div>
  );
}

export function PrinterPage({ actor }: { readonly actor: AuthUser }): React.JSX.Element {
  const [settings, setSettings] = useState<PrinterSettingsView | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [printers, setPrinters] = useState<string[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const result = await window.pos.printingGetSettings();
      if (result.ok) {
        setSettings(result.data);
        setForm(toForm(result.data));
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

  function update<K extends keyof FormState>(key: K, value: FormState[K]): void {
    setForm((current) => (current === null ? current : { ...current, [key]: value }));
  }

  async function findPrinters(): Promise<void> {
    setError(null);
    setSuccess(null);
    setBusy('find');
    try {
      const result = await window.pos.printingListWindowsPrinters();
      if (result.ok) {
        setPrinters(result.data);
        setSuccess(
          result.data.length === 0
            ? 'Windows reports no installed printers.'
            : `Found ${result.data.length} printer(s).`,
        );
      } else {
        setError(result.error.message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setBusy(null);
    }
  }

  async function handleSave(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (form === null) {
      return;
    }
    setError(null);
    setSuccess(null);
    setBusy('save');
    try {
      const result = await window.pos.printingUpdateSettings(toInput(form));
      if (result.ok) {
        setSettings(result.data);
        setForm(toForm(result.data));
        setSuccess('Printer settings saved.');
      } else {
        setError(result.error.message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setBusy(null);
    }
  }

  async function runTestPage(): Promise<void> {
    setError(null);
    setSuccess(null);
    setBusy('test');
    try {
      const result = await window.pos.printingTestPage();
      if (result.ok) {
        setSuccess('Test page sent. Check that it printed, with its barcode.');
      } else {
        setError(result.error.message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setBusy(null);
    }
  }

  async function runOpenDrawer(): Promise<void> {
    setError(null);
    setSuccess(null);
    setBusy('drawer');
    try {
      const result = await window.pos.printingOpenDrawer();
      if (result.ok) {
        setSuccess('Drawer open command sent.');
      } else {
        setError(result.error.message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setBusy(null);
    }
  }

  if (loadError !== null) {
    return (
      <div className="page">
        <div className="page-header">
          <div>
            <h1>Printer</h1>
          </div>
        </div>
        <div className="card">
          <Alert kind="error" message={loadError} />
          <div className="form-actions">
            <button type="button" className="btn btn-secondary" onClick={() => void load()}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (settings === null || form === null) {
    return (
      <div className="page">
        <div className="page-header">
          <div>
            <h1>Printer</h1>
          </div>
        </div>
        <div className="card">
          <p className="card-lead">Loading printer settings…</p>
        </div>
      </div>
    );
  }

  const connection = form.connectionType;
  const knownWindowsPrinter = printers.includes(form.windowsPrinterName) || form.windowsPrinterName === '';

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Printer</h1>
          <p>
            Receipts, day summaries and the cash drawer. Connect a Bixolon or other ESC/POS
            thermal printer, then send a test page to check it. Signed in as {actor.name}.
          </p>
        </div>
      </div>

      {error !== null && <Alert kind="error" message={error} />}
      {success !== null && <Alert kind="success" message={success} />}

      <form className="form-stack" onSubmit={(event) => void handleSave(event)} noValidate>
        <section className="card" aria-labelledby="printer-connection-heading">
          <h2 className="section-title" id="printer-connection-heading">
            Connection
          </h2>
          <div className="form-grid-two">
            <div className="field field-span">
              <label htmlFor="printer-connection">Connection type</label>
              <select
                id="printer-connection"
                className="input"
                value={connection}
                onChange={(event) => update('connectionType', event.target.value as PrinterConnectionType)}
              >
                {(Object.keys(CONNECTION_LABELS) as PrinterConnectionType[]).map((type) => (
                  <option key={type} value={type}>
                    {CONNECTION_LABELS[type]}
                  </option>
                ))}
              </select>
            </div>

            {connection === 'windows' && (
              <div className="field field-span">
                <label htmlFor="printer-windows-name">Windows printer</label>
                <div className="helper-row">
                  <select
                    id="printer-windows-name"
                    className="input"
                    value={form.windowsPrinterName}
                    onChange={(event) => update('windowsPrinterName', event.target.value)}
                  >
                    <option value="">Choose a printer</option>
                    {!knownWindowsPrinter && (
                      <option value={form.windowsPrinterName}>{form.windowsPrinterName}</option>
                    )}
                    {printers.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy !== null}
                    onClick={() => void findPrinters()}
                  >
                    {busy === 'find' ? 'Finding…' : 'Find printers'}
                  </button>
                </div>
                <span className="hint">
                  Printers installed in Windows. Use the printer&apos;s RAW or driver queue for ESC/POS.
                </span>
              </div>
            )}

            {connection === 'network' && (
              <>
                <div className="field">
                  <label htmlFor="printer-network-host">Network address</label>
                  <input
                    id="printer-network-host"
                    className="input"
                    spellCheck={false}
                    placeholder="192.168.1.50"
                    value={form.networkHost}
                    onChange={(event) => update('networkHost', event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="printer-network-port">Port</label>
                  <input
                    id="printer-network-port"
                    className="input"
                    inputMode="numeric"
                    value={form.networkPort}
                    onChange={(event) => update('networkPort', event.target.value)}
                  />
                  <span className="hint">Usually 9100.</span>
                </div>
              </>
            )}

            {connection === 'serial' && (
              <>
                <div className="field">
                  <label htmlFor="printer-serial-port">Serial port</label>
                  <input
                    id="printer-serial-port"
                    className="input"
                    spellCheck={false}
                    placeholder="COM3"
                    value={form.serialPath}
                    onChange={(event) => update('serialPath', event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="printer-serial-baud">Baud rate</label>
                  <select
                    id="printer-serial-baud"
                    className="input"
                    value={form.serialBaudRate}
                    onChange={(event) => update('serialBaudRate', event.target.value)}
                  >
                    {SERIAL_BAUD_RATES.map((rate) => (
                      <option key={rate} value={String(rate)}>
                        {rate}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}
          </div>
        </section>

        <section className="card" aria-labelledby="printer-paper-heading">
          <h2 className="section-title" id="printer-paper-heading">
            Paper and drawer
          </h2>
          <div className="form-grid-two">
            <div className="field">
              <label htmlFor="printer-paper-width">Paper width</label>
              <select
                id="printer-paper-width"
                className="input"
                value={form.paperWidthMm}
                onChange={(event) => update('paperWidthMm', event.target.value === '58' ? '58' : '80')}
              >
                <option value="80">80 mm (48 characters)</option>
                <option value="58">58 mm (32 characters)</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="printer-drawer-pin">Drawer connector pin</label>
              <select
                id="printer-drawer-pin"
                className="input"
                value={form.drawerPin}
                onChange={(event) => update('drawerPin', event.target.value === '1' ? '1' : '0')}
              >
                <option value="0">Pin 2 (most drawers)</option>
                <option value="1">Pin 5</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="printer-pulse-on">Pulse on time</label>
              <input
                id="printer-pulse-on"
                className="input"
                inputMode="numeric"
                value={form.drawerPulseOn}
                onChange={(event) => update('drawerPulseOn', event.target.value)}
              />
              <span className="hint">Units of 2 ms. The default 25 is about 50 ms.</span>
            </div>
            <div className="field">
              <label htmlFor="printer-pulse-off">Pulse off time</label>
              <input
                id="printer-pulse-off"
                className="input"
                inputMode="numeric"
                value={form.drawerPulseOff}
                onChange={(event) => update('drawerPulseOff', event.target.value)}
              />
              <span className="hint">Units of 2 ms. The default 250 is about 500 ms.</span>
            </div>
            <div className="field field-span">
              <label className="checkbox-row" htmlFor="printer-drawer-after-sale">
                <input
                  id="printer-drawer-after-sale"
                  type="checkbox"
                  checked={form.openDrawerAfterCashSale}
                  onChange={(event) => update('openDrawerAfterCashSale', event.target.checked)}
                />
                <span>Open the drawer after a cash or split sale is saved</span>
              </label>
            </div>
          </div>
          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={busy !== null}>
              <span className="material-symbols-outlined" aria-hidden="true">
                save
              </span>
              {busy === 'save' ? 'Saving…' : 'Save printer settings'}
            </button>
          </div>
        </section>
      </form>

      <section className="card" aria-labelledby="printer-tests-heading">
        <h2 className="section-title" id="printer-tests-heading">
          Check the printer
        </h2>
        <p className="card-lead">
          Last changed {formatDateTime(settings.updatedAt)}
          {settings.updatedByName !== null ? ` by ${settings.updatedByName}` : ''}.
        </p>
        <div className="form-actions">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy !== null || connection === 'none'}
            onClick={() => void runTestPage()}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              receipt
            </span>
            {busy === 'test' ? 'Printing…' : 'Print test page'}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy !== null || connection === 'none'}
            onClick={() => void runOpenDrawer()}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              point_of_sale
            </span>
            {busy === 'drawer' ? 'Sending…' : 'Open cash drawer'}
          </button>
        </div>
        <p className="hint">
          Opening the drawer by hand is recorded in the activity log. The drawer opens only if its
          cable is connected to the printer.
        </p>
      </section>
    </div>
  );
}
