import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { formatCompactInvite, formatRemainingTtl } from '../../core/invite-utils';
import type { AppState, AppStore } from '../../core/store';
import type { PendingInvite } from '../../core/types';
import { CornerFrame } from '../components/CornerFrame';

interface Props {
  state: AppState;
  store: AppStore;
}

export function InviteScreen({ state, store }: Props): JSX.Element {
  const [tab, setTab] = useState<'create' | 'accept'>('create');
  const [createAlias, setCreateAlias] = useState('');
  const [createdInvite, setCreatedInvite] = useState<PendingInvite | null>(null);
  const [copied, setCopied] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [acceptToken, setAcceptToken] = useState('');
  const [acceptAlias, setAcceptAlias] = useState('');

  useEffect(() => {
    if (!createdInvite) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [createdInvite]);

  // Auto-transition to channels when peer accepts the created invite
  useEffect(() => {
    if (!createdInvite) return;
    const stillPending = state.pendingInvites.some((p) => p.id === createdInvite.id);
    if (!stillPending) {
      store.navigate('channels', null);
    }
  }, [createdInvite, state.pendingInvites, store]);

  const handleCreate = async (ev: Event) => {
    ev.preventDefault();
    store.clearError();
    const pending = await store.createInvite(createAlias);
    if (pending) {
      setCreatedInvite(pending);
      setCopied(false);
    }
  };

  const handleCopy = async () => {
    if (!createdInvite) return;
    try {
      await navigator.clipboard.writeText(createdInvite.inviteToken);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API may be blocked in non-focused contexts
    }
  };

  const handleAccept = async (ev: Event) => {
    ev.preventDefault();
    store.clearError();
    await store.acceptInvite(acceptToken, acceptAlias);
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
          <span class="top-bar-title">1-STEP PQ INVITE</span>
        </div>
      </header>

      <div class="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'create'}
          class={`tab-btn ${tab === 'create' ? 'active' : ''}`}
          onClick={() => {
            setTab('create');
            store.clearError();
          }}
        >
          CREATE INVITE
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'accept'}
          class={`tab-btn ${tab === 'accept' ? 'active' : ''}`}
          onClick={() => {
            setTab('accept');
            store.clearError();
          }}
        >
          ACCEPT INVITE
        </button>
      </div>

      <main class="screen-body">
        {state.error && <div class="error-banner">{state.error}</div>}

        {tab === 'create' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <form
              onSubmit={handleCreate}
              style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
            >
              <div>
                <label class="field-label" for="create-alias">
                  LOCAL CALLSIGN (FOR PENDING CHANNEL)
                </label>
                <input
                  id="create-alias"
                  class="input"
                  type="text"
                  placeholder="e.g. MOTOKO, BATOU…"
                  value={createAlias}
                  onInput={(e) => setCreateAlias((e.target as HTMLInputElement).value)}
                  disabled={state.busy}
                />
              </div>

              <button
                type="submit"
                class="btn btn-primary"
                disabled={state.busy}
                style={{ width: '100%' }}
              >
                {state.busy ? 'GENERATING ML-KEM-768 KEY…' : 'GENERATE INVITE TOKEN'}
              </button>
            </form>

            {createdInvite && (
              <CornerFrame>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '8px',
                    fontSize: '10px',
                  }}
                >
                  <span style={{ color: 'var(--accent)', fontWeight: 700 }}>
                    SINGLE-USE INVITE READY
                  </span>
                  <span style={{ color: 'var(--status-pending)' }}>
                    TTL {formatRemainingTtl(createdInvite.expiresAtMs, nowMs)}
                  </span>
                </div>

                <div
                  style={{
                    padding: '9px 10px',
                    background: 'var(--bg-base)',
                    border: '1px solid var(--border-strong)',
                    borderRadius: '2px',
                    fontSize: '12px',
                    fontWeight: 600,
                    color: 'var(--text-primary)',
                    marginBottom: '10px',
                    textAlign: 'center',
                  }}
                >
                  {formatCompactInvite(createdInvite.inviteToken)}
                </div>

                <button
                  type="button"
                  class="btn btn-primary"
                  style={{ width: '100%' }}
                  onClick={() => void handleCopy()}
                >
                  {copied ? 'COPIED TO CLIPBOARD ✓' : 'COPY INVITE'}
                </button>

                <p
                  style={{
                    margin: '10px 0 0',
                    fontSize: '10px',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Peer pastes this token inside SEC9 → + INVITE → ACCEPT INVITE (not in Chrome address bar). Once accepted, the channel activates automatically.
                </p>
              </CornerFrame>
            )}
          </div>
        ) : (
          <form
            onSubmit={handleAccept}
            style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
          >
            <div>
              <label class="field-label" for="accept-token">
                PEER INVITE TOKEN (s9://…)
              </label>
              <textarea
                id="accept-token"
                class="textarea"
                placeholder="Paste s9://… token here"
                value={acceptToken}
                onInput={(e) => setAcceptToken((e.target as HTMLTextAreaElement).value)}
                disabled={state.busy}
              />
            </div>

            <div>
              <label class="field-label" for="accept-alias">
                PEER CALLSIGN
              </label>
              <input
                id="accept-alias"
                class="input"
                type="text"
                placeholder="e.g. ARAMAKI"
                value={acceptAlias}
                onInput={(e) => setAcceptAlias((e.target as HTMLInputElement).value)}
                disabled={state.busy}
              />
            </div>

            <button
              type="submit"
              class="btn btn-primary"
              disabled={state.busy || acceptToken.trim().length === 0}
              style={{ width: '100%' }}
            >
              {state.busy ? 'ENCAPSULATING ML-KEM-768…' : 'ACCEPT & OPEN CHANNEL'}
            </button>
          </form>
        )}
      </main>
    </>
  );
}
