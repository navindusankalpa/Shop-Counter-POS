import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { BackupStatus } from '../shared/backup';
import { formatDateTime } from './format';
import { ErrorAlert, SuccessAlert } from './alerts';

type Notice = { readonly kind: 'error' | 'success'; readonly message: string };

export function BackupsCard(): React.JSX.Element {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const result = await window.pos.backupGetStatus();
      if (result.ok) {
        setStatus(result.data);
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

  async function run(action: () => Promise<{ readonly ok: boolean; readonly error?: { readonly message: string } }>, success: string): Promise<void> {
    setNotice(null);
    setBusy(true);
    try {
      const result = await action();
      if (result.ok) {
        setNotice({ kind: 'success', message: success });
        await load();
      } else {
        setNotice({ kind: 'error', message: result.error?.message ?? 'The change could not be saved.' });
      }
    } catch {
      setNotice({ kind: 'error', message: 'The secure connection to the app is unavailable. Please try again.' });
    } finally {
      setBusy(false);
    }
  }

  async function chooseFolder(): Promise<void> {
    setNotice(null);
    try {
      const chosen = await window.pos.backupChooseFolder();
      if (!chosen.ok) {
        setNotice({ kind: 'error', message: chosen.error.message });
        return;
      }
      if (chosen.data.cancelled || chosen.data.path === null) {
        return;
      }
      await run(() => window.pos.backupSetSecondaryFolder({ action: 'use-chosen' }), 'Second backup folder saved.');
    } catch {
      setNotice({ kind: 'error', message: 'The secure connection to the app is unavailable. Please try again.' });
    }
  }

  return (
    <section className="card" aria-labelledby="backups-heading">
      <h2 className="section-title" id="backups-heading">
        Backups
      </h2>
      <p className="card-lead">
        A backup is made every business day and at every day close. The newest 30 are kept in each folder.
        A second folder, such as a USB drive, gets a copy of every backup.
      </p>

      {loadError !== null && <ErrorAlert message={loadError} />}
      {notice !== null && notice.kind === 'error' && <ErrorAlert message={notice.message} />}
      {notice !== null && notice.kind === 'success' && <SuccessAlert message={notice.message} />}

      {status !== null && (
        <>
          {status.warnings.map((warning) => (
            <div className="alert alert-error" role="status" key={warning}>
              <span className="material-symbols-outlined" aria-hidden="true">warning</span>
              <span>{warning}</span>
            </div>
          ))}
          <PassphraseSection status={status} onChanged={load} />
          <p className="card-lead">
            Last good backup:{' '}
            <strong>{status.lastGoodBackupAt === null ? 'none yet' : formatDateTime(status.lastGoodBackupAt)}</strong>
          </p>
          <p className="card-lead">
            Main folder: <strong>{status.primaryDir}</strong>
          </p>
          <p className="card-lead">
            Second folder:{' '}
            <strong>
              {status.secondaryDir === null
                ? 'not set'
                : `${status.secondaryDir} (${status.secondaryAvailable ? 'connected' : 'not connected'})`}
            </strong>
          </p>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void run(() => window.pos.backupCreate(), 'Backup saved.')}
            >
              <span className="material-symbols-outlined" aria-hidden="true">backup</span>
              Back up now
            </button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void chooseFolder()}>
              <span className="material-symbols-outlined" aria-hidden="true">usb</span>
              {status.secondaryDir === null ? 'Choose second folder' : 'Change second folder'}
            </button>
            {status.secondaryDir !== null && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() =>
                  void run(() => window.pos.backupSetSecondaryFolder({ action: 'remove' }), 'Second backup folder removed.')
                }
              >
                Stop using second folder
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

const CONNECTION_MESSAGE = 'The secure connection to the app is unavailable. Please try again.';

function PassphraseSection({
  status,
  onChanged,
}: {
  readonly status: BackupStatus;
  readonly onChanged: () => Promise<void>;
}): React.JSX.Element {
  const [changing, setChanging] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [unlockPassphrase, setUnlockPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  function clearForm(): void {
    setPassphrase('');
    setConfirm('');
    setOwnerPassword('');
    setUnlockPassphrase('');
  }

  async function setNewPassphrase(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    if (passphrase.trim().length < 12) {
      setError('The backup passphrase must be at least 12 characters.');
      return;
    }
    if (passphrase !== confirm) {
      setError('The two passphrases do not match.');
      return;
    }
    if (ownerPassword === '') {
      setError('Enter the Owner password.');
      return;
    }
    setBusy(true);
    try {
      const result = await window.pos.backupSetPassphrase({ ownerPassword, passphrase });
      if (result.ok) {
        clearForm();
        setChanging(false);
        setSuccess('Backup passphrase saved. New backups are encrypted with it.');
        await onChanged();
      } else {
        setError(result.error.message);
      }
    } catch {
      setError(CONNECTION_MESSAGE);
    } finally {
      setBusy(false);
    }
  }

  async function unlock(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      const result = await window.pos.backupUnlock({ passphrase: unlockPassphrase });
      if (result.ok) {
        clearForm();
        setSuccess('Backups are unlocked on this PC.');
        await onChanged();
      } else {
        setError(result.error.message);
      }
    } catch {
      setError(CONNECTION_MESSAGE);
    } finally {
      setBusy(false);
    }
  }

  const heading = (
    <h3 className="section-title" id="backup-passphrase-heading">
      Backup passphrase
    </h3>
  );

  if (status.encryption === 'locked') {
    return (
      <section className="card inner-card" aria-labelledby="backup-passphrase-heading">
        {heading}
        <p className="card-lead">
          Backups are encrypted, and this PC does not have the key. Enter the backup passphrase to unlock them here.
        </p>
        {error !== null && <ErrorAlert message={error} />}
        {success !== null && <SuccessAlert message={success} />}
        <form className="form-stack" onSubmit={(event) => void unlock(event)} noValidate>
          <div className="field">
            <label htmlFor="backup-unlock-passphrase">Backup passphrase</label>
            <input
              id="backup-unlock-passphrase"
              className="input"
              type="password"
              autoComplete="off"
              value={unlockPassphrase}
              disabled={busy}
              onChange={(event) => setUnlockPassphrase(event.target.value)}
            />
          </div>
          <div className="form-actions">
            <button className="btn btn-primary" type="submit" disabled={busy || unlockPassphrase === ''}>
              {busy ? 'Unlocking.' : 'Unlock backups on this PC'}
            </button>
          </div>
        </form>
      </section>
    );
  }

  const showForm = status.encryption === 'none' || changing;
  return (
    <section className="card inner-card" aria-labelledby="backup-passphrase-heading">
      {heading}
      <p className="card-lead">
        {status.encryption === 'ready'
          ? 'Backups are encrypted with this passphrase. Older backups keep the passphrase they were made with.'
          : 'Backups are not made until a passphrase is set. Write it down and keep it somewhere safe: without it, the backups cannot be opened.'}
      </p>
      {error !== null && <ErrorAlert message={error} />}
      {success !== null && <SuccessAlert message={success} />}
      {status.encryption === 'ready' && !changing && (
        <div className="form-actions">
          <button type="button" className="btn btn-secondary" onClick={() => setChanging(true)}>
            Change passphrase
          </button>
        </div>
      )}
      {showForm && (
        <form className="form-stack" onSubmit={(event) => void setNewPassphrase(event)} noValidate>
          <div className="form-grid-two">
            <div className="field">
              <label htmlFor="backup-passphrase">New backup passphrase</label>
              <input
                id="backup-passphrase"
                className="input"
                type="password"
                autoComplete="off"
                value={passphrase}
                disabled={busy}
                onChange={(event) => setPassphrase(event.target.value)}
              />
              <span className="hint">At least 12 characters. Use a phrase you can remember.</span>
            </div>
            <div className="field">
              <label htmlFor="backup-passphrase-confirm">Type it again</label>
              <input
                id="backup-passphrase-confirm"
                className="input"
                type="password"
                autoComplete="off"
                value={confirm}
                disabled={busy}
                onChange={(event) => setConfirm(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="backup-owner-password">Owner password</label>
              <input
                id="backup-owner-password"
                className="input"
                type="password"
                autoComplete="off"
                value={ownerPassword}
                disabled={busy}
                onChange={(event) => setOwnerPassword(event.target.value)}
              />
            </div>
          </div>
          <div className="form-actions">
            {status.encryption === 'ready' && (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setChanging(false)}>
                Cancel
              </button>
            )}
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? 'Saving.' : status.encryption === 'ready' ? 'Save new passphrase' : 'Set backup passphrase'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}