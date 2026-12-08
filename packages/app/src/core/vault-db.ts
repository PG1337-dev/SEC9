import type {
  BiometricMeta,
  ChannelSession,
  ChatMessage,
  OutboxRecord,
  PendingInvite,
  Preferences,
  VaultMeta,
} from './types';
import { DEFAULT_PREFERENCES } from './types';
import { wasmBridge } from '@sec9/crypto';

export const DB_NAME = 'sec9_vault_v1';
export const DB_VERSION = 1;

export const STORES = {
  META: 'meta',
  SESSIONS: 'sessions',
  MESSAGES: 'messages',
  OUTBOX: 'outbox',
  PENDING_INVITES: 'pending_invites',
} as const;

interface StoredMetaRow {
  key: string;
  value: unknown;
}

interface StoredSessionRow {
  sessionId: string;
  sessionBlobB64: string;
  encryptedMeta: string;
}

interface StoredMessageRow {
  id: string;
  sessionId: string;
  timestamp: number;
  encryptedPayload: string;
}

interface StoredPendingInviteRow {
  id: string;
  rdvMailboxIdHex: string;
  expiresAtMs: number;
  pendingBlobB64: string;
  encryptedMeta: string;
}

interface EncryptedSessionMeta {
  alias: string;
  verified: boolean;
  createdAt: number;
  lastActivityAt: number;
  lastPreview: string;
  unreadCount: number;
  readCapHex: string;
  readMailboxIdHex: string;
  sendMailboxIdHex: string;
  peerIkHex: string;
  ratchetCount: number;
  safetyDigits: string;
  glyphSeed: string;
}

interface EncryptedMessagePayload {
  direction: 'out' | 'in';
  text: string;
  status: 'queued' | 'sent' | 'received';
  ratchetCount: number;
}

interface EncryptedPendingMeta {
  alias: string;
  inviteToken: string;
  rdvReadCapHex: string;
  createdAt: number;
}

export interface RecordCipher {
  encryptRecord(storeName: string, recordKey: string, plaintextJson: string): string;
  decryptRecord(storeName: string, recordKey: string, ciphertextB64: string): string;
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export class VaultDB {
  private db: IDBDatabase | null = null;
  private readonly dbName: string;
  private readonly cipher: RecordCipher;

  constructor(dbName = DB_NAME, cipher: RecordCipher = wasmBridge) {
    this.dbName = dbName;
    this.cipher = cipher;
  }

  async open(): Promise<IDBDatabase> {
    if (this.db) return this.db;

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(this.dbName, DB_VERSION);

      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(STORES.META)) {
          database.createObjectStore(STORES.META, { keyPath: 'key' });
        }
        if (!database.objectStoreNames.contains(STORES.SESSIONS)) {
          database.createObjectStore(STORES.SESSIONS, { keyPath: 'sessionId' });
        }
        if (!database.objectStoreNames.contains(STORES.MESSAGES)) {
          const msgStore = database.createObjectStore(STORES.MESSAGES, { keyPath: 'id' });
          msgStore.createIndex('by_session', 'sessionId', { unique: false });
        }
        if (!database.objectStoreNames.contains(STORES.OUTBOX)) {
          const outboxStore = database.createObjectStore(STORES.OUTBOX, { keyPath: 'msgId' });
          outboxStore.createIndex('by_session', 'sessionId', { unique: false });
        }
        if (!database.objectStoreNames.contains(STORES.PENDING_INVITES)) {
          database.createObjectStore(STORES.PENDING_INVITES, { keyPath: 'id' });
        }
      };

      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    });

    this.db = db;
    return db;
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  // --- Meta & Preferences (unencrypted public metadata / salt / encrypted identity blob) ---

  async getVaultMeta(): Promise<VaultMeta | null> {
    const db = await this.open();
    const tx = db.transaction(STORES.META, 'readonly');
    const row = (await requestToPromise(
      tx.objectStore(STORES.META).get('vault_meta'),
    )) as StoredMetaRow | undefined;
    return row ? (row.value as VaultMeta) : null;
  }

  async saveVaultMeta(meta: VaultMeta): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORES.META, 'readwrite');
    tx.objectStore(STORES.META).put({ key: 'vault_meta', value: meta });
    await txDone(tx);
  }

  async getPreferences(): Promise<Preferences> {
    const db = await this.open();
    const tx = db.transaction(STORES.META, 'readonly');
    const row = (await requestToPromise(
      tx.objectStore(STORES.META).get('preferences'),
    )) as StoredMetaRow | undefined;
    if (!row || !row.value) return { ...DEFAULT_PREFERENCES };
    return { ...DEFAULT_PREFERENCES, ...(row.value as Partial<Preferences>) };
  }

  async savePreferences(prefs: Preferences): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORES.META, 'readwrite');
    tx.objectStore(STORES.META).put({ key: 'preferences', value: prefs });
    await txDone(tx);
  }

  async getBiometricMeta(): Promise<BiometricMeta | null> {
    const db = await this.open();
    const tx = db.transaction(STORES.META, 'readonly');
    const row = (await requestToPromise(
      tx.objectStore(STORES.META).get('biometric'),
    )) as StoredMetaRow | undefined;
    return row && row.value ? (row.value as BiometricMeta) : null;
  }

  async saveBiometricMeta(meta: BiometricMeta): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORES.META, 'readwrite');
    tx.objectStore(STORES.META).put({ key: 'biometric', value: meta });
    await txDone(tx);
  }

  async clearBiometricMeta(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORES.META, 'readwrite');
    tx.objectStore(STORES.META).delete('biometric');
    await txDone(tx);
  }

  // --- Serialization helpers (encrypt before opening IDB tx) ---

  private encodeSession(session: ChannelSession): StoredSessionRow {
    const meta: EncryptedSessionMeta = {
      alias: session.alias,
      verified: session.verified,
      createdAt: session.createdAt,
      lastActivityAt: session.lastActivityAt,
      lastPreview: session.lastPreview,
      unreadCount: session.unreadCount,
      readCapHex: session.readCapHex,
      readMailboxIdHex: session.readMailboxIdHex,
      sendMailboxIdHex: session.sendMailboxIdHex,
      peerIkHex: session.peerIkHex,
      ratchetCount: session.ratchetCount,
      safetyDigits: session.safetyDigits,
      glyphSeed: session.glyphSeed,
    };
    const encryptedMeta = this.cipher.encryptRecord(
      STORES.SESSIONS,
      session.sessionId,
      JSON.stringify(meta),
    );
    return {
      sessionId: session.sessionId,
      sessionBlobB64: session.sessionBlobB64,
      encryptedMeta,
    };
  }

  private decodeSession(row: StoredSessionRow): ChannelSession {
    const json = this.cipher.decryptRecord(
      STORES.SESSIONS,
      row.sessionId,
      row.encryptedMeta,
    );
    const meta = JSON.parse(json) as EncryptedSessionMeta;
    return {
      sessionId: row.sessionId,
      sessionBlobB64: row.sessionBlobB64,
      ...meta,
    };
  }

  private encodeMessage(msg: ChatMessage): StoredMessageRow {
    const payload: EncryptedMessagePayload = {
      direction: msg.direction,
      text: msg.text,
      status: msg.status,
      ratchetCount: msg.ratchetCount,
    };
    const encryptedPayload = this.cipher.encryptRecord(
      STORES.MESSAGES,
      msg.id,
      JSON.stringify(payload),
    );
    return {
      id: msg.id,
      sessionId: msg.sessionId,
      timestamp: msg.timestamp,
      encryptedPayload,
    };
  }

  private decodeMessage(row: StoredMessageRow): ChatMessage {
    const json = this.cipher.decryptRecord(
      STORES.MESSAGES,
      row.id,
      row.encryptedPayload,
    );
    const payload = JSON.parse(json) as EncryptedMessagePayload;
    return {
      id: row.id,
      sessionId: row.sessionId,
      timestamp: row.timestamp,
      ...payload,
    };
  }

  private encodePendingInvite(invite: PendingInvite): StoredPendingInviteRow {
    const meta: EncryptedPendingMeta = {
      alias: invite.alias,
      inviteToken: invite.inviteToken,
      rdvReadCapHex: invite.rdvReadCapHex,
      createdAt: invite.createdAt,
    };
    const encryptedMeta = this.cipher.encryptRecord(
      STORES.PENDING_INVITES,
      invite.id,
      JSON.stringify(meta),
    );
    return {
      id: invite.id,
      rdvMailboxIdHex: invite.rdvMailboxIdHex,
      expiresAtMs: invite.expiresAtMs,
      pendingBlobB64: invite.pendingBlobB64,
      encryptedMeta,
    };
  }

  private decodePendingInvite(row: StoredPendingInviteRow): PendingInvite {
    const json = this.cipher.decryptRecord(
      STORES.PENDING_INVITES,
      row.id,
      row.encryptedMeta,
    );
    const meta = JSON.parse(json) as EncryptedPendingMeta;
    return {
      id: row.id,
      rdvMailboxIdHex: row.rdvMailboxIdHex,
      expiresAtMs: row.expiresAtMs,
      pendingBlobB64: row.pendingBlobB64,
      ...meta,
    };
  }

  // --- Sessions ---

  async listSessions(): Promise<ChannelSession[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.SESSIONS, 'readonly');
    const rows = (await requestToPromise(
      tx.objectStore(STORES.SESSIONS).getAll(),
    )) as StoredSessionRow[];
    return rows
      .map((row) => this.decodeSession(row))
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  async saveSession(session: ChannelSession): Promise<void> {
    const row = this.encodeSession(session);
    const db = await this.open();
    const tx = db.transaction(STORES.SESSIONS, 'readwrite');
    tx.objectStore(STORES.SESSIONS).put(row);
    await txDone(tx);
  }

  /**
   * Atomically deletes a session, all its messages, and all its queued outbox entries (BURN CHANNEL).
   */
  async burnSession(sessionId: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([STORES.SESSIONS, STORES.MESSAGES, STORES.OUTBOX], 'readwrite');

    tx.objectStore(STORES.SESSIONS).delete(sessionId);

    const msgStore = tx.objectStore(STORES.MESSAGES);
    const msgIdx = msgStore.index('by_session');
    const msgKeys = await requestToPromise(msgIdx.getAllKeys(sessionId));
    for (const key of msgKeys) {
      msgStore.delete(key);
    }

    const outboxStore = tx.objectStore(STORES.OUTBOX);
    const outboxIdx = outboxStore.index('by_session');
    const outboxKeys = await requestToPromise(outboxIdx.getAllKeys(sessionId));
    for (const key of outboxKeys) {
      outboxStore.delete(key);
    }

    await txDone(tx);
  }

  // --- Messages ---

  async listMessages(sessionId: string): Promise<ChatMessage[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.MESSAGES, 'readonly');
    const idx = tx.objectStore(STORES.MESSAGES).index('by_session');
    const rows = (await requestToPromise(idx.getAll(sessionId))) as StoredMessageRow[];
    return rows
      .map((row) => this.decodeMessage(row))
      .sort((a, b) => a.timestamp - b.timestamp);
  }

  async hasMessage(messageId: string): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction(STORES.MESSAGES, 'readonly');
    const key = await requestToPromise(tx.objectStore(STORES.MESSAGES).getKey(messageId));
    return key !== undefined;
  }

  async updateMessageStatus(message: ChatMessage): Promise<void> {
    const row = this.encodeMessage(message);
    const db = await this.open();
    const tx = db.transaction(STORES.MESSAGES, 'readwrite');
    tx.objectStore(STORES.MESSAGES).put(row);
    await txDone(tx);
  }

  // --- Atomic Outbox ---

  /**
   * ATOMIC OUTBOX:
   * Persists the updated Double Ratchet session state, the encrypted local message,
   * and the opaque wire ciphertext outbox entry in ONE `readwrite` transaction.
   * Resolves strictly on `tx.oncomplete`. Callers MUST transmit `PUB` only after this resolves.
   */
  async commitOutgoingMessage(params: {
    session: ChannelSession;
    message: ChatMessage;
    outbox: OutboxRecord;
  }): Promise<void> {
    // Encrypt before opening IDB transaction so no async work stalls the tx.
    const sessionRow = this.encodeSession(params.session);
    const messageRow = this.encodeMessage(params.message);

    const db = await this.open();
    const tx = db.transaction(
      [STORES.SESSIONS, STORES.MESSAGES, STORES.OUTBOX],
      'readwrite',
    );
    tx.objectStore(STORES.SESSIONS).put(sessionRow);
    tx.objectStore(STORES.MESSAGES).put(messageRow);
    tx.objectStore(STORES.OUTBOX).put(params.outbox);

    await txDone(tx);
  }

  /**
   * Atomically persists an incoming decrypted message and the updated Double Ratchet session.
   */
  async commitIncomingMessage(params: {
    session: ChannelSession;
    message: ChatMessage;
  }): Promise<void> {
    const sessionRow = this.encodeSession(params.session);
    const messageRow = this.encodeMessage(params.message);

    const db = await this.open();
    const tx = db.transaction([STORES.SESSIONS, STORES.MESSAGES], 'readwrite');
    tx.objectStore(STORES.SESSIONS).put(sessionRow);
    tx.objectStore(STORES.MESSAGES).put(messageRow);

    await txDone(tx);
  }

  /**
   * Atomically stores a newly accepted invite session + its queued accept payload in outbox.
   */
  async commitAcceptedInvite(params: {
    session: ChannelSession;
    outbox: OutboxRecord;
  }): Promise<void> {
    const sessionRow = this.encodeSession(params.session);
    const db = await this.open();
    const tx = db.transaction([STORES.SESSIONS, STORES.OUTBOX], 'readwrite');
    tx.objectStore(STORES.SESSIONS).put(sessionRow);
    tx.objectStore(STORES.OUTBOX).put(params.outbox);
    await txDone(tx);
  }

  /**
   * Atomically promotes a pending invite into an active session and removes the pending invite.
   */
  async commitCompletedInvite(params: {
    pendingInviteId: string;
    session: ChannelSession;
  }): Promise<void> {
    const sessionRow = this.encodeSession(params.session);
    const db = await this.open();
    const tx = db.transaction([STORES.SESSIONS, STORES.PENDING_INVITES], 'readwrite');
    tx.objectStore(STORES.SESSIONS).put(sessionRow);
    tx.objectStore(STORES.PENDING_INVITES).delete(params.pendingInviteId);
    await txDone(tx);
  }

  // --- Outbox ---

  async getOutboxItem(msgId: string): Promise<OutboxRecord | null> {
    const db = await this.open();
    const tx = db.transaction(STORES.OUTBOX, 'readonly');
    const row = (await requestToPromise(
      tx.objectStore(STORES.OUTBOX).get(msgId),
    )) as OutboxRecord | undefined;
    return row ?? null;
  }

  async listOutbox(): Promise<OutboxRecord[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.OUTBOX, 'readonly');
    const rows = (await requestToPromise(
      tx.objectStore(STORES.OUTBOX).getAll(),
    )) as OutboxRecord[];
    return rows.sort((a, b) => a.createdAt - b.createdAt);
  }

  async deleteOutboxItem(msgId: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORES.OUTBOX, 'readwrite');
    tx.objectStore(STORES.OUTBOX).delete(msgId);
    await txDone(tx);
  }

  // --- Pending Invites ---

  async listPendingInvites(): Promise<PendingInvite[]> {
    const db = await this.open();
    const tx = db.transaction(STORES.PENDING_INVITES, 'readonly');
    const rows = (await requestToPromise(
      tx.objectStore(STORES.PENDING_INVITES).getAll(),
    )) as StoredPendingInviteRow[];
    return rows
      .map((row) => this.decodePendingInvite(row))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async savePendingInvite(invite: PendingInvite): Promise<void> {
    const row = this.encodePendingInvite(invite);
    const db = await this.open();
    const tx = db.transaction(STORES.PENDING_INVITES, 'readwrite');
    tx.objectStore(STORES.PENDING_INVITES).put(row);
    await txDone(tx);
  }

  async deletePendingInvite(id: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORES.PENDING_INVITES, 'readwrite');
    tx.objectStore(STORES.PENDING_INVITES).delete(id);
    await txDone(tx);
  }
}
