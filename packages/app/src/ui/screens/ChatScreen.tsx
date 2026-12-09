import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { formatRatchetCount } from '../../core/invite-utils';
import {
  buildQuoteSnippet,
  findQuotedMessageId,
  formatQuotedMessage,
  parseQuotedMessage,
} from '../../core/quote-utils';
import type { AppState, AppStore } from '../../core/store';
import { Sec9Flower, ShieldIcon } from '../components/Icons';

interface Props {
  state: AppState;
  store: AppStore;
}

interface ReplyTarget {
  id: string;
  senderLabel: string;
  snippet: string;
  rawBody: string;
}

const STICKY_THRESHOLD_PX = 60;
const MIN_TEXTAREA_PX = 34;
const MAX_TEXTAREA_PX = 96;
const HIGHLIGHT_DURATION_MS = 650;
const SWIPE_TRIGGER_PX = 48;
const SWIPE_MAX_PX = 64;

function formatTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function ChatScreen({ state, store }: Props): JSX.Element {
  const [draft, setDraft] = useState('');
  const [hasNewBelow, setHasNewBelow] = useState(false);
  const [replyTarget, setReplyTarget] = useState<ReplyTarget | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [swipeUi, setSwipeUi] = useState<{ id: string; offset: number } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    msgId: string;
    senderLabel: string;
    rawText: string;
    plainBody: string;
  } | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const replyTargetRef = useRef<ReplyTarget | null>(null);
  replyTargetRef.current = replyTarget;
  const contextMenuRef = useRef<typeof contextMenu>(null);
  contextMenuRef.current = contextMenu;
  const msgNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const swipeRef = useRef<{
    id: string;
    senderLabel: string;
    rawText: string;
    startX: number;
    startY: number;
    offset: number;
    active: boolean;
    cancelled: boolean;
  } | null>(null);
  const isNearBottomRef = useRef(true);
  const forceScrollNextRef = useRef(true);
  const prevCountRef = useRef(0);

  const session = state.sessions.find((s) => s.sessionId === state.activeSessionId) ?? null;
  const messages = session ? (state.messagesBySession[session.sessionId] ?? []) : [];

  // Auto-focus composer and reset scroll / reply state when entering a channel
  useEffect(() => {
    forceScrollNextRef.current = true;
    isNearBottomRef.current = true;
    prevCountRef.current = 0;
    setHasNewBelow(false);
    setReplyTarget(null);
    setContextMenu(null);
    setHighlightedMsgId(null);
    inputRef.current?.focus();
  }, [session?.sessionId]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  // Capture-phase Esc closes context menu first, then cancels active reply without closing chat
  useEffect(() => {
    const handleEsc = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      if (contextMenuRef.current !== null) {
        ev.preventDefault();
        contextMenuRef.current = null;
        setContextMenu(null);
        return;
      }
      if (replyTargetRef.current !== null) {
        ev.preventDefault();
        replyTargetRef.current = null;
        setReplyTarget(null);
      }
    };
    window.addEventListener('keydown', handleEsc, true);
    return () => window.removeEventListener('keydown', handleEsc, true);
  }, []);

  // Dismiss context menu on outside pointerdown or window blur
  useEffect(() => {
    if (!contextMenu) return;
    const handleDismiss = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest('.msg-context-menu')) return;
      setContextMenu(null);
    };
    window.addEventListener('pointerdown', handleDismiss, true);
    window.addEventListener('blur', handleDismiss);
    return () => {
      window.removeEventListener('pointerdown', handleDismiss, true);
      window.removeEventListener('blur', handleDismiss);
    };
  }, [contextMenu]);

  // Sticky-scroll: scroll down only if near bottom or after own send / initial open
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;

    const count = messages.length;
    const grew = count > prevCountRef.current;
    prevCountRef.current = count;

    if (forceScrollNextRef.current || isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      requestAnimationFrame(() => {
        if (listRef.current) {
          listRef.current.scrollTop = listRef.current.scrollHeight;
        }
      });
      forceScrollNextRef.current = false;
      setHasNewBelow(false);
    } else if (grew) {
      setHasNewBelow(true);
    }
  }, [session?.sessionId, messages.length]);

  // Keep chat pinned to latest message when mobile virtual keyboard resizes viewport
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;
    const handleViewportResize = () => {
      if (isNearBottomRef.current && listRef.current) {
        listRef.current.scrollTop = listRef.current.scrollHeight;
        requestAnimationFrame(() => {
          if (isNearBottomRef.current && listRef.current) {
            listRef.current.scrollTop = listRef.current.scrollHeight;
          }
        });
      }
    };
    vv.addEventListener('resize', handleViewportResize);
    return () => {
      vv.removeEventListener('resize', handleViewportResize);
    };
  }, []);

  const handleScroll = () => {
    if (contextMenuRef.current !== null) {
      contextMenuRef.current = null;
      setContextMenu(null);
    }
    const el = listRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distanceFromBottom <= STICKY_THRESHOLD_PX;
    isNearBottomRef.current = near;
    if (near && hasNewBelow) {
      setHasNewBelow(false);
    }
  };

  const scrollToBottom = () => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    isNearBottomRef.current = true;
    setHasNewBelow(false);
  };

  const jumpToMessage = (targetId: string) => {
    const node = msgNodesRef.current.get(targetId);
    if (!node) return;
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setHighlightedMsgId(targetId);
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedMsgId((prev) => (prev === targetId ? null : prev));
      highlightTimerRef.current = null;
    }, HIGHLIGHT_DURATION_MS);
  };

  const resizeTextarea = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = `${MIN_TEXTAREA_PX}px`;
    const nextHeight = Math.min(MAX_TEXTAREA_PX, Math.max(MIN_TEXTAREA_PX, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  };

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

  const startReply = (msgId: string, senderLabel: string, rawText: string) => {
    const { body } = parseQuotedMessage(rawText);
    const snippet = buildQuoteSnippet(rawText);
    const next: ReplyTarget = {
      id: msgId,
      senderLabel,
      snippet,
      rawBody: body,
    };
    replyTargetRef.current = next;
    setReplyTarget(next);
    inputRef.current?.focus();
  };

  const handleMsgTouchStart = (
    ev: TouchEvent,
    msgId: string,
    senderLabel: string,
    rawText: string,
  ) => {
    if (ev.touches.length !== 1) return;
    const t = ev.touches[0];
    swipeRef.current = {
      id: msgId,
      senderLabel,
      rawText,
      startX: t.clientX,
      startY: t.clientY,
      offset: 0,
      active: false,
      cancelled: false,
    };
  };

  const handleMsgTouchMove = (ev: TouchEvent) => {
    const s = swipeRef.current;
    if (!s || s.cancelled || ev.touches.length !== 1) return;
    const t = ev.touches[0];
    const dx = t.clientX - s.startX;
    const dy = t.clientY - s.startY;

    if (!s.active) {
      if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) {
        s.cancelled = true;
        return;
      }
      if (dx < -10 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        s.active = true;
      } else {
        return;
      }
    }

    const offset = Math.max(-SWIPE_MAX_PX, Math.min(0, dx));
    s.offset = offset;
    setSwipeUi({ id: s.id, offset });
  };

  const handleMsgTouchEnd = () => {
    const s = swipeRef.current;
    swipeRef.current = null;
    setSwipeUi(null);
    if (s && s.active && s.offset <= -SWIPE_TRIGGER_PX) {
      try {
        navigator.vibrate?.(12);
      } catch {
        // Vibration API unsupported
      }
      startReply(s.id, s.senderLabel, s.rawText);
    }
  };

  const handleMsgDblClick = (
    ev: MouseEvent,
    msgId: string,
    senderLabel: string,
    rawText: string,
  ) => {
    const target = ev.target as HTMLElement | null;
    if (target?.closest('button')) return;
    window.getSelection()?.removeAllRanges();
    startReply(msgId, senderLabel, rawText);
  };

  const handleMsgContextMenu = (
    ev: MouseEvent,
    msgId: string,
    senderLabel: string,
    rawText: string,
    plainBody: string,
  ) => {
    // Preserve native browser Copy menu when the user has highlighted text
    const selected = window.getSelection()?.toString().trim();
    if (selected) return;

    ev.preventDefault();
    const MENU_W = 168;
    const MENU_H = 74;
    const PAD = 8;
    const x = Math.max(PAD, Math.min(ev.clientX, window.innerWidth - MENU_W - PAD));
    const y = Math.max(PAD, Math.min(ev.clientY, window.innerHeight - MENU_H - PAD));
    setContextMenu({ x, y, msgId, senderLabel, rawText, plainBody });
  };

  const handleCopyMessage = async (text: string) => {
    setContextMenu(null);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API may be blocked in non-focused contexts
    }
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (!text) return;

    const activeReply = replyTarget;
    const wireText = activeReply
      ? formatQuotedMessage(activeReply.rawBody, text)
      : text;

    setDraft('');
    setReplyTarget(null);
    if (inputRef.current) {
      inputRef.current.style.height = `${MIN_TEXTAREA_PX}px`;
    }
    forceScrollNextRef.current = true;
    await store.sendMessage(session.sessionId, wireText);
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
        <span>{state.relayStatus === 'connected' ? 'RELAY: OK' : 'RELAY: QUEUED'}</span>
      </div>

      <div class="chat-stage">
        <main class="messages-list" ref={listRef} onScroll={handleScroll}>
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
              const senderLabel = isOut ? 'YOU' : session.alias;
              const deliveryMark = isOut
                ? msg.status === 'sent'
                  ? '✓✓'
                  : '✓'
                : '';
              const parsed = parseQuotedMessage(msg.text);
              const quotedTargetId = parsed.quote
                ? findQuotedMessageId(messages, msg.id, parsed.quote)
                : null;
              const isHighlighted = highlightedMsgId === msg.id;

              return (
                <div
                  key={msg.id}
                  ref={(el) => {
                    if (el) {
                      msgNodesRef.current.set(msg.id, el);
                    } else {
                      msgNodesRef.current.delete(msg.id);
                    }
                  }}
                  class={`msg-item ${isOut ? 'msg-out' : 'msg-in'}${
                    isHighlighted ? ' msg-highlight' : ''
                  }`}
                  style={
                    swipeUi?.id === msg.id
                      ? { transform: `translateX(${swipeUi.offset}px)`, transition: 'none' }
                      : undefined
                  }
                  onDblClick={(ev) => handleMsgDblClick(ev, msg.id, senderLabel, msg.text)}
                  onContextMenu={(ev) =>
                    handleMsgContextMenu(ev, msg.id, senderLabel, msg.text, parsed.body)
                  }
                  onTouchStart={(ev) => handleMsgTouchStart(ev, msg.id, senderLabel, msg.text)}
                  onTouchMove={handleMsgTouchMove}
                  onTouchEnd={handleMsgTouchEnd}
                  onTouchCancel={handleMsgTouchEnd}
                >
                  <div class="msg-meta">
                    <span>{senderLabel}</span>
                    <span class="msg-meta-right">
                      <button
                        type="button"
                        class="msg-reply-btn"
                        title="Reply (double-click or right-click)"
                        aria-label="Reply to message"
                        onClick={() => startReply(msg.id, senderLabel, msg.text)}
                      >
                        <span aria-hidden="true">↩</span>
                        <span class="msg-reply-label">REPLY</span>
                      </button>
                      <span>
                        {formatTime(msg.timestamp)}
                        {deliveryMark ? ` ${deliveryMark}` : ''}
                      </span>
                    </span>
                  </div>

                  {parsed.quote !== null &&
                    (quotedTargetId ? (
                      <button
                        type="button"
                        class="msg-quote msg-quote-btn"
                        onClick={() => jumpToMessage(quotedTargetId)}
                        title="Jump to quoted message"
                      >
                        {`> ${parsed.quote}`}
                      </button>
                    ) : (
                      <div class="msg-quote">{`> ${parsed.quote}`}</div>
                    ))}

                  {/* Strictly plain-text rendering — NEVER innerHTML or linkification */}
                  <div class="msg-text">{parsed.body}</div>
                </div>
              );
            })
          )}
        </main>

        {hasNewBelow && (
          <button
            type="button"
            class="scroll-new-btn"
            onClick={scrollToBottom}
            aria-label="Scroll to newest messages"
          >
            ↓ NEW
          </button>
        )}

        {contextMenu && (
          <div
            class="msg-context-menu"
            role="menu"
            aria-label="Message actions"
            style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          >
            <button
              type="button"
              role="menuitem"
              class="msg-context-item"
              onClick={() => {
                const target = contextMenu;
                setContextMenu(null);
                startReply(target.msgId, target.senderLabel, target.rawText);
              }}
            >
              <span>↩</span>
              <span>REPLY</span>
            </button>
            <button
              type="button"
              role="menuitem"
              class="msg-context-item"
              onClick={() => void handleCopyMessage(contextMenu.plainBody)}
            >
              <span>⧉</span>
              <span>COPY MESSAGE</span>
            </button>
          </div>
        )}
      </div>

      {replyTarget && (
        <div class="reply-bar" role="status" aria-label="Replying to message">
          <div class="reply-bar-text">
            <span class="reply-bar-sender">{`↩ ${replyTarget.senderLabel}: `}</span>
            <span>{replyTarget.snippet}</span>
          </div>
          <button
            type="button"
            class="reply-bar-cancel"
            aria-label="Cancel reply"
            title="Cancel reply (Esc)"
            onClick={() => setReplyTarget(null)}
          >
            ×
          </button>
        </div>
      )}

      <form
        class="chat-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
      >
        <textarea
          ref={inputRef}
          class="chat-input"
          rows={1}
          style={{ height: `${MIN_TEXTAREA_PX}px` }}
          placeholder="Message (Enter to send)…"
          value={draft}
          onInput={(e) => {
            const el = e.target as HTMLTextAreaElement;
            setDraft(el.value);
            resizeTextarea(el);
          }}
          onKeyDown={handleKeyDown}
          autoFocus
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
