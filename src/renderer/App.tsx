import { useCallback, useEffect, useState } from 'react';
import type {
  AuthState,
  ResetOwnerPasswordInput,
  SetupOwnerInput,
  SignInInput,
} from '../shared/auth';
import { LockScreen, RecoverScreen, RecoveryCodeScreen, SetupScreen, SignInScreen } from './AuthScreens';
import { Shell } from './Shell';

type RecoveryState =
  | { readonly mode: 'setup'; readonly code: string }
  | { readonly mode: 'reset'; readonly code: string };

export function App(): React.JSX.Element {
  const [authState, setAuthState] = useState<AuthState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<RecoveryState | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAuthState = useCallback(async (): Promise<void> => {
    try {
      const result = await window.pos.authGetState();
      if (result.ok) {
        setAuthState(result.data);
        setLoadError(null);
      } else {
        setLoadError(result.error.message);
      }
    } catch {
      setLoadError('The secure connection to the app is unavailable. Please try again.');
    }
  }, []);

  useEffect(() => {
    void loadAuthState();
  }, [loadAuthState]);

  // Poll the main process so an idle auto-lock switches to the lock screen.
  useEffect(() => {
    if (recovery !== null || recovering) {
      return;
    }
    const timer = window.setInterval(() => {
      window.pos
        .authGetState()
        .then((result) => {
          if (result.ok) {
            setAuthState(result.data);
            setLoadError(null);
          }
        })
        .catch(() => {
          // Keep the current screen when a background refresh fails.
        });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [recovery, recovering]);

  async function handleSetup(input: SetupOwnerInput): Promise<string | null> {
    try {
      const result = await window.pos.authSetupOwner(input);
      if (!result.ok) {
        return result.error.message;
      }
      setRecovery({ mode: 'setup', code: result.data.recoveryCode });
      await loadAuthState();
      return null;
    } catch {
      return 'The secure connection to the app is unavailable. Please try again.';
    }
  }

  async function handleSignIn(input: SignInInput): Promise<string | null> {
    try {
      const result = await window.pos.authSignIn(input);
      if (!result.ok) {
        return result.error.message;
      }
      setNotice(null);
      setAuthState(result.data);
      return null;
    } catch {
      return 'The secure connection to the app is unavailable. Please try again.';
    }
  }

  async function handleRecover(input: ResetOwnerPasswordInput): Promise<string | null> {
    try {
      const result = await window.pos.authResetOwnerPassword(input);
      if (!result.ok) {
        return result.error.message;
      }
      setRecovering(false);
      setRecovery({ mode: 'reset', code: result.data.recoveryCode });
      await loadAuthState();
      return null;
    } catch {
      return 'The secure connection to the app is unavailable. Please try again.';
    }
  }

  async function handleUnlock(pin: string): Promise<string | null> {
    try {
      const result = await window.pos.authUnlock({ pin });
      if (!result.ok) {
        return result.error.message;
      }
      setAuthState(result.data);
      return null;
    } catch {
      return 'The secure connection to the app is unavailable. Please try again.';
    }
  }

  async function handleLock(): Promise<string | null> {
    try {
      const result = await window.pos.authLock();
      if (!result.ok) {
        return result.error.message;
      }
      setAuthState(result.data);
      return null;
    } catch {
      return 'The secure connection to the app is unavailable. Please try again.';
    }
  }

  async function handleSignOut(): Promise<string | null> {
    try {
      const result = await window.pos.authSignOut();
      if (!result.ok) {
        return result.error.message;
      }
      setAuthState(result.data);
      setRecovery(null);
      setRecovering(false);
      return null;
    } catch {
      return 'The secure connection to the app is unavailable. Please try again.';
    }
  }

  if (recovery !== null) {
    return (
      <RecoveryCodeScreen
        mode={recovery.mode}
        code={recovery.code}
        onContinue={() => {
          setRecovery(null);
          setNotice(
            recovery.mode === 'setup'
              ? 'Shop created. Sign in with your new Owner account.'
              : 'Owner password reset. Sign in with your new password.',
          );
          void loadAuthState();
        }}
      />
    );
  }

  if (recovering) {
    return (
      <RecoverScreen
        onSubmit={handleRecover}
        onCancel={() => {
          setRecovering(false);
        }}
      />
    );
  }

  if (loadError !== null && authState === null) {
    return (
      <main className="auth-page">
        <div className="auth-card">
          <div className="screen-icon" aria-hidden="true">
            <span className="material-symbols-outlined">error</span>
          </div>
          <h1>Could not open Shop Counter POS</h1>
          <p className="lead">{loadError}</p>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setLoadError(null);
                void loadAuthState();
              }}
            >
              Try again
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (authState === null) {
    return (
      <main className="auth-page">
        <div className="auth-card">
          <h1>Opening Shop Counter POS…</h1>
          <p className="lead">Checking the local database.</p>
        </div>
      </main>
    );
  }

  if (authState.setupRequired) {
    return <SetupScreen onSubmit={handleSetup} />;
  }

  if (authState.status === 'locked' && authState.user !== null) {
    return <LockScreen user={authState.user} onUnlock={handleUnlock} onSignOut={handleSignOut} />;
  }

  if (authState.status === 'signed-in' && authState.user !== null) {
    return <Shell user={authState.user} onLock={handleLock} onSignOut={handleSignOut} />;
  }

  return (
    <SignInScreen
      notice={notice}
      onSubmit={handleSignIn}
      onForgot={() => {
        setNotice(null);
        setRecovering(true);
      }}
    />
  );
}
