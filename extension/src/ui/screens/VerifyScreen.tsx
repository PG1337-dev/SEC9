import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { formatRatchetCount, formatSafetyGroups } from '../../core/invite-utils';
import type { AppState, AppStore } from '../../core/store';
import { CornerFrame } from '../components/CornerFrame';
import { ShieldIcon } from '../components/Icons';
import { SafetyGlyph } from '../components/SafetyGlyph';

interface Props {
  state: AppState;
  store: AppStore;
}

export function VerifyScreen({ state, store }: Props): JSX.Element {
  const session = state.sessions.find((s) => s.sessionId === state.activeSessionId) ?? null;

  const [confirmBurn, setConfirmBurn] = useState(false);
  const [aliasDraft, setAliasDraft] = useState(session?.alias ?? '');
  const [savedAlias, setSavedAlias] = useState(false);

  useEffect(() => {
    setAliasDraft(session?.alias ?? '');
  }, [session?.sessionId, session?.alias]);

  // Reset burn confirmation on Esc before global Esc navigates back
  useEffect(() => {
    if (!confirmBurn) return;
    const handleEsc = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        setConfirmBurn(false);
      }
    };
    window.addEventListener('keydown', handleEsc, true);
    return () => window.removeEventListener('keydown', handleEsc, true);
  }, [confirmBurn]);

  if (!session) {
    return (
      <div class="screen-body">
        <button type="button" class="btn" onClick={() => store.navigate('channels', null)}>
          ← CHANNELS
        </button>
      </div>
    );
  }

  const safetyGroups = formatSafetyGroups(session.safetyDigits);

  const handleSaveAlias = async (ev: Event) => {
    ev.preventDefault();
    const ok = await store.renameChannel(session.sessionId, aliasDraft);
    if (ok) {
      setSavedAlias(true);
      setTimeout(() => setSavedAlias(false), 1800);
    }
  };

  const handleBurn = async () => {
    if (!confirmBurn) {
      setConfirmBurn(true);
      return;
    }
    await store.burnChannel(session.sessionId);
  };

  return (
    <>
      <header class="top-bar">
        <div class="top-bar-left">
          <button
            type="button"
            class="icon-btn"
            title="Back to chat"
            aria-label="Back to chat"
            onClick={() => store.navigate('chat', session.sessionId)}
          >
            ←
          </button>
          <span class="top-bar-title">CHANNEL TELEMETRY</span>
        </div>

        <span class={`badge ${session.verified ? 'badge-verified' : 'badge-unverified'}`}>
          <ShieldIcon />
          <span>{session.verified ? 'VERIFIED' : 'UNVERIFIED'}</span>
        </span>
      </header>

      <main class="screen-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <CornerFrame>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              marginBottom: '10px',
            }}
          >
            <div>
              <div
                style={{
                  fontSize: '10px',
                  fontWeight: 700,
                  letterSpacing: '0.1em',
                  color: 'var(--accent)',
                  marginBottom: '3px',
                }}
              >
                SAFETY NUMBER
              </div>
              <div style={{ fontSize: '12px', fontWeight: 700 }}>{session.alias}</div>
              <div style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '2px' }}>
                ML-KEM-768 + X25519 · RATCHET {formatRatchetCount(session.ratchetCount)}
              </div>
            </div>
            <SafetyGlyph seed={session.glyphSeed} size={56} />
          </div>

          <div class="safety-grid" aria-label="60-digit safety number">
            {safetyGroups.map((group, idx) => (
              <div key={idx} class="safety-cell">
                {group}
              </div>
            ))}
          </div>

          <p
            style={{
              margin: '10px 0 12px',
              fontSize: '10px',
              color: 'var(--text-secondary)',
            }}
          >
            Compare this 60-digit fingerprint and glyph with your peer over an out-of-band
            channel to rule out MITM tampering.
          </p>

          <button
            type="button"
            class={`btn ${session.verified ? '' : 'btn-primary'}`}
            style={{ width: '100%' }}
            onClick={() => void store.toggleVerified(session.sessionId)}
          >
            {session.verified ? 'REVOKE VERIFICATION' : 'MARK AS VERIFIED'}
          </button>
        </CornerFrame>

        <form
          onSubmit={handleSaveAlias}
          style={{
            padding: '10px 12px',
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: '3px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          <label class="field-label" for="local-callsign" style={{ marginBottom: 0 }}>
            LOCAL CALLSIGN
          </label>
          <div style={{ display: 'flex', gap: '8px' }}>
            <input
              id="local-callsign"
              class="input"
              type="text"
              maxLength={48}
              value={aliasDraft}
              onInput={(e) => {
                setAliasDraft((e.target as HTMLInputElement).value);
                if (savedAlias) setSavedAlias(false);
              }}
              placeholder="Contact callsign…"
            />
            <button
              type="submit"
              class="btn btn-primary"
              disabled={aliasDraft.trim().length === 0 || aliasDraft.trim() === session.alias}
              style={{ flexShrink: 0 }}
            >
              {savedAlias ? 'SAVED ✓' : 'SAVE'}
            </button>
          </div>
        </form>

        <div
          style={{
            padding: '10px 12px',
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
            fontSize: '10px',
            color: 'var(--text-secondary)',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
          }}
        >
          <div>
            PEER IK: <span style={{ color: 'var(--text-primary)' }}>{session.peerIkHex.slice(0, 24)}…</span>
          </div>
          <div>
            SESSION: <span style={{ color: 'var(--text-primary)' }}>{session.sessionId.slice(0, 24)}</span>
          </div>
        </div>

        <div
          style={{
            marginTop: 'auto',
            paddingTop: '12px',
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          {confirmBurn ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ fontSize: '10px', color: 'var(--status-danger)' }}>
                Permanently erase ratchet keys, local messages, and outbox for {session.alias}?
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  class="btn btn-danger"
                  style={{ flex: 1 }}
                  onClick={() => void handleBurn()}
                >
                  CONFIRM BURN
                </button>
                <button
                  type="button"
                  class="btn"
                  onClick={() => setConfirmBurn(false)}
                >
                  CANCEL
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              class="btn btn-danger"
              style={{ width: '100%' }}
              onClick={() => void handleBurn()}
            >
              BURN CHANNEL
            </button>
          )}
        </div>
      </main>
    </>
  );
}
