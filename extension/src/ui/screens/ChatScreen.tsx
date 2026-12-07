import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { formatRatchetCount } from '../../core/invite-utils';
import type { AppState, AppStore } from '../../core/store';
import { Sec9Flower, ShieldIcon } from '../components/Icons';

interface Props {
  state: AppState;
  store: AppStore;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function ChatScreen({ state, store }: Props): JSX.Element {
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  const session = state.sessions.find((s) => s.sessionId === state.activeSessionId) ?? null;
  const messages = session ? (state.messagesBySession[session.sessionId] ?? []) : [];

  useEffect(() => {
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length]);

  if (!session) {
    return (
      <div class="screen-body">
        <div class="empty-state">
          <div class="empty-state-title">CHANNEL NOT FOUND</div>
          <button
            type="button"
            class="btn"
            onClick={() => store.navigate('channels')}
          >
            ← BACK TO CHANNELS
          </button>
        </div>
      </div>
    );
  }

  const handleSend = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    await store.sendMessage(session.sessionId, text);
  };

  const handleKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      void handleSend();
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
          <Sec9Flower size={14} active />
          <span class="top-bar-title">{session.alias}</span>
        </div>

        <div class="top-bar-actions">
          <button
            type="button"
            class={`badge badge-clickable ${
              session.verified ? 'badge-verified' : 'badge-unverified'
            }`}
            title="Open Channel Telemetry & Safety Number"
            onClick={() => store.navigate('verify', session.sessionId)}
          >
            <ShieldIcon />
            <span>{session.verified ? 'VERIFIED' : 'UNVERIFIED'}</span>
          </button>
        </div>
      </header>

      <div class="micro-strip">
        <span>ML-KEM-768 + X25519 · RATCHET {formatRatchetCount(session.ratchetCount)}</span>
        <span>{state.relayStatus === 'connected' ? 'ONLINE' : 'QUEUED'}</span>
      </div>

      <main class="messages-list" ref={listRef}>
        {state.error && <div class="error-banner">{state.error}</div>}

        {messages.length === 0 ? (
          <div class="empty-state" style={{ padding: '24px 12px' }}>
            <div class="empty-state-title">ENCRYPTED CHANNEL OPEN</div>
            <div style={{ fontSize: '11px' }}>
              Messages are end-to-end encrypted and padded to uniform buckets.
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const isOut = msg.direction === 'out';
            const deliveryMark = isOut
              ? msg.status === 'sent'
                ? '✓✓'
                : '✓'
              : '';
            return (
              <div
                key={msg.id}
                class={`msg-item ${isOut ? 'msg-out' : 'msg-in'}`}
              >
                <div class="msg-meta">
                  <span>{isOut ? 'YOU' : session.alias}</span>
                  <span>
                    {formatTime(msg.timestamp)}
                    {deliveryMark ? ` ${deliveryMark}` : ''}
                  </span>
                </div>
                {/* Strictly plain-text rendering — NEVER innerHTML */}
                <div class="msg-text">{msg.text}</div>
              </div>
            );
          })
        )}
      </main>

      <form
        class="chat-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
      >
        <textarea
          class="chat-input"
          rows={1}
          placeholder="Message (Enter to send)…"
          value={draft}
          onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
          onKeyDown={handleKeyDown}
        />
        <button
          type="submit"
          class="btn btn-primary"
          disabled={draft.trim().length === 0}
        >
          SEND
        </button>
      </form>
    </>
  );
}
