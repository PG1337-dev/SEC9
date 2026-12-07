import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ChannelSession, ChatMessage, OutboxRecord, PendingInvite } from '../core/types';
import { VaultDB, type RecordCipher } from '../core/vault-db';

/**
 * Deterministic mock cipher that binds AAD = `${storeName}:${recordKey}` to ciphertext
 * so tests verify record-level encryption & AAD binding.
 */
function createMockCipher(): RecordCipher {
  return {
    encryptRecord(storeName, recordKey, plaintextJson) {
      const envelope = JSON.stringify({ aad: `${storeName}:${recordKey}`, pt: plaintextJson });
      return Buffer.from(envelope, 'utf8').toString('base64');
    },
    decryptRecord(storeName, recordKey, ciphertextB64) {
      const envelope = JSON.parse(
        Buffer.from(ciphertextB64, 'base64').toString('utf8'),
      ) as { aad: string; pt: string };
      if (envelope.aad !== `${storeName}:${recordKey}`) {
        throw new Error(`AAD mismatch: expected ${storeName}:${recordKey}, got ${envelope.aad}`);
      }
      return envelope.pt;
    },
  };
}

function makeSession(overrides: Partial<ChannelSession> = {}): ChannelSession {
  return {
    sessionId: 'sess-1',
    alias: 'MOTOKO',
    verified: false,
    createdAt: 1000,
    lastActivityAt: 1000,
    lastPreview: '',
    unreadCount: 0,
    readCapHex: 'aa'.repeat(32),
    readMailboxIdHex: 'bb'.repeat(32),
    sendMailboxIdHex: 'cc'.repeat(32),
    peerIkHex: 'dd'.repeat(32),
    ratchetCount: 0,
    safetyDigits: '12345'.repeat(12),
    glyphSeed: '0123456789abcdef0123456789abcdef',
    sessionBlobB64: 'c2Vzc2lvbi1ibG9iLXYx',
    ...overrides,
  };
}

describe('VaultDB & Atomic Outbox', () => {
  let db: VaultDB;
  let dbSeq = 0;

  beforeEach(() => {
    dbSeq += 1;
    db = new VaultDB(`sec9_test_db_${Date.now()}_${dbSeq}`, createMockCipher());
  });

  it('commits session, message, and outbox atomically in one transaction', async () => {
    const session = makeSession({ ratchetCount: 1, lastPreview: 'hello section 9' });
    const message: ChatMessage = {
      id: 'msg-1',
      sessionId: session.sessionId,
      direction: 'out',
      text: 'hello section 9',
      timestamp: 2000,
      status: 'queued',
      ratchetCount: 1,
    };
    const outbox: OutboxRecord = {
      msgId: 'msg-1',
      sessionId: session.sessionId,
      toMailboxHex: session.sendMailboxIdHex,
      wirePayloadB64: 'd2lyZS1jaXBoZXJ0ZXh0',
      createdAt: 2000,
      kind: 'msg',
    };

    await db.commitOutgoingMessage({ session, message, outbox });

    const [sessions, messages, queued] = await Promise.all([
      db.listSessions(),
      db.listMessages(session.sessionId),
      db.listOutbox(),
    ]);

    expect(sessions).toHaveLength(1);
    expect(sessions[0].ratchetCount).toBe(1);
    expect(sessions[0].alias).toBe('MOTOKO');

    expect(messages).toHaveLength(1);
    expect(messages[0].text).toBe('hello section 9');
    expect(messages[0].status).toBe('queued');

    expect(queued).toHaveLength(1);
    expect(queued[0].wirePayloadB64).toBe('d2lyZS1jaXBoZXJ0ZXh0');
    expect(queued[0].toMailboxHex).toBe(session.sendMailboxIdHex);
  });

  it('deletes outbox item after publish without altering stored session/messages', async () => {
    const session = makeSession({ ratchetCount: 2 });
    const message: ChatMessage = {
      id: 'msg-2',
      sessionId: session.sessionId,
      direction: 'out',
      text: 'outbound retry payload',
      timestamp: 3000,
      status: 'queued',
      ratchetCount: 2,
    };
    const outbox: OutboxRecord = {
      msgId: 'msg-2',
      sessionId: session.sessionId,
      toMailboxHex: session.sendMailboxIdHex,
      wirePayloadB64: 'cmV0cnktcGF5bG9hZA==',
      createdAt: 3000,
      kind: 'msg',
    };

    await db.commitOutgoingMessage({ session, message, outbox });
    await db.deleteOutboxItem('msg-2');

    expect(await db.listOutbox()).toHaveLength(0);
    expect(await db.listMessages(session.sessionId)).toHaveLength(1);
  });

  it('promotes a pending invite to an active session atomically', async () => {
    const pending: PendingInvite = {
      id: 'inv-1',
      alias: 'BATOU',
      inviteToken: 's9://' + 'A'.repeat(64),
      rdvReadCapHex: '11'.repeat(32),
      rdvMailboxIdHex: '22'.repeat(32),
      pendingBlobB64: 'cGVuZGluZy1ibG9i',
      createdAt: 1000,
      expiresAtMs: 9999999999999,
    };

    await db.savePendingInvite(pending);
    expect(await db.listPendingInvites()).toHaveLength(1);

    const session = makeSession({ sessionId: 'sess-batou', alias: 'BATOU' });
    await db.commitCompletedInvite({ pendingInviteId: pending.id, session });

    expect(await db.listPendingInvites()).toHaveLength(0);
    const sessions = await db.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].alias).toBe('BATOU');
  });

  it('burns a channel by atomically erasing session, messages, and outbox entries', async () => {
    const s1 = makeSession({ sessionId: 'sess-burn' });
    const s2 = makeSession({ sessionId: 'sess-keep', alias: 'TOGUSA' });
    await db.saveSession(s2);

    await db.commitOutgoingMessage({
      session: s1,
      message: {
        id: 'm-burn',
        sessionId: s1.sessionId,
        direction: 'out',
        text: 'burn me',
        timestamp: 10,
        status: 'queued',
        ratchetCount: 1,
      },
      outbox: {
        msgId: 'm-burn',
        sessionId: s1.sessionId,
        toMailboxHex: s1.sendMailboxIdHex,
        wirePayloadB64: 'YnVybg==',
        createdAt: 10,
        kind: 'msg',
      },
    });

    await db.burnSession(s1.sessionId);

    const remainingSessions = await db.listSessions();
    expect(remainingSessions.map((s) => s.sessionId)).toEqual(['sess-keep']);
    expect(await db.listMessages(s1.sessionId)).toHaveLength(0);
    expect(await db.listOutbox()).toHaveLength(0);
  });
});
