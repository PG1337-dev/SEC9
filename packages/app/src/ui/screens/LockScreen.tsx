import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { getPlatform } from '../../core/platform';
import { MIN_PASSPHRASE_LENGTH, type AppState, type AppStore } from '../../core/store';
import { CornerFrame } from '../components/CornerFrame';
import { Sec9Flower } from '../components/Icons';

interface Props {
  state: AppState;
  store: AppStore;
}

export function LockScreen({ state, store }: Props): JSX.Element {
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [bioUnlocking, setBioUnlocking] = useState(false);
  const [canInstall, setCanInstall] = useState(() => getPlatform().canInstallPwa?.() ?? false);
  const passphraseRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const platform = getPlatform();
    setCanInstall(platform.canInstallPwa?.() ?? false);
    return platform.onInstallAvailabilityChange?.(() => {
      setCanInstall(platform.canInstallPwa?.() ?? false);
    });
  }, []);

  const isNew = !state.hasExistingVault;
  const showIosWarning = isNew && getPlatform().isIosNonStandalone();
  const showBiometric = !isNew && state.biometricSupported && state.biometricEnabled;

  const handleBiometricUnlock = async () => {
    setLocalError(null);
    store.clearError();
    setBioUnlocking(true);
    try {
      await store.unlockVaultWithBiometrics();
    } finally {
      setBioUnlocking(false);
    }
  };

  const handleInstallApp = async () => {
    await getPlatform().promptInstallPwa?.();
    setCanInstall(getPlatform().canInstallPwa?.() ?? false);
  };

  const handleSubmit = async (ev: Event) => {
    ev.preventDefault();
    setLocalError(null);
    store.clearError();

    if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
      setLocalError(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
      passphraseRef.current?.focus();
      return;
    }
    if (isNew && passphrase !== confirmPassphrase) {
      setLocalError('Passphrases do not match.');
      passphraseRef.current?.focus();
      return;
    }

    const ok = await store.unlockVault(passphrase);
    if (ok) {
      setPassphrase('');
      setConfirmPassphrase('');
    } else {
      passphraseRef.current?.focus();
    }
  };

  const errorText = localError ?? state.error;

  return (
    <div
      class="screen-body"
      style={{
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: '16px',
      }}
    >
      <div style={{ textAlign: 'center', marginBottom: '4px' }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            marginBottom: '6px',
          }}
        >
          <Sec9Flower size={18} active />
          <span
            style={{
              fontSize: '15px',
              fontWeight: 700,
              letterSpacing: '0.16em',
              color: 'var(--text-primary)',
            }}
          >
            SEC9 // VAULT
          </span>
        </div>
        <div style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.1em' }}>
          ML-KEM-768 + X25519 · ZERO-KNOWLEDGE SIDE PANEL
        </div>
      </div>

      <CornerFrame>
        <div
          style={{
            fontSize: '11px',
            fontWeight: 700,
            letterSpacing: '0.08em',
            color: 'var(--accent)',
            marginBottom: '12px',
          }}
        >
          {isNew
            ? 'INITIALIZE NEW VAULT'
            : showBiometric
              ? 'VAULT LOCKED'
              : 'VAULT LOCKED · ENTER PASSPHRASE'}
        </div>

        {showIosWarning && (
          <div class="ios-warn-banner" role="note">
            iOS Safari clears site storage after 7 days. Tap Share → Add to Home Screen first for
            persistent keys.
          </div>
        )}

        {errorText && <div class="error-banner">{errorText}</div>}

        {showBiometric && (
          <div style={{ marginBottom: '12px' }}>
            <button
              type="button"
              class="btn btn-primary"
              disabled={state.busy}
              onClick={() => void handleBiometricUnlock()}
              style={{ width: '100%', padding: '10px 12px' }}
            >
              {bioUnlocking ? 'VERIFYING BIOMETRICS…' : 'UNLOCK WITH BIOMETRICS'}
            </button>
            <div
              style={{
                textAlign: 'center',
                fontSize: '9px',
                color: 'var(--text-muted)',
                letterSpacing: '0.1em',
                marginTop: '10px',
              }}
            >
              OR ENTER MASTER PASSPHRASE
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div>
            <label class="field-label" for="vault-passphrase">
              MASTER PASSPHRASE
            </label>
            <input
              id="vault-passphrase"
              ref={passphraseRef}
              class="input"
              type="password"
              autocomplete={isNew ? 'new-password' : 'current-password'}
              placeholder={isNew ? 'Create strong passphrase…' : 'Enter vault passphrase…'}
              value={passphrase}
              onInput={(e) => setPassphrase((e.target as HTMLInputElement).value)}
              disabled={state.busy}
              autoFocus={!showBiometric}
            />
          </div>

          {isNew && (
            <div>
              <label class="field-label" for="vault-passphrase-confirm">
                CONFIRM PASSPHRASE
              </label>
              <input
                id="vault-passphrase-confirm"
                class="input"
                type="password"
                autocomplete="new-password"
                placeholder="Repeat passphrase…"
                value={confirmPassphrase}
                onInput={(e) => setConfirmPassphrase((e.target as HTMLInputElement).value)}
                disabled={state.busy}
              />
            </div>
          )}

          <button
            type="submit"
            class={showBiometric ? 'btn' : 'btn btn-primary'}
            disabled={state.busy || passphrase.length === 0}
            style={{ width: '100%', padding: '9px 12px', marginTop: '4px' }}
          >
            {state.busy && !bioUnlocking
              ? 'DERIVING KEY (ARGON2ID)…'
              : isNew
                ? 'CREATE & UNLOCK VAULT'
                : 'UNLOCK VAULT'}
          </button>
        </form>

        {canInstall && (
          <button
            type="button"
            class="btn"
            onClick={() => void handleInstallApp()}
            style={{ width: '100%', padding: '8px 12px', marginTop: '10px' }}
          >
            + INSTALL SEC9 APP TO HOME SCREEN
          </button>
        )}

        <div
          style={{
            marginTop: '12px',
            paddingTop: '10px',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: '10px',
            color: 'var(--text-muted)',
          }}
        >
          <span>KDF: ARGON2ID (64 MiB)</span>
          <span>LOCK: 15M IDLE</span>
        </div>
      </CornerFrame>
    </div>
  );
}
