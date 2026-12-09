import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  buildInviteWebLink,
  formatCompactInvite,
  formatRemainingTtl,
} from '../../core/invite-utils';
import type { AppState, AppStore } from '../../core/store';
import type { PendingInvite } from '../../core/types';
import { CornerFrame } from '../components/CornerFrame';

interface Props {
  state: AppState;
  store: AppStore;
}

export function InviteScreen({ state, store }: Props): JSX.Element {
  const [tab, setTab] = useState<'create' | 'accept'>(() =>
    state.initialInviteInput ? 'accept' : 'create',
  );
  const [createAlias, setCreateAlias] = useState('');
  const [createdInvite, setCreatedInvite] = useState<PendingInvite | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [acceptToken, setAcceptToken] = useState('');
  const [acceptAlias, setAcceptAlias] = useState('');

  const createAliasRef = useRef<HTMLInputElement | null>(null);
  const acceptTokenRef = useRef<HTMLTextAreaElement | null>(null);
  const acceptSubmitRef = useRef<HTMLButtonElement | null>(null);
  const prefilledFromLinkRef = useRef(Boolean(state.initialInviteInput));

  useEffect(() => {
    if (!state.initialInviteInput) return;
    const incoming = store.consumeInitialInviteInput();
    if (incoming) {
      prefilledFromLinkRef.current = true;
      setTab('accept');
      setAcceptToken(incoming);
    }
  }, [state.initialInviteInput, store]);

  useEffect(() => {
    if (tab === 'create') {
      createAliasRef.current?.focus();
    } else if (prefilledFromLinkRef.current) {
      if (acceptToken.trim().length > 0 && !state.busy) {
        prefilledFromLinkRef.current = false;
        acceptSubmitRef.current?.focus();
      }
    } else {
      acceptTokenRef.current?.focus();
    }
  }, [tab, acceptToken, state.busy]);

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
      setCopiedToken(false);
      setCopiedLink(false);
    }
  };

  const handleCopyToken = async () => {
    if (!createdInvite) return;
    try {
      await navigator.clipboard.writeText(createdInvite.inviteToken);
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 1800);
    } catch {
      // Clipboard API may be blocked in non-focused contexts
    }
  };

  const handleCopyWebLink = async () => {
    if (!createdInvite) return;
    try {
      await navigator.clipboard.writeText(buildInviteWebLink(createdInvite.inviteToken));
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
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
                  ref={createAliasRef}
                  class="input"
                  type="text"
                  placeholder="e.g. MOTOKO, BATOU…"
                  value={createAlias}
                  onInput={(e) => setCreateAlias((e.target as HTMLInputElement).value)}
                  disabled={state.busy}
                  autoFocus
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

                <div class="invite-btn-grid">
                  <button
                    type="button"
                    class="btn btn-primary"
                    onClick={() => void handleCopyToken()}
                  >
                    {copiedToken ? 'COPIED ✓' : 'COPY TOKEN'}
                  </button>
                  <button
                    type="button"
                    class="btn"
                    onClick={() => void handleCopyWebLink()}
                  >
                    {copiedLink ? 'COPIED ✓' : 'COPY WEB LINK'}
                  </button>
                </div>

                <p
                  style={{
                    margin: '10px 0 0',
                    fontSize: '10px',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Send this token or web link to your peer. Once accepted, the channel activates
                  automatically.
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
                ref={acceptTokenRef}
                class="textarea"
                placeholder="Paste s9://… token or sec9 web link…"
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
              ref={acceptSubmitRef}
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
