import { useState, type FormEvent } from 'react';
import { ErrorAlert, SuccessAlert } from './alerts';

type Notice = { readonly kind: 'error'; readonly message: string } | { readonly kind: 'success'; readonly message: string };

export function RestoreBackupCard(): React.JSX.Element {
  const [filePath, setFilePath] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  async function chooseFile(): Promise<void> {
    setNotice(null);
    try {
      const result = await window.pos.backupChooseRestoreFile();
      if (!result.ok) {
        setNotice({ kind: 'error', message: result.error.message });
      } else if (!result.data.cancelled && result.data.path !== null) {
        setFilePath(result.data.path);
      }
    } catch {
      setNotice({ kind: 'error', message: 'The secure connection to the app is unavailable. Please try again.' });
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (filePath === null) {
      return;
    }
    setNotice(null);
    setBusy(true);
    try {
      const result = await window.pos.backupRestore({ password, passphrase });
      if (result.ok) {
        setNotice({
          kind: 'success',
          message: `Restarting Shop Counter POS to finish the restore. A safety backup of the current data was saved as ${result.data.safetyBackupName}.`,
        });
      } else {
        setNotice({ kind: 'error', message: result.error.message });
        setBusy(false);
      }
    } catch {
      setNotice({ kind: 'error', message: 'The secure connection to the app is unavailable. Please try again.' });
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-labelledby="restore-heading">
      <h2 className="section-title" id="restore-heading">
        Restore a backup
      </h2>
      <p className="card-lead">
        Restoring replaces all current data with the chosen backup. A safety backup of the current data is
        taken first, and the app restarts to finish. Only the Owner can restore.
      </p>

      {notice !== null && notice.kind === 'error' && <ErrorAlert message={notice.message} />}
      {notice !== null && notice.kind === 'success' && <SuccessAlert message={notice.message} />}

      <form className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <div className="form-actions">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void chooseFile()}>
            <span className="material-symbols-outlined" aria-hidden="true">folder_open</span>
            Choose backup file
          </button>
        </div>
        <p className="card-lead">
          {filePath === null ? 'No file chosen.' : <>Chosen file: <strong>{filePath}</strong></>}
        </p>

        <div className="field">
          <label htmlFor="restore-passphrase">Backup passphrase</label>
          <input
            id="restore-passphrase"
            className="input"
            type="password"
            autoComplete="off"
            value={passphrase}
            disabled={busy}
            onChange={(event) => setPassphrase(event.target.value)}
          />
          <span className="hint">The passphrase the backup was made with. After a restore, new backups on this PC use it.</span>
        </div>

        <div className="field">
          <label htmlFor="restore-password">Owner password</label>
          <input
            id="restore-password"
            className="input"
            type="password"
            autoComplete="off"
            value={password}
            disabled={busy}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>

        <div className="field">
          <label className="checkbox-row" htmlFor="restore-confirm">
            <input
              id="restore-confirm"
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span>I understand that current data will be replaced by this backup.</span>
          </label>
        </div>

        <div className="form-actions">
          <button
            className="btn btn-primary"
            type="submit"
            disabled={busy || filePath === null || password.length === 0 || passphrase.length === 0 || !confirmed}
          >
            <span className="material-symbols-outlined" aria-hidden="true">restore</span>
            {busy ? 'Restoring.' : 'Restore and restart'}
          </button>
        </div>
      </form>
    </section>
  );
}
