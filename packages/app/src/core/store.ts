import { wasmBridge } from '@sec9/crypto';
import {
  authenticateBiometricPrf,
  enrollBiometricPrf,
  isBiometricPrfSupported,
} from './biometric';
import {
  deriveMailboxIdHex,
  extractInviteToken,
  parseInviteToken,
  validateRelayUrl,
} from './invite-utils';
import {
  acquireSingleWriterLock,
  createActivityLockController,
  type ActivityLockController,
  type SingleWriterHandle,
} from './lock-guard';
import { clearUnreadBadge, getPlatform, setUnreadBadge } from './platform';
import { formatMessagePreview } from './quote-utils';
import { RelayClient, type RelayIncomingMsg } from './relay-client';
import { playUhOh } from './sound';
import {
  DEFAULT_PREFERENCES,
  type BiometricMeta,
  type ChannelSession,
  type ChatMessage,
  type OutboxRecord,
  type PendingInvite,
  type Preferences,
  type RelayStatus,
  type ScreenName,
  type VaultMeta,
} from './types';
import { VaultDB } from './vault-db';

export const MIN_PASSPHRASE_LENGTH = 8;

export interface AppState {
  screen: ScreenName;
  booting: boolean;
  hasExistingVault: boolean;
  vaultUnlocked: boolean;
  biometricSupported: boolean;
  biometricEnabled: boolean;
  identityPubHex: string;
  relayStatus: RelayStatus;
  preferences: Preferences;
  sessions: ChannelSession[];
  pendingInvites: PendingInvite[];
  activeSessionId: string | null;
  messagesBySession: Record<string, ChatMessage[]>;
  initialInviteInput: string | null;
  error: string | null;
  busy: boolean;
}

type Listener = () => void;

function applyThemeToDom(theme: Preferences['theme']): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-theme', theme);
  }
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class AppStore {
  private state: AppState = {
    screen: 'lock',
    booting: true,
    hasExistingVault: false,
    vaultUnlocked: false,
    biometricSupported: false,
    biometricEnabled: false,
    identityPubHex: '',
    relayStatus: 'disconnected',
    preferences: { ...DEFAULT_PREFERENCES },
    sessions: [],
    pendingInvites: [],
    activeSessionId: null,
    messagesBySession: {},
    initialInviteInput: null,
    error: null,
    busy: false,
  };

  private listeners = new Set<Listener>();
  private readonly db: VaultDB;
  private relay: RelayClient | null = null;
  private singleWriterLock: SingleWriterHandle | null = null;
  private activityLock: ActivityLockController | null = null;
  private vaultMeta: VaultMeta | null = null;
  private biometricMeta: BiometricMeta | null = null;
  private flushingOutbox = false;

  // [C1] Per-session mutex & sequential incoming relay queue
  private sessionLocks = new Map<string, Promise<void>>();
  private incomingQueue: Promise<void> = Promise.resolve();

  // [H1] Track in-flight outbox msg_ids awaiting relay pub_ack
  private inFlightMsgIds = new Set<string>();

  constructor(db = new VaultDB()) {
    this.db = db;
  }

  getState = (): AppState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private setState(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    if ('sessions' in patch || 'vaultUnlocked' in patch) {
      this.syncUnreadBadge();
    }
    for (const listener of this.listeners) {
      listener();
    }
  }

  private syncUnreadBadge(): void {
    if (!this.state.vaultUnlocked) {
      clearUnreadBadge();
      return;
    }
    let total = 0;
    for (const s of this.state.sessions) {
      total += Math.max(0, s.unreadCount);
    }
    setUnreadBadge(total);
  }

  /**
   * [C1] Serializes all state-mutating operations for a given session key
   * so Double Ratchet blobs & nonces are never reused concurrently.
   */
  private withSessionLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.sessionLocks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const cleanup = run.then(
      () => undefined,
      () => undefined,
    );
    this.sessionLocks.set(key, cleanup);
    void cleanup.finally(() => {
      if (this.sessionLocks.get(key) === cleanup) {
        this.sessionLocks.delete(key);
      }
    });
    return run;
  }

  clearError(): void {
    if (this.state.error) {
      this.setState({ error: null });
    }
  }

  setInitialInviteInput(token: string): void {
    const trimmed = token.trim();
    if (!trimmed) return;
    if (this.state.vaultUnlocked) {
      this.setState({
        initialInviteInput: trimmed,
        screen: 'invite',
        error: null,
      });
    } else {
      this.setState({ initialInviteInput: trimmed });
    }
  }

  consumeInitialInviteInput(): string | null {
    const val = this.state.initialInviteInput;
    if (val !== null) {
      this.setState({ initialInviteInput: null });
    }
    return val;
  }

  navigate(screen: ScreenName, sessionId?: string | null): void {
    const nextSessionId =
      sessionId !== undefined ? sessionId : this.state.activeSessionId;
    this.setState({
      screen,
      activeSessionId: nextSessionId,
      error: null,
    });
    if (screen === 'chat' && nextSessionId) {
      void this.openChannel(nextSessionId);
    }
  }

  async bootstrap(): Promise<void> {
    this.setState({ booting: true, error: null });

    // [Bug fix] Avoid re-requesting navigator.locks if this window already holds it.
    if (!this.singleWriterLock?.acquired) {
      const lock = await acquireSingleWriterLock();
      if (!lock.acquired) {
        this.setState({
          booting: false,
          screen: 'window-locked',
        });
        return;
      }
      this.singleWriterLock = lock;
    }

    try {
      const [prefs, meta, bioMeta] = await Promise.all([
        this.db.getPreferences(),
        this.db.getVaultMeta(),
        this.db.getBiometricMeta(),
      ]);
      this.vaultMeta = meta;
      this.biometricMeta = bioMeta;
      applyThemeToDom(prefs.theme);

      this.setState({
        booting: false,
        preferences: prefs,
        hasExistingVault: meta !== null,
        biometricSupported: isBiometricPrfSupported(),
        biometricEnabled: bioMeta !== null,
        screen: 'lock',
      });
    } catch (err) {
      this.setState({
        booting: false,
        screen: 'lock',
        error: err instanceof Error ? err.message : 'Failed to initialize vault storage.',
      });
    }
  }

  async retryWindowLock(): Promise<void> {
    await this.bootstrap();
  }

  async unlockVault(passphrase: string): Promise<boolean> {
    if (this.state.busy || this.state.vaultUnlocked) {
      return false;
    }
    if (!passphrase || passphrase.length < MIN_PASSPHRASE_LENGTH) {
      this.setState({
        error: `Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`,
      });
      return false;
    }

    this.setState({ busy: true, error: null });
    try {
      const res = await wasmBridge.initOrUnlockVault(
        passphrase,
        this.vaultMeta?.saltB64,
        this.vaultMeta?.identityBlobB64,
      );

      if (res.is_new || !this.vaultMeta) {
        const meta: VaultMeta = {
          saltB64: res.salt_b64,
          identityBlobB64: res.identity_blob_b64,
          identityPubHex: res.identity_pub_hex,
        };
        await this.db.saveVaultMeta(meta);
        this.vaultMeta = meta;
      }

      await this.finishUnlock(res.identity_pub_hex);
      return true;
    } catch (err) {
      this.setState({
        busy: false,
        error: err instanceof Error ? err.message : 'Invalid passphrase or corrupted vault.',
      });
      return false;
    }
  }

  private async finishUnlock(identityPubHex: string): Promise<void> {
    const [sessions, pendingInvites] = await Promise.all([
      this.db.listSessions(),
      this.db.listPendingInvites(),
    ]);

    getPlatform().requestPersistentStorage();

    const nextScreen: ScreenName = this.state.initialInviteInput ? 'invite' : 'channels';

    this.setState({
      busy: false,
      vaultUnlocked: true,
      hasExistingVault: true,
      identityPubHex,
      sessions,
      pendingInvites,
      messagesBySession: {},
      screen: nextScreen,
      error: null,
    });

    this.startActivityLock();
    this.connectRelay();
  }

  async unlockVaultWithBiometrics(): Promise<boolean> {
    if (this.state.busy || this.state.vaultUnlocked) {
      return false;
    }
    if (!this.vaultMeta || !this.biometricMeta) {
      this.setState({
        error: 'Biometric unlock is not configured. Use your master passphrase.',
      });
      return false;
    }

    this.setState({ busy: true, error: null });
    try {
      const identityBlobB64 = this.vaultMeta.identityBlobB64;
      const res = await authenticateBiometricPrf(
        this.biometricMeta,
        (prfSecret, prfSalt, credentialIdB64, wrappedVaultKeyB64) =>
          wasmBridge.unlockVaultWithPrf(
            prfSecret,
            prfSalt,
            credentialIdB64,
            wrappedVaultKeyB64,
            identityBlobB64,
          ),
      );
      await this.finishUnlock(res.identity_pub_hex);
      return true;
    } catch (err) {
      this.setState({
        busy: false,
        error:
          err instanceof Error
            ? `${err.message} You can still unlock with your master passphrase.`
            : 'Biometric unlock failed. Unlock with your master passphrase.',
      });
      return false;
    }
  }

  async enableBiometrics(): Promise<{ ok: boolean; error?: string }> {
    if (!this.state.vaultUnlocked) {
      return { ok: false, error: 'Vault must be unlocked first.' };
    }
    try {
      const meta = await enrollBiometricPrf((prfSecret, prfSalt, credentialIdB64) =>
        wasmBridge.wrapVaultKeyWithPrf(prfSecret, prfSalt, credentialIdB64),
      );
      await this.db.saveBiometricMeta(meta);
      this.biometricMeta = meta;
      this.setState({ biometricEnabled: true, error: null });
      return { ok: true };
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to enable biometric unlock.';
      return { ok: false, error: msg };
    }
  }

  async disableBiometrics(): Promise<void> {
    await this.db.clearBiometricMeta();
    this.biometricMeta = null;
    this.setState({ biometricEnabled: false });
  }

  lockVault(): void {
    this.activityLock?.stop();
    this.activityLock = null;
    this.inFlightMsgIds.clear();

    if (this.relay) {
      this.relay.clearSubscriptions();
      this.relay.disconnect();
      this.relay = null;
    }

    wasmBridge.lockVault();
    clearUnreadBadge();

    this.setState({
      vaultUnlocked: false,
      relayStatus: 'disconnected',
      sessions: [],
      pendingInvites: [],
      activeSessionId: null,
      messagesBySession: {},
      screen: 'lock',
      error: null,
      busy: false,
    });
  }

  private startActivityLock(): void {
    this.activityLock?.stop();
    this.activityLock = createActivityLockController(() => {
      this.lockVault();
    });
    this.activityLock.start();
  }

  private connectRelay(): void {
    if (this.relay) {
      this.relay.disconnect();
    }
    this.inFlightMsgIds.clear();

    const client = new RelayClient({
      url: this.state.preferences.relayUrl,
      onStatusChange: (status) => {
        this.setState({ relayStatus: status });
      },
      onConnected: () => {
        this.inFlightMsgIds.clear();
        void this.flushOutbox();
      },
      onDisconnected: () => {
        this.inFlightMsgIds.clear();
      },
      onPubAck: (msgId) => {
        void this.handlePubAck(msgId);
      },
      onMessage: (msg) => {
        this.enqueueIncomingRelayMsg(msg);
      },
    });

    this.relay = client;

    const caps: string[] = [];
    for (const s of this.state.sessions) {
      caps.push(s.readCapHex);
    }
    for (const p of this.state.pendingInvites) {
      if (p.expiresAtMs > Date.now()) {
        caps.push(p.rdvReadCapHex);
      }
    }
    if (caps.length > 0) {
      client.subscribe(caps);
    }

    client.connect();
  }

  async openChannel(sessionId: string): Promise<void> {
    await this.withSessionLock(sessionId, async () => {
      const messages = await this.db.listMessages(sessionId);
      const current = this.state.sessions.find((s) => s.sessionId === sessionId);
      let nextSessions = this.state.sessions;

      if (current && current.unreadCount > 0) {
        const updated: ChannelSession = { ...current, unreadCount: 0 };
        await this.db.saveSession(updated);
        nextSessions = this.state.sessions.map((s) =>
          s.sessionId === sessionId ? updated : s,
        );
      }

      this.setState({
        screen: 'chat',
        activeSessionId: sessionId,
        sessions: nextSessions,
        messagesBySession: {
          ...this.state.messagesBySession,
          [sessionId]: messages,
        },
        error: null,
      });
    });
  }

  async createInvite(aliasInput: string): Promise<PendingInvite | null> {
    if (!this.state.vaultUnlocked) return null;
    this.setState({ busy: true, error: null });
    try {
      const alias = aliasInput.trim() || `NODE-${Math.floor(1000 + Math.random() * 9000)}`;
      const res = wasmBridge.createInvite();
      const pending: PendingInvite = {
        id: generateId(),
        alias,
        inviteToken: res.invite_token,
        rdvReadCapHex: res.rdv_read_cap_hex,
        rdvMailboxIdHex: res.rdv_mailbox_id_hex,
        pendingBlobB64: res.pending_invite_blob_b64,
        createdAt: Date.now(),
        expiresAtMs: res.expires_at_ms,
      };

      await this.db.savePendingInvite(pending);
      this.relay?.subscribe([pending.rdvReadCapHex]);

      this.setState({
        busy: false,
        pendingInvites: [pending, ...this.state.pendingInvites],
      });
      return pending;
    } catch (err) {
      this.setState({
        busy: false,
        error: err instanceof Error ? err.message : 'Failed to create invite.',
      });
      return null;
    }
  }

  async cancelPendingInvite(id: string): Promise<void> {
    const target = this.state.pendingInvites.find((p) => p.id === id);
    await this.db.deletePendingInvite(id);
    if (target) {
      this.relay?.unsubscribe([target.rdvReadCapHex]);
    }
    this.setState({
      pendingInvites: this.state.pendingInvites.filter((p) => p.id !== id),
    });
  }

  async acceptInvite(inviteToken: string, aliasInput: string): Promise<ChannelSession | null> {
    if (!this.state.vaultUnlocked) return null;

    const extracted = extractInviteToken(inviteToken);
    const validation = parseInviteToken(extracted);
    if (!validation.valid || !validation.parsed) {
      this.setState({ error: validation.error ?? 'Invalid invite token.' });
      return null;
    }

    this.setState({ busy: true, error: null });
    try {
      const res = wasmBridge.acceptInvite(validation.parsed.raw);
      const readMailboxIdHex = await deriveMailboxIdHex(res.read_cap_hex);
      const now = Date.now();
      const alias = aliasInput.trim() || `PEER-${res.peer_ik_hex.slice(0, 6).toUpperCase()}`;

      const session: ChannelSession = {
        sessionId: res.session_id,
        alias,
        verified: false,
        createdAt: now,
        lastActivityAt: now,
        lastPreview: 'PQ-HYBRID CHANNEL ESTABLISHED',
        unreadCount: 0,
        readCapHex: res.read_cap_hex,
        readMailboxIdHex,
        sendMailboxIdHex: res.send_mailbox_id_hex,
        peerIkHex: res.peer_ik_hex,
        ratchetCount: 0,
        safetyDigits: res.safety_digits,
        glyphSeed: res.glyph_seed,
        sessionBlobB64: res.session_blob_b64,
      };

      const outbox: OutboxRecord = {
        msgId: generateId(),
        sessionId: session.sessionId,
        toMailboxHex: res.rdv_mailbox_id_hex,
        wirePayloadB64: res.accept_payload_b64,
        createdAt: now,
        kind: 'accept',
      };

      await this.db.commitAcceptedInvite({ session, outbox });

      this.relay?.subscribe([session.readCapHex]);

      this.setState({
        busy: false,
        sessions: [session, ...this.state.sessions],
        activeSessionId: session.sessionId,
        messagesBySession: {
          ...this.state.messagesBySession,
          [session.sessionId]: [],
        },
        screen: 'chat',
        error: null,
      });

      // Strictly after IndexedDB tx.oncomplete, publish accept frame via outbox.
      void this.flushOutbox();
      return session;
    } catch (err) {
      this.setState({
        busy: false,
        error: err instanceof Error ? err.message : 'Failed to accept invite.',
      });
      return null;
    }
  }

  async sendMessage(sessionId: string, rawText: string): Promise<boolean> {
    const text = rawText.trim();
    if (!text || !this.state.vaultUnlocked) return false;

    return this.withSessionLock(sessionId, async () => {
      if (!this.state.vaultUnlocked) return false;

      // Always re-read latest session strictly inside withSessionLock
      const currentSession = this.state.sessions.find((s) => s.sessionId === sessionId);
      if (!currentSession) return false;

      try {
        const enc = wasmBridge.encryptMessage(
          currentSession.sessionId,
          currentSession.sessionBlobB64,
          text,
        );
        const now = Date.now();
        const msgId = generateId();

        const updatedSession: ChannelSession = {
          ...currentSession,
          sessionBlobB64: enc.session_blob_b64,
          sendMailboxIdHex: enc.send_mailbox_id_hex || currentSession.sendMailboxIdHex,
          ratchetCount: enc.ratchet_count,
          lastActivityAt: now,
          lastPreview: formatMessagePreview(text),
        };

        const message: ChatMessage = {
          id: msgId,
          sessionId,
          direction: 'out',
          text,
          timestamp: now,
          status: 'queued',
          ratchetCount: enc.ratchet_count,
        };

        const outbox: OutboxRecord = {
          msgId,
          sessionId,
          toMailboxHex: updatedSession.sendMailboxIdHex,
          wirePayloadB64: enc.wire_payload_b64,
          createdAt: now,
          kind: 'msg',
        };

        // ATOMIC OUTBOX: commit sessions + messages + outbox in a single IDB readwrite tx.
        await this.db.commitOutgoingMessage({
          session: updatedSession,
          message,
          outbox,
        });

        const prevMsgs = this.state.messagesBySession[sessionId] ?? [];
        const nextSessions = this.state.sessions
          .map((s) => (s.sessionId === sessionId ? updatedSession : s))
          .sort((a, b) => b.lastActivityAt - a.lastActivityAt);

        this.setState({
          sessions: nextSessions,
          messagesBySession: {
            ...this.state.messagesBySession,
            [sessionId]: [...prevMsgs, message],
          },
          error: null,
        });

        // Strictly AFTER tx.oncomplete, flush wire ciphertext over WebSocket.
        await this.flushOutbox();
        return true;
      } catch (err) {
        this.setState({
          error: err instanceof Error ? err.message : 'Failed to encrypt message.',
        });
        return false;
      }
    });
  }

  /**
   * [H1] Publishes queued outbox frames without deleting them from IndexedDB.
   * Outbox deletion and `'sent'` status transition happen strictly on `pub_ack`.
   */
  async flushOutbox(): Promise<void> {
    if (!this.state.vaultUnlocked || !this.relay?.isConnected() || this.flushingOutbox) {
      return;
    }
    this.flushingOutbox = true;
    try {
      const items = await this.db.listOutbox();
      for (const item of items) {
        if (!this.relay?.isConnected()) break;
        if (this.inFlightMsgIds.has(item.msgId)) continue;

        const sent = this.relay.publish(item.toMailboxHex, item.msgId, item.wirePayloadB64);
        if (!sent) break;
        this.inFlightMsgIds.add(item.msgId);
      }
    } finally {
      this.flushingOutbox = false;
    }
  }

  /**
   * [H1] Finalizes outbox removal and message `'sent'` status upon relay `pub_ack`.
   */
  private async handlePubAck(msgId: string): Promise<void> {
    this.inFlightMsgIds.delete(msgId);
    if (!this.state.vaultUnlocked) return;

    const item = await this.db.getOutboxItem(msgId);
    if (!item) return;

    await this.db.deleteOutboxItem(msgId);

    if (item.kind === 'msg') {
      await this.withSessionLock(item.sessionId, async () => {
        const list = this.state.messagesBySession[item.sessionId];
        const existing = list?.find((m) => m.id === msgId);
        if (existing && existing.status !== 'sent') {
          const updated: ChatMessage = { ...existing, status: 'sent' };
          await this.db.updateMessageStatus(updated);
          this.setState({
            messagesBySession: {
              ...this.state.messagesBySession,
              [item.sessionId]: (this.state.messagesBySession[item.sessionId] ?? []).map(
                (m) => (m.id === msgId ? updated : m),
              ),
            },
          });
        } else if (!existing) {
          const storedMsgs = await this.db.listMessages(item.sessionId);
          const stored = storedMsgs.find((m) => m.id === msgId);
          if (stored && stored.status !== 'sent') {
            await this.db.updateMessageStatus({ ...stored, status: 'sent' });
          }
        }
      });
    }
  }

  /**
   * [C1] Enqueues incoming relay messages onto a global FIFO promise chain so
   * offline bursts are decrypted and committed strictly in order.
   */
  private enqueueIncomingRelayMsg(msg: RelayIncomingMsg): void {
    this.incomingQueue = this.incomingQueue
      .then(() => this.handleIncomingRelayMsg(msg))
      .catch((err) => {
        console.warn('[SEC9] incoming message queue error', err);
      });
  }

  private async handleIncomingRelayMsg(msg: RelayIncomingMsg): Promise<void> {
    if (!this.state.vaultUnlocked) return;

    // 1. Check if this is an Accept frame for a pending invite
    const pendingMatch = this.state.pendingInvites.find(
      (p) => p.rdvMailboxIdHex === msg.to,
    );
    if (pendingMatch) {
      await this.withSessionLock(`invite:${pendingMatch.id}`, async () => {
        const pending = this.state.pendingInvites.find((p) => p.id === pendingMatch.id);
        if (!pending) return;

        // [H2] Enforce client-side invite TTL before completing handshake
        if (Date.now() > pending.expiresAtMs) {
          await this.db.deletePendingInvite(pending.id);
          this.relay?.unsubscribe([pending.rdvReadCapHex]);
          this.setState({
            pendingInvites: this.state.pendingInvites.filter((p) => p.id !== pending.id),
          });
          return;
        }

        try {
          const res = wasmBridge.completeInvite(
            pending.rdvMailboxIdHex,
            pending.pendingBlobB64,
            msg.payload,
          );
          const readMailboxIdHex = await deriveMailboxIdHex(res.read_cap_hex);
          const now = Date.now();

          const session: ChannelSession = {
            sessionId: res.session_id,
            alias: pending.alias,
            verified: false,
            createdAt: now,
            lastActivityAt: now,
            lastPreview: 'HANDSHAKE COMPLETED',
            unreadCount: 1,
            readCapHex: res.read_cap_hex,
            readMailboxIdHex,
            sendMailboxIdHex: res.send_mailbox_id_hex,
            peerIkHex: res.peer_ik_hex,
            ratchetCount: 0,
            safetyDigits: res.safety_digits,
            glyphSeed: res.glyph_seed,
            sessionBlobB64: res.session_blob_b64,
          };

          await this.db.commitCompletedInvite({
            pendingInviteId: pending.id,
            session,
          });

          this.relay?.ack(msg.to, msg.msg_id);
          this.relay?.unsubscribe([pending.rdvReadCapHex]);
          this.relay?.subscribe([session.readCapHex]);

          this.setState({
            pendingInvites: this.state.pendingInvites.filter((p) => p.id !== pending.id),
            sessions: [session, ...this.state.sessions],
          });

          playUhOh({
            enabled: this.state.preferences.soundEnabled,
            vaultUnlocked: this.state.vaultUnlocked,
          });
        } catch (err) {
          console.warn('[SEC9] complete_invite failed', err);
          this.setState({
            error: err instanceof Error ? err.message : 'Handshake completion failed.',
          });
        }
      });
      return;
    }

    // 2. Otherwise match an active session mailbox
    const sessionMatch = this.state.sessions.find((s) => s.readMailboxIdHex === msg.to);
    if (!sessionMatch) return;

    await this.withSessionLock(sessionMatch.sessionId, async () => {
      if (!this.state.vaultUnlocked) return;

      // Always re-read latest session strictly inside withSessionLock
      const session = this.state.sessions.find(
        (s) => s.sessionId === sessionMatch.sessionId,
      );
      if (!session) return;

      // Deduplicate redelivered messages
      if (await this.db.hasMessage(msg.msg_id)) {
        this.relay?.ack(msg.to, msg.msg_id);
        return;
      }

      try {
        const dec = wasmBridge.decryptMessage(
          session.sessionId,
          session.sessionBlobB64,
          msg.payload,
        );
        const now = Date.now();
        const isViewing =
          this.state.screen === 'chat' && this.state.activeSessionId === session.sessionId;

        const updatedSession: ChannelSession = {
          ...session,
          sessionBlobB64: dec.session_blob_b64,
          ratchetCount: dec.ratchet_count,
          lastActivityAt: now,
          lastPreview: formatMessagePreview(dec.plaintext),
          unreadCount: isViewing ? 0 : session.unreadCount + 1,
        };

        const message: ChatMessage = {
          id: msg.msg_id,
          sessionId: session.sessionId,
          direction: 'in',
          text: dec.plaintext,
          timestamp: now,
          status: 'received',
          ratchetCount: dec.ratchet_count,
        };

        await this.db.commitIncomingMessage({
          session: updatedSession,
          message,
        });

        this.relay?.ack(msg.to, msg.msg_id);

        const nextSessions = this.state.sessions
          .map((s) => (s.sessionId === session.sessionId ? updatedSession : s))
          .sort((a, b) => b.lastActivityAt - a.lastActivityAt);

        const prevMsgs = this.state.messagesBySession[session.sessionId];
        const nextMessagesBySession = prevMsgs
          ? {
              ...this.state.messagesBySession,
              [session.sessionId]: [...prevMsgs, message],
            }
          : this.state.messagesBySession;

        this.setState({
          sessions: nextSessions,
          messagesBySession: nextMessagesBySession,
        });

        playUhOh({
          enabled: this.state.preferences.soundEnabled,
          vaultUnlocked: this.state.vaultUnlocked,
        });
      } catch (err) {
        console.warn('[SEC9] decrypt failed', err);
      }
    });
  }

  async toggleVerified(sessionId: string): Promise<void> {
    await this.withSessionLock(sessionId, async () => {
      const target = this.state.sessions.find((s) => s.sessionId === sessionId);
      if (!target) return;

      const updated: ChannelSession = { ...target, verified: !target.verified };
      await this.db.saveSession(updated);
      this.setState({
        sessions: this.state.sessions.map((s) =>
          s.sessionId === sessionId ? updated : s,
        ),
      });
    });
  }

  async renameChannel(sessionId: string, newAlias: string): Promise<boolean> {
    if (!this.state.vaultUnlocked) return false;
    const trimmed = newAlias.trim().replace(/[\r\n]+/g, ' ').slice(0, 48).trim();
    if (!trimmed) return false;

    return this.withSessionLock(sessionId, async () => {
      if (!this.state.vaultUnlocked) return false;
      const target = this.state.sessions.find((s) => s.sessionId === sessionId);
      if (!target) return false;

      const updated: ChannelSession = { ...target, alias: trimmed };
      await this.db.saveSession(updated);
      this.setState({
        sessions: this.state.sessions.map((s) =>
          s.sessionId === sessionId ? updated : s,
        ),
      });
      return true;
    });
  }

  async burnChannel(sessionId: string): Promise<void> {
    await this.withSessionLock(sessionId, async () => {
      const target = this.state.sessions.find((s) => s.sessionId === sessionId);
      if (target) {
        this.relay?.unsubscribe([target.readCapHex]);
      }
      await this.db.burnSession(sessionId);

      const nextMessages = { ...this.state.messagesBySession };
      delete nextMessages[sessionId];

      this.setState({
        sessions: this.state.sessions.filter((s) => s.sessionId !== sessionId),
        messagesBySession: nextMessages,
        activeSessionId:
          this.state.activeSessionId === sessionId ? null : this.state.activeSessionId,
        screen: 'channels',
        error: null,
      });
    });
  }

  async updatePreferences(patch: Partial<Preferences>): Promise<boolean> {
    const normalizedPatch: Partial<Preferences> = { ...patch };

    if (patch.relayUrl !== undefined) {
      const check = validateRelayUrl(patch.relayUrl);
      if (!check.valid || !check.normalized) {
        this.setState({ error: check.error ?? 'Invalid Relay URL.' });
        return false;
      }
      normalizedPatch.relayUrl = check.normalized;
    }

    const next: Preferences = { ...this.state.preferences, ...normalizedPatch };
    await this.db.savePreferences(next);
    applyThemeToDom(next.theme);
    if (normalizedPatch.relayUrl && this.relay) {
      this.relay.setUrl(normalizedPatch.relayUrl);
    }
    this.setState({ preferences: next, error: null });
    return true;
  }

  toggleSound(): void {
    void this.updatePreferences({
      soundEnabled: !this.state.preferences.soundEnabled,
    });
  }

  testSound(): void {
    playUhOh({
      enabled: true,
      vaultUnlocked: true,
      force: true,
    });
  }

  dispose(): void {
    clearUnreadBadge();
    this.lockVault();
    this.singleWriterLock?.release();
    this.singleWriterLock = null;
    this.db.close();
  }
}

export const appStore = new AppStore();
