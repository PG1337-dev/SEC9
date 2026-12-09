import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { validateRelayUrl } from '../../core/invite-utils';
import { getExtensionVersion, getPlatform } from '../../core/platform';
import type { AppState, AppStore } from '../../core/store';
import type { ThemeId } from '../../core/types';

interface Props {
  state: AppState;
  store: AppStore;
}

const THEMES: Array<{ id: ThemeId; name: string; desc: string }> = [
  { id: 'neon', name: 'Soft Neon', desc: 'Ghost in the Shell · Cyan & midnight' },
  { id: 'matrix', name: 'Matrix Green', desc: 'Phosphor CRT · Obsidian & green' },
  { id: 'eink', name: 'E-Ink Mono', desc: 'Paper contrast · Zero glow' },
];

const ABOUT_LINKS = [
  {
    label: 'SOURCE CODE (GITHUB)',
    href: 'https://github.com/PG1337-dev/SEC9',
  },
  {
    label: 'CHROME WEB STORE',
    href: 'https://chromewebstore.google.com/detail/sec9/gjpcccppcipohjflkepojichaclloahh',
  },
  {
    label: 'PRIVACY POLICY',
    href: 'https://sec9.app/privacy.html',
  },
  {
    label: 'PROTOCOL & THREAT MODEL',
    href: 'https://github.com/PG1337-dev/SEC9/blob/main/docs/THREAT_MODEL.md',
  },
] as const;

export function SettingsScreen({ state, store }: Props): JSX.Element {
  const [relayUrl, setRelayUrl] = useState(state.preferences.relayUrl);
  const [relayError, setRelayError] = useState<string | null>(null);
  const [savedRelay, setSavedRelay] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [bioBusy, setBioBusy] = useState(false);
  const [bioMessage, setBioMessage] = useState<string | null>(null);
  const [bioError, setBioError] = useState<string | null>(null);
  const [canInstall, setCanInstall] = useState(() => getPlatform().canInstallPwa?.() ?? false);

  useEffect(() => {
    const platform = getPlatform();
    setCanInstall(platform.canInstallPwa?.() ?? false);
    return platform.onInstallAvailabilityChange?.(() => {
      setCanInstall(platform.canInstallPwa?.() ?? false);
    });
  }, []);

  const version = getExtensionVersion();

  const handleToggleBiometrics = async () => {
    setBioError(null);
    setBioMessage(null);
    setBioBusy(true);
    try {
      if (state.biometricEnabled) {
        await store.disableBiometrics();
        setBioMessage('Biometric unlock disabled.');
      } else {
        const res = await store.enableBiometrics();
        if (res.ok) {
          setBioMessage('Biometric unlock enabled.');
        } else {
          setBioError(res.error ?? 'Failed to enable biometric unlock.');
        }
      }
    } finally {
      setBioBusy(false);
    }
  };

  const handleInstallApp = async () => {
    await getPlatform().promptInstallPwa?.();
    setCanInstall(getPlatform().canInstallPwa?.() ?? false);
  };

  const handleSaveRelay = async (ev: Event) => {
    ev.preventDefault();
    setRelayError(null);
    const check = validateRelayUrl(relayUrl);
    if (!check.valid || !check.normalized) {
      setRelayError(check.error ?? 'Invalid Relay URL.');
      return;
    }
    const ok = await store.updatePreferences({ relayUrl: check.normalized });
    if (ok) {
      setRelayUrl(check.normalized);
      setSavedRelay(true);
      setTimeout(() => setSavedRelay(false), 1800);
    }
  };

  const handleCopyIdentity = async () => {
    if (!state.identityPubHex) return;
    try {
      await navigator.clipboard.writeText(state.identityPubHex);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // Clipboard API may be blocked in non-focused contexts
    }
  };

  return (
    <>
      <header class="top-bar">
        <div class="top-bar-left">
          <button
            type="button"
            class="icon-btn"
            title="Back to channels"
            aria-label="Back to channels"
            onClick={() => store.navigate('channels', null)}
          >
            ←
          </button>
          <span class="top-bar-title">SETTINGS</span>
        </div>
      </header>

      <main class="screen-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
        <section>
          <div class="field-label">THEME</div>
          <div class="theme-grid">
            {THEMES.map((t) => {
              const active = state.preferences.theme === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  class={`theme-card ${active ? 'active' : ''}`}
                  onClick={() => void store.updatePreferences({ theme: t.id })}
                >
                  <div>
                    <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{t.name}</div>
                    <div style={{ fontSize: '10px', color: 'var(--text-secondary)' }}>{t.desc}</div>
                  </div>
                  <span style={{ fontSize: '10px', color: 'var(--accent)', fontWeight: 700 }}>
                    {active ? 'ACTIVE' : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section>
          <div class="field-label">AUDIO NOTIFICATION</div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              padding: '10px 12px',
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              borderRadius: '3px',
            }}
          >
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                cursor: 'pointer',
                fontSize: '11px',
              }}
            >
              <input
                type="checkbox"
                checked={state.preferences.soundEnabled}
                onChange={() => store.toggleSound()}
              />
              <span>ICQ Synth &ldquo;Uh-Oh!&rdquo;</span>
            </label>

            <button
              type="button"
              class="btn"
              onClick={() => store.testSound()}
              style={{ padding: '4px 9px' }}
            >
              TEST ♪
            </button>
          </div>
        </section>

        {state.biometricSupported && (
          <section>
            <div class="field-label">BIOMETRIC UNLOCK (WEBAUTHN PRF)</div>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                padding: '10px 12px',
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                borderRadius: '3px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                }}
              >
                <div>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-primary)' }}>
                    Touch ID / Face ID / Fingerprint
                  </div>
                  <div style={{ fontSize: '10px', color: 'var(--text-secondary)' }}>
                    {state.biometricEnabled
                      ? 'Enabled · Master passphrase always works as fallback'
                      : 'Wrap local VaultKey with hardware PRF authenticator'}
                  </div>
                </div>
                <button
                  type="button"
                  class={state.biometricEnabled ? 'btn' : 'btn btn-primary'}
                  disabled={bioBusy}
                  onClick={() => void handleToggleBiometrics()}
                  style={{ padding: '4px 9px', flexShrink: 0 }}
                >
                  {bioBusy
                    ? 'WORKING…'
                    : state.biometricEnabled
                      ? 'DISABLE'
                      : 'ENABLE'}
                </button>
              </div>
              {bioError && (
                <div class="error-banner" style={{ marginBottom: 0 }}>
                  {bioError}
                </div>
              )}
              {bioMessage && (
                <div style={{ fontSize: '10px', color: 'var(--accent)' }}>{bioMessage}</div>
              )}
            </div>
          </section>
        )}

        {canInstall ? (
          <section>
            <div class="field-label">INSTALL APP</div>
            <button
              type="button"
              class="btn btn-primary"
              onClick={() => void handleInstallApp()}
              style={{ width: '100%', padding: '8px 12px' }}
            >
              + INSTALL SEC9 APP TO HOME SCREEN
            </button>
          </section>
        ) : (
          getPlatform().kind === 'pwa' &&
          !(getPlatform().isStandalone?.() ?? false) && (
            <section>
              <div class="field-label">INSTALL APP</div>
              <div
                style={{
                  padding: '8px 12px',
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '3px',
                  fontSize: '10px',
                  color: 'var(--text-secondary)',
                }}
              >
                {getPlatform().isIosNonStandalone()
                  ? 'Safari: tap Share → Add to Home Screen'
                  : 'Chrome: open in Chrome → Menu (⋮) → Install app'}
              </div>
            </section>
          )
        )}

        <section>
          <form onSubmit={handleSaveRelay} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <label class="field-label" for="relay-url">
              BLIND RELAY URL (WS / WSS)
            </label>
            <input
              id="relay-url"
              class="input"
              type="text"
              value={relayUrl}
              onInput={(e) => {
                setRelayUrl((e.target as HTMLInputElement).value);
                if (relayError) setRelayError(null);
              }}
              placeholder="wss://relay.example.com/ws"
            />
            {relayError && (
              <div class="error-banner" style={{ marginBottom: 0 }}>
                {relayError}
              </div>
            )}
            <button type="submit" class="btn btn-primary" style={{ alignSelf: 'flex-start' }}>
              {savedRelay ? 'SAVED ✓' : 'APPLY RELAY URL'}
            </button>
          </form>
        </section>

        <section class="about-card" aria-label="About SEC9">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
            }}
          >
            <span
              style={{
                fontSize: '10px',
                fontWeight: 700,
                letterSpacing: '0.1em',
                color: 'var(--accent)',
              }}
            >
              ABOUT // SEC9
            </span>
            <span style={{ fontSize: '10px', color: 'var(--text-primary)', fontWeight: 700 }}>
              SEC9 v{version}
            </span>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              fontSize: '10px',
              color: 'var(--text-secondary)',
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              IDENTITY:{' '}
              <span style={{ color: 'var(--text-primary)' }}>
                {state.identityPubHex ? `${state.identityPubHex.slice(0, 16)}…` : 'LOCKED'}
              </span>
            </span>
            {state.identityPubHex && (
              <button
                type="button"
                class="btn"
                style={{ padding: '2px 7px', fontSize: '9px' }}
                onClick={() => void handleCopyIdentity()}
                title="Copy full Ed25519 identity public key"
              >
                {copiedId ? 'COPIED ✓' : 'COPY'}
              </button>
            )}
          </div>

          <div class="about-links">
            {ABOUT_LINKS.map((link) => (
              <a
                key={link.href}
                class="about-link"
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>{link.label}</span>
                <span aria-hidden="true">↗</span>
              </a>
            ))}
          </div>

          <a
            class="btn"
            href="https://buymeacoffee.com/gpvspbn"
            target="_blank"
            rel="noopener noreferrer"
            style={{ width: '100%', textDecoration: 'none' }}
          >
            SUPPORT DEVELOPMENT · COFFEE ↗
          </a>

          <div
            style={{
              fontSize: '9px',
              color: 'var(--text-muted)',
              display: 'flex',
              flexDirection: 'column',
              gap: '3px',
              paddingTop: '4px',
              borderTop: '1px solid var(--border-subtle)',
            }}
          >
            <div>ESC Back · ↑↓ Channels · ⌘⇧L Lock · ⌘K Invite</div>
            <div>No independent cryptographic audit yet.</div>
          </div>
        </section>
      </main>
    </>
  );
}
