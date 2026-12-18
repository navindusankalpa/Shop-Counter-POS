import { useState, type FormEvent, type ReactNode } from 'react';
import type { AuthUser, ResetOwnerPasswordInput, SetupOwnerInput, SignInInput } from '../shared/auth';
import type { ShopDetails } from '../shared/shop';
import { ROLE_LABELS } from './format';

interface AuthLayoutProps {
  readonly subtitle: string;
  readonly wide?: boolean;
  readonly children: ReactNode;
}

function AuthLayout({ subtitle, wide = false, children }: AuthLayoutProps): React.JSX.Element {
  return (
    <main className="auth-page">
      <div className="auth-brand">
        <div className="brand-mark" aria-hidden="true">
          <span className="material-symbols-outlined">storefront</span>
        </div>
        <div>
          <div className="brand-name">Shop Counter POS</div>
          <div className="auth-brand-sub">{subtitle}</div>
        </div>
      </div>
      <div className={wide ? 'auth-card auth-card-wide' : 'auth-card'}>{children}</div>
      <p className="auth-footnote">Works offline. Your shop data stays on this PC.</p>
    </main>
  );
}

function ErrorAlert({ message }: { readonly message: string }): React.JSX.Element {
  return (
    <div className="alert alert-error" role="alert">
      <span className="material-symbols-outlined" aria-hidden="true">
        error
      </span>
      <span>{message}</span>
    </div>
  );
}

interface SetupScreenProps {
  readonly onSubmit: (input: SetupOwnerInput) => Promise<string | null>;
}

export function SetupScreen({ onSubmit }: SetupScreenProps): React.JSX.Element {
  const [ownerName, setOwnerName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [shopName, setShopName] = useState('');
  const [address1, setAddress1] = useState('');
  const [address2, setAddress2] = useState('');
  const [address3, setAddress3] = useState('');
  const [phone1, setPhone1] = useState('');
  const [phone2, setPhone2] = useState('');
  const [email1, setEmail1] = useState('');
  const [email2, setEmail2] = useState('');
  const [receiptFooter, setReceiptFooter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (pin !== confirmPin) {
      setError('PINs do not match.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const shop: ShopDetails = {
        shopName,
        addressLines: [address1, address2, address3].map((line) => line.trim()).filter(Boolean),
        telephones: [phone1, phone2].map((phone) => phone.trim()).filter(Boolean),
        emails: [email1, email2].map((email) => email.trim()).filter(Boolean),
        receiptFooter,
      };
      const message = await onSubmit({
        owner: { name: ownerName, username, password, pin },
        shop,
      });
      if (message !== null) {
        setError(message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout subtitle="First-time setup" wide>
      <h1>Set up your shop</h1>
      <p className="lead">
        Create the Owner account and enter your shop details. This happens once on this PC and can
        be changed later in Settings.
      </p>

      {error !== null && <ErrorAlert message={error} />}

      <form className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <section className="form-section" aria-labelledby="owner-account-heading">
          <h2 className="section-title" id="owner-account-heading">
            Owner account
          </h2>
          <div className="form-grid-two">
            <div className="field">
              <label htmlFor="setup-owner-name">Owner name</label>
              <input
                id="setup-owner-name"
                className="input"
                autoComplete="name"
                value={ownerName}
                onChange={(event) => setOwnerName(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="setup-owner-username">Username</label>
              <input
                id="setup-owner-username"
                className="input"
                autoComplete="username"
                spellCheck={false}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
              <span className="hint">3 to 32 letters, numbers, dots, dashes or underscores.</span>
            </div>
            <div className="field">
              <label htmlFor="setup-owner-password">Password</label>
              <input
                id="setup-owner-password"
                className="input"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <span className="hint">At least 10 characters.</span>
            </div>
            <div className="field">
              <label htmlFor="setup-confirm-password">Confirm password</label>
              <input
                id="setup-confirm-password"
                className="input"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="setup-owner-pin">PIN</label>
              <input
                id="setup-owner-pin"
                className="input"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                value={pin}
                onChange={(event) => setPin(event.target.value)}
              />
              <span className="hint">6 digits. Used to unlock your session at the counter.</span>
            </div>
            <div className="field">
              <label htmlFor="setup-confirm-pin">Confirm PIN</label>
              <input
                id="setup-confirm-pin"
                className="input"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                value={confirmPin}
                onChange={(event) => setConfirmPin(event.target.value)}
              />
            </div>
          </div>
        </section>

        <section className="form-section" aria-labelledby="shop-details-heading">
          <h2 className="section-title" id="shop-details-heading">
            Shop details
          </h2>
          <div className="form-grid-two">
            <div className="field field-span">
              <label htmlFor="setup-shop-name">Shop name</label>
              <input
                id="setup-shop-name"
                className="input"
                value={shopName}
                onChange={(event) => setShopName(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="setup-address-1">Address line 1</label>
              <input
                id="setup-address-1"
                className="input"
                value={address1}
                onChange={(event) => setAddress1(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="setup-address-2">Address line 2</label>
              <input
                id="setup-address-2"
                className="input"
                value={address2}
                onChange={(event) => setAddress2(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="setup-address-3">Address line 3</label>
              <input
                id="setup-address-3"
                className="input"
                value={address3}
                onChange={(event) => setAddress3(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="setup-phone-1">Telephone 1</label>
              <input
                id="setup-phone-1"
                className="input"
                value={phone1}
                onChange={(event) => setPhone1(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="setup-phone-2">Telephone 2</label>
              <input
                id="setup-phone-2"
                className="input"
                value={phone2}
                onChange={(event) => setPhone2(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="setup-email-1">Email 1</label>
              <input
                id="setup-email-1"
                className="input"
                type="email"
                value={email1}
                onChange={(event) => setEmail1(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="setup-email-2">Email 2</label>
              <input
                id="setup-email-2"
                className="input"
                type="email"
                value={email2}
                onChange={(event) => setEmail2(event.target.value)}
              />
            </div>
            <div className="field field-span">
              <label htmlFor="setup-receipt-footer">Receipt footer</label>
              <input
                id="setup-receipt-footer"
                className="input"
                value={receiptFooter}
                onChange={(event) => setReceiptFooter(event.target.value)}
              />
              <span className="hint">Printed at the bottom of every bill.</span>
            </div>
          </div>
        </section>

        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={submitting}>
            <span className="material-symbols-outlined" aria-hidden="true">
              storefront
            </span>
            {submitting ? 'Setting up…' : 'Create shop account'}
          </button>
        </div>
      </form>
    </AuthLayout>
  );
}

interface RecoveryCodeScreenProps {
  readonly mode: 'setup' | 'reset';
  readonly code: string;
  readonly onContinue: () => void;
}

export function RecoveryCodeScreen({
  mode,
  code,
  onContinue,
}: RecoveryCodeScreenProps): React.JSX.Element {
  const [saved, setSaved] = useState(false);
  const isSetup = mode === 'setup';

  return (
    <AuthLayout subtitle={isSetup ? 'Recovery code' : 'New recovery code'}>
      <div className="screen-icon" aria-hidden="true">
        <span className="material-symbols-outlined">key</span>
      </div>
      <h1>{isSetup ? 'Save your recovery code' : 'Your new recovery code'}</h1>
      <p className="lead">
        {isSetup
          ? 'You will need this one-time code to reset the Owner password offline if you forget it.'
          : 'The previous recovery code no longer works. Save this new one-time code in a safe place.'}
      </p>

      <div className="recovery-code-box">
        <div className="recovery-code-caption">One-time recovery code</div>
        <code className="recovery-code" data-testid="recovery-code">
          {code}
        </code>
      </div>

      <div className="alert alert-warning" role="note">
        <span className="material-symbols-outlined" aria-hidden="true">
          warning
        </span>
        <span>
          This code is shown once and stored only as a hash. If you lose both this code and the
          Owner password, the Owner account cannot be recovered.
        </span>
      </div>

      <label className="checkbox-row" htmlFor="recovery-saved">
        <input
          id="recovery-saved"
          type="checkbox"
          checked={saved}
          onChange={(event) => setSaved(event.target.checked)}
        />
        <span>I have written down this recovery code and stored it safely.</span>
      </label>

      <div className="form-actions">
        <button className="btn btn-primary" type="button" disabled={!saved} onClick={onContinue}>
          Continue to sign in
        </button>
      </div>
    </AuthLayout>
  );
}

interface SignInScreenProps {
  readonly notice: string | null;
  readonly onSubmit: (input: SignInInput) => Promise<string | null>;
  readonly onForgot: () => void;
}

export function SignInScreen({
  notice,
  onSubmit,
  onForgot,
}: SignInScreenProps): React.JSX.Element {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const message = await onSubmit({ username, password });
      if (message !== null) {
        setError(message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout subtitle="Sign in">
      <h1>Sign in</h1>
      <p className="lead">Enter your username and password to open the counter.</p>

      {notice !== null && (
        <div className="alert alert-info" role="status">
          <span className="material-symbols-outlined" aria-hidden="true">
            info
          </span>
          <span>{notice}</span>
        </div>
      )}
      {error !== null && <ErrorAlert message={error} />}

      <form className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <div className="field">
          <label htmlFor="signin-username">Username</label>
          <input
            id="signin-username"
            className="input"
            autoComplete="username"
            spellCheck={false}
            autoFocus
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="signin-password">Password</label>
          <input
            id="signin-password"
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>
        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={submitting}>
            <span className="material-symbols-outlined" aria-hidden="true">
              login
            </span>
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>
        </div>
      </form>

      <div className="auth-footer-link">
        <button type="button" className="btn-link" onClick={onForgot}>
          Forgot Owner password? Use recovery code
        </button>
      </div>
    </AuthLayout>
  );
}

interface RecoverScreenProps {
  readonly onSubmit: (input: ResetOwnerPasswordInput) => Promise<string | null>;
  readonly onCancel: () => void;
}

export function RecoverScreen({ onSubmit, onCancel }: RecoverScreenProps): React.JSX.Element {
  const [recoveryCode, setRecoveryCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const message = await onSubmit({ recoveryCode, newPassword });
      if (message !== null) {
        setError(message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout subtitle="Password recovery">
      <h1>Reset Owner password</h1>
      <p className="lead">
        Enter the one-time recovery code from setup and choose a new password. Resetting signs out
        the current session and issues a new recovery code.
      </p>

      {error !== null && <ErrorAlert message={error} />}

      <form className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <div className="field">
          <label htmlFor="recover-code">Recovery code</label>
          <input
            id="recover-code"
            className="input"
            autoComplete="off"
            spellCheck={false}
            value={recoveryCode}
            onChange={(event) => setRecoveryCode(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="recover-password">New password</label>
          <input
            id="recover-password"
            className="input"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
          />
          <span className="hint">At least 10 characters.</span>
        </div>
        <div className="field">
          <label htmlFor="recover-confirm-password">Confirm new password</label>
          <input
            id="recover-confirm-password"
            className="input"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
          />
        </div>
        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={submitting}>
            {submitting ? 'Resetting…' : 'Reset password'}
          </button>
          <button className="btn btn-secondary" type="button" onClick={onCancel} disabled={submitting}>
            Back to sign in
          </button>
        </div>
      </form>
    </AuthLayout>
  );
}

interface LockScreenProps {
  readonly user: AuthUser;
  readonly onUnlock: (pin: string) => Promise<string | null>;
  readonly onSignOut: () => Promise<string | null>;
}

export function LockScreen({ user, onUnlock, onSignOut }: LockScreenProps): React.JSX.Element {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'unlock' | 'sign-out' | null>(null);

  async function unlock(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setBusy('unlock');
    try {
      const message = await onUnlock(pin);
      if (message !== null) {
        setError(message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setBusy(null);
    }
  }

  async function signOut(): Promise<void> {
    setError(null);
    setBusy('sign-out');
    try {
      const message = await onSignOut();
      if (message !== null) {
        setError(message);
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <AuthLayout subtitle="Session locked">
      <div className="screen-icon" aria-hidden="true">
        <span className="material-symbols-outlined">lock</span>
      </div>
      <h1>Session locked</h1>
      <p className="lead">
        Signed in as <strong>{user.name}</strong> ({ROLE_LABELS[user.role]}). Enter your 6-digit PIN
        to continue.
      </p>

      {error !== null && <ErrorAlert message={error} />}

      <form className="form-stack" onSubmit={(event) => void unlock(event)} noValidate>
        <div className="field">
          <label htmlFor="lock-pin">PIN</label>
          <input
            id="lock-pin"
            className="input"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            autoFocus
            value={pin}
            onChange={(event) => setPin(event.target.value)}
          />
        </div>
        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={busy !== null}>
            <span className="material-symbols-outlined" aria-hidden="true">
              lock_open
            </span>
            {busy === 'unlock' ? 'Unlocking…' : 'Unlock'}
          </button>
          <button
            className="btn btn-secondary"
            type="button"
            onClick={() => void signOut()}
            disabled={busy !== null}
          >
            Sign out
          </button>
        </div>
      </form>
    </AuthLayout>
  );
}
