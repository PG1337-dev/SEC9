import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { formatRemainingTtl } from '../../core/invite-utils';
import type { AppState, AppStore } from '../../core/store';
import { GearIcon, LockIcon, Sec9Flower, SpeakerIcon } from '../components/Icons';

interface Props {
  state: AppState;
  store: AppStore;
}

export function ChannelsScreen({ state, store }: Props): JSX.Element {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const totalCount = state.sessions.length + state.pendingInvites.length;

  useEffect(() => {
    if (state.pendingInvites.length === 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 10_000);
    return () => clearInterval(id);
  }, [state.pendingInvites.length]);

  useEffect(() => {
    const handleArrowNav = (ev: KeyboardEvent) => {
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      const container = listRef.current;
      if (!container) return;

      const rows = Array.from(
        container.querySelectorAll<HTMLButtonElement>('button.channel-row'),
      );
      if (rows.length === 0) return;

      ev.preventDefault();
      const activeIdx = rows.indexOf(document.activeElement as HTMLButtonElement);
      const nextIdx =
        ev.key === 'ArrowDown'
          ? activeIdx < 0
            ? 0
            : (activeIdx + 1) % rows.length
          : activeIdx <= 0
            ? rows.length - 1
            : activeIdx - 1;
      rows[nextIdx].focus();
    };

    window.addEventListener('keydown', handleArrowNav);
    return () => window.removeEventListener('keydown', handleArrowNav);
  }, []);

  const handleCopyPending = async (inviteId: string, token: string) => {
    try {
      await navigator.clipboard.writeText(token);
      setCopiedInviteId(inviteId);
      setTimeout(() => {
        setCopiedInviteId((prev) => (prev === inviteId ? null : prev));
      }, 1800);
    } catch {
      // Clipboard API may be blocked in non-focused contexts
    }
  };

  const relayDotClass =
    state.relayStatus === 'connected'
      ? 'dot dot-online'
      : state.relayStatus === 'connecting'
        ? 'dot dot-connecting'
        : 'dot dot-offline';

  const relayLabel =
    state.relayStatus === 'connected'
      ? 'CONNECTED'
      : state.relayStatus === 'connecting'
        ? 'CONNECTING'
        : 'OFFLINE';

  return (
    <>
      <header class="top-bar">
        <div class="top-bar-left">
          <Sec9Flower size={14} active={state.relayStatus === 'connected'} />
          <span class="top-bar-title">
            CHANNELS <span class="top-bar-count">[{totalCount}]</span>
          </span>
        </div>

        <div class="top-bar-actions">
          <button
            type="button"
            class="btn btn-primary"
            onClick={() => store.navigate('invite')}
            style={{ padding: '4px 8px' }}
          >
            + INVITE
          </button>
          <button
            type="button"
            class={`icon-btn ${state.preferences.soundEnabled ? 'active' : ''}`}
            title={state.preferences.soundEnabled ? 'Mute sound' : 'Unmute sound'}
            aria-label={state.preferences.soundEnabled ? 'Mute sound' : 'Unmute sound'}
            onClick={() => store.toggleSound()}
          >
            <SpeakerIcon muted={!state.preferences.soundEnabled} />
          </button>
          <button
            type="button"
            class="icon-btn"
            title="Settings"
            aria-label="Settings"
            onClick={() => store.navigate('settings')}
          >
            <GearIcon />
          </button>
          <button
            type="button"
            class="icon-btn"
            title="Lock Vault (Cmd/Ctrl+Shift+L)"
            aria-label="Lock Vault"
            onClick={() => store.lockVault()}
          >
            <LockIcon />
          </button>
        </div>
      </header>

      <main class="screen-body-flush">
        {state.error && (
          <div style={{ padding: '10px 12px 0' }}>
            <div class="error-banner">{state.error}</div>
          </div>
        )}

        {totalCount === 0 ? (
          <div class="empty-state">
            <div style={{ marginBottom: '10px' }}>
              <Sec9Flower size={24} active />
            </div>
            <div class="empty-state-title">NO ACTIVE CHANNELS</div>
            <p style={{ margin: '0 0 14px 0', fontSize: '11px' }}>
              Create a 1-step post-quantum invite or accept a peer token to open an encrypted
              channel.
            </p>
            <button
              type="button"
              class="btn btn-primary"
              onClick={() => store.navigate('invite')}
            >
              + INVITE PEER
            </button>
          </div>
        ) : (
          <div ref={listRef}>
            {state.sessions.map((session) => (
              <button
                key={session.sessionId}
                type="button"
                class="channel-row"
                onClick={() => void store.openChannel(session.sessionId)}
              >
                <div class="channel-main">
                  <div class="channel-top">
                    <Sec9Flower size={14} active />
                    <span class="channel-alias">{session.alias}</span>
                  </div>
                  <div class="channel-preview">{session.lastPreview || 'CHANNEL READY'}</div>
                </div>

                <div class="channel-right">
                  <span
                    class={`badge ${
                      session.verified ? 'badge-verified' : 'badge-unverified'
                    }`}
                  >
                    {session.verified ? 'VERIFIED' : 'UNVERIFIED'}
                  </span>
                  {session.unreadCount > 0 && (
                    <span class="unread-pill">{session.unreadCount}</span>
                  )}
                </div>
              </button>
            ))}

            {state.pendingInvites.map((invite) => {
              const expired = nowMs > invite.expiresAtMs;
              return (
                <div key={invite.id} class="channel-row" style={{ cursor: 'default' }}>
                  <div class="channel-main">
                    <div class="channel-top">
                      <Sec9Flower size={14} pending={!expired} active={false} />
                      <span class="channel-alias">{invite.alias}</span>
                    </div>
                    <div class="channel-preview">
                      {expired
                        ? 'Invite expired · Generate a new one'
                        : `TTL: ${formatRemainingTtl(invite.expiresAtMs, nowMs)} · Awaiting peer accept`}
                    </div>
                  </div>

                  <div class="channel-right">
                    <span class={`badge ${expired ? 'badge-expired' : 'badge-pending'}`}>
                      {expired ? 'EXPIRED' : 'PENDING HANDSHAKE'}
                    </span>
                    <div style={{ display: 'flex', gap: '4px' }}>
                      <button
                        type="button"
                        class="btn"
                        disabled={expired}
                        style={{ padding: '2px 6px', fontSize: '10px' }}
                        onClick={() => void handleCopyPending(invite.id, invite.inviteToken)}
                      >
                        {copiedInviteId === invite.id ? 'COPIED ✓' : 'COPY'}
                      </button>
                      <button
                        type="button"
                        class="btn"
                        style={{ padding: '2px 6px', fontSize: '10px' }}
                        onClick={() => void store.cancelPendingInvite(invite.id)}
                      >
                        CANCEL
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      <footer class="telemetry-bar">
        <span>
          <span class={relayDotClass} />
          RELAY: {relayLabel}
        </span>
        <span>VAULT: OPEN</span>
      </footer>
    </>
  );
}
