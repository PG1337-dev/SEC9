import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  setWasmModuleForTesting,
  wasmBridge,
  type WasmCryptoModule,
} from '@sec9/crypto';

function createMockWasm(): WasmCryptoModule {
  return {
    init_or_unlock_vault: vi.fn((_pass, salt, _id) =>
      JSON.stringify({
        salt_b64: salt ?? 'new-salt-b64',
        identity_blob_b64: 'id-blob-b64',
        identity_pub_hex: 'aa'.repeat(32),
        is_new: !salt,
      }),
    ),
    wrap_vault_key_with_prf: vi.fn(() => 'wrapped-vault-key-b64'),
    unlock_vault_with_prf: vi.fn(() =>
      JSON.stringify({
        identity_pub_hex: 'aa'.repeat(32),
      }),
    ),
    lock_vault: vi.fn(),
    is_vault_unlocked: vi.fn(() => true),
    vault_encrypt_record: vi.fn((_s, _k, pt) => pt),
    vault_decrypt_record: vi.fn((_s, _k, ct) => ct),
    create_invite: vi.fn(() =>
      JSON.stringify({
        invite_token: 's9://' + 'A'.repeat(64),
        rdv_read_cap_hex: '11'.repeat(32),
        rdv_mailbox_id_hex: '22'.repeat(32),
        pending_invite_blob_b64: 'pending-blob',
        expires_at_ms: 9999999999,
      }),
    ),
    accept_invite: vi.fn(() =>
      JSON.stringify({
        session_id: 'sess-1',
        session_blob_b64: 'blob-1',
        rdv_mailbox_id_hex: '22'.repeat(32),
        accept_payload_b64: 'accept-wire',
        read_cap_hex: '33'.repeat(32),
        send_mailbox_id_hex: '44'.repeat(32),
        peer_ik_hex: '55'.repeat(32),
        safety_digits: ['12345', '67890', '11111', '22222', '33333', '44444', '55555', '66666', '77777', '88888', '99999', '00000'],
        glyph_seed: 0x00abcdef,
      }),
    ),
    complete_invite: vi.fn((rdvMailbox, pendingBlob, acceptPayload) =>
      JSON.stringify({
        session_id: `sess-${rdvMailbox.slice(0, 4)}`,
        session_blob_b64: `${pendingBlob}:${acceptPayload}`,
        read_cap_hex: '33'.repeat(32),
        send_mailbox_id_hex: '44'.repeat(32),
        peer_ik_hex: '55'.repeat(32),
        safety_digits: ['00001', '00002'],
        glyph_seed: 42,
      }),
    ),
    encrypt_message: vi.fn((sessionId, sessionBlob, plaintext) =>
      JSON.stringify({
        session_blob_b64: `${sessionId}:${sessionBlob}:next`,
        wire_payload_b64: Buffer.from(plaintext).toString('base64'),
        send_mailbox_id_hex: '44'.repeat(32),
        ratchet_count: 7,
      }),
    ),
    decrypt_message: vi.fn((sessionId, sessionBlob, wirePayload) =>
      JSON.stringify({
        session_blob_b64: `${sessionId}:${sessionBlob}:dec`,
        plaintext: Buffer.from(wirePayload, 'base64').toString('utf8'),
        ratchet_count: 8,
      }),
    ),
    get_session_info: vi.fn((sessionId) =>
      JSON.stringify({
        session_id: sessionId,
        read_cap_hex: '33'.repeat(32),
        send_mailbox_id_hex: '44'.repeat(32),
        peer_ik_hex: '55'.repeat(32),
        ratchet_count: 8,
        safety_digits: ['11111', '22222'],
        glyph_seed: 255,
      }),
    ),
  };
}

describe('wasm-bridge', () => {
  afterEach(() => {
    setWasmModuleForTesting(null);
  });

  it('parses JSON-string responses and normalizes safety_digits array and numeric glyph_seed', async () => {
    const mock = createMockWasm();
    setWasmModuleForTesting(mock);

    const unlocked = await wasmBridge.initOrUnlockVault('super-secret-pass');
    expect(unlocked.is_new).toBe(true);
    expect(unlocked.salt_b64).toBe('new-salt-b64');

    const accepted = wasmBridge.acceptInvite('s9://' + 'A'.repeat(64));
    expect(accepted.safety_digits).toBe(
      '123456789011111222223333344444555556666677777888889999900000',
    );
    expect(accepted.glyph_seed).toBe('00abcdef');

    const completed = wasmBridge.completeInvite('aabbccdd', 'pblob', 'apayload');
    expect(mock.complete_invite).toHaveBeenCalledWith('aabbccdd', 'pblob', 'apayload');
    expect(completed.session_id).toBe('sess-aabb');
    expect(completed.safety_digits).toBe('0000100002');
    expect(completed.glyph_seed).toBe('0000002a');

    const enc = wasmBridge.encryptMessage('sess-1', 'blob-0', 'hello');
    expect(mock.encrypt_message).toHaveBeenCalledWith('sess-1', 'blob-0', 'hello');
    expect(enc.ratchet_count).toBe(7);

    const dec = wasmBridge.decryptMessage('sess-1', enc.session_blob_b64, enc.wire_payload_b64);
    expect(mock.decrypt_message).toHaveBeenCalledWith(
      'sess-1',
      enc.session_blob_b64,
      enc.wire_payload_b64,
    );
    expect(dec.plaintext).toBe('hello');
    expect(dec.ratchet_count).toBe(8);

    const info = wasmBridge.getSessionInfo('sess-1', dec.session_blob_b64);
    expect(mock.get_session_info).toHaveBeenCalledWith('sess-1', dec.session_blob_b64);
    expect(info.safety_digits).toBe('1111122222');
    expect(info.glyph_seed).toBe('000000ff');
  });
});
