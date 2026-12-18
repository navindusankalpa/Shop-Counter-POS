import { useCallback, useEffect, useState } from 'react';
import type { UpdateChoice, UpdateStatus } from '../shared/update';
import { ErrorAlert, SuccessAlert } from './alerts';
import { formatDateTime } from './format';

interface UpdateController {
  readonly status: UpdateStatus | null;
  readonly loadError: string | null;
  readonly busy: boolean;
  readonly notice: { readonly kind: 'error' | 'success'; readonly message: string } | null;
  check(): Promise<void>;
  choose(choice: UpdateChoice): Promise<void>;
}

const CONNECTION_MESSAGE = 'The secure connection to the app is unavailable. Please try again.';

function useUpdates(): UpdateController {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<UpdateController['notice']>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      const result = await window.pos.updatesGetStatus();
      if (result.ok) {
        setStatus(result.data);
        setLoadError(null);
      } else {
        setLoadError(result.error.message);
      }
    } catch {
      setLoadError(CONNECTION_MESSAGE);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function check(): Promise<void> {
    setNotice(null);
    setBusy(true);
    try {
      const result = await window.pos.updatesCheck();
      if (result.ok) {
        setStatus(result.data);
      } else {
        setNotice({ kind: 'error', message: result.error.message });
      }
    } catch {
      setNotice({ kind: 'error', message: CONNECTION_MESSAGE });
    } finally {
      setBusy(false);
    }
  }

  async function choose(choice: UpdateChoice): Promise<void> {
    setNotice(null);
    setBusy(true);
    try {
      const result = await window.pos.updatesChoose({ choice });
      if (result.ok) {
        setStatus(result.data);
        setNotice({
          kind: 'success',
          message:
            choice === 'install-at-day-close'
              ? 'The update will install when the day is closed.'
              : choice === 'skip'
                ? 'This version is skipped. You will be told about the next one.'
                : 'Okay, you will be reminded later.',
        });
      } else {
        setNotice({ kind: 'error', message: result.error.message });
      }
    } catch {
      setNotice({ kind: 'error', message: CONNECTION_MESSAGE });
    } finally {
      setBusy(false);
    }
  }

  return { status, loadError, busy, notice, check, choose };
}

function stateText(status: UpdateStatus): string {
  if (status.message !== null) {
    return status.message;
  }
  switch (status.state) {
    case 'checking':
      return 'Checking for updates.';
    case 'downloading':
      return `Downloading version ${status.availableVersion ?? ''}.`;
    case 'ready':
      return `Version ${status.availableVersion ?? ''} is ready to install.`;
    case 'installing':
      return 'Installing the update. The app will restart.';
    default:
      return `You have the latest version (${status.currentVersion}).`;
  }
}

function ChoiceButtons({
  status,
  busy,
  onChoose,
}: {
  readonly status: UpdateStatus;
  readonly busy: boolean;
  readonly onChoose: (choice: UpdateChoice) => void;
}): React.JSX.Element | null {
  if (status.availableVersion === null || status.state !== 'ready') {
    return null;
  }
  if (status.security) {
    return (
      <p className="card-lead">
        This is a security update and must be installed. It installs when the day is closed, or at the next startup
        before sign-in. It cannot be skipped.
      </p>
    );
  }
  return (
    <div className="form-actions">
      <button type="button" className="btn btn-primary" disabled={busy || status.installAtDayClose} onClick={() => onChoose('install-at-day-close')}>
        {status.installAtDayClose ? 'Will install at day close' : 'Install at day close'}
      </button>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => onChoose('later')}>
        Later
      </button>
      {status.canSkip && (
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => onChoose('skip')}>
          Skip this version
        </button>
      )}
    </div>
  );
}

export function UpdatesCard(): React.JSX.Element {
  const updates = useUpdates();
  const { status } = updates;

  return (
    <section className="card" aria-labelledby="updates-heading">
      <h2 className="section-title" id="updates-heading">
        Updates
      </h2>
      <p className="card-lead">
        Updates download in the background and never restart the app during work. A normal update installs at day
        close only if you choose it. Nothing installs while a bill is open.
      </p>

      {updates.loadError !== null && <ErrorAlert message={updates.loadError} />}
      {updates.notice !== null && updates.notice.kind === 'error' && <ErrorAlert message={updates.notice.message} />}
      {updates.notice !== null && updates.notice.kind === 'success' && <SuccessAlert message={updates.notice.message} />}

      {status !== null && (
        <>
          <p className="card-lead">
            Installed version: <strong>{status.currentVersion}</strong>
            {status.lastCheckedAt !== null && <> · Last checked: <strong>{formatDateTime(status.lastCheckedAt)}</strong></>}
          </p>
          <p className="card-lead">{stateText(status)}</p>
          <ChoiceButtons status={status} busy={updates.busy} onChoose={(choice) => void updates.choose(choice)} />
          <div className="form-actions">
            <button type="button" className="btn btn-secondary" disabled={updates.busy} onClick={() => void updates.check()}>
              <span className="material-symbols-outlined" aria-hidden="true">system_update</span>
              {updates.busy ? 'Checking.' : 'Check for update'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** Shown to the Owner on every page while a version is waiting. Hidden for skipped normal updates. */
export function UpdateBanner(): React.JSX.Element | null {
  const updates = useUpdates();
  const { status } = updates;
  if (status === null || status.availableVersion === null) {
    return null;
  }
  return (
    <div className="alert alert-success update-banner" role="status">
      <span className="material-symbols-outlined" aria-hidden="true">system_update</span>
      <div className="update-banner-body">
        <span>{stateText(status)}</span>
        <ChoiceButtons status={status} busy={updates.busy} onChoose={(choice) => void updates.choose(choice)} />
      </div>
    </div>
  );
}
