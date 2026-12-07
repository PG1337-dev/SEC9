import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import { validateRelayUrl } from '../../core/invite-utils';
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

export function SettingsScreen({ state, store }: Props): JSX.Element {
  const [relayUrl, setRelayUrl] = useState(state.preferences.relayUrl);
  const [relayError, setRelayError] = useState<string | null>(null);
  const [savedRelay, setSavedRelay] = useState(false);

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
                style={{ accentColor: 'var(--accent)', cursor: 'pointer' }}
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

        <section
          style={{
            marginTop: 'auto',
            paddingTop: '10px',
            borderTop: '1px solid var(--border-subtle)',
            fontSize: '10px',
            color: 'var(--text-muted)',
          }}
        >
          <div>IDENTITY: {state.identityPubHex ? `${state.identityPubHex.slice(0, 20)}…` : 'LOCKED'}</div>
          <div>HOTKEY: CMD/CTRL + SHIFT + L TO LOCK VAULT</div>
        </section>
      </main>
    </>
  );
}
