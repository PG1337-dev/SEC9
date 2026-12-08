import type {
  AcceptInviteResult,
  CompleteInviteResult,
  CreateInviteResult,
  DecryptMessageResult,
  EncryptMessageResult,
  InitOrUnlockResult,
  SessionInfoResult,
} from './types';

export interface WasmCryptoModule {
  init_or_unlock_vault(
    passphrase: string,
    salt_b64: string | undefined,
    identity_blob_b64: string | undefined,
  ): unknown;
  wrap_vault_key_with_prf(
    prf_secret: Uint8Array,
    prf_salt: Uint8Array,
    credential_id_b64: string,
  ): string;
  unlock_vault_with_prf(
    prf_secret: Uint8Array,
    prf_salt: Uint8Array,
    credential_id_b64: string,
    wrapped_vault_key_b64: string,
    identity_blob_b64: string,
  ): unknown;
  lock_vault(): void;
  is_vault_unlocked(): boolean;
  vault_encrypt_record(
    store_name: string,
    record_key: string,
    plaintext_json: string,
  ): string;
  vault_decrypt_record(
    store_name: string,
    record_key: string,
    ciphertext_b64: string,
  ): string;
  create_invite(): unknown;
  accept_invite(invite_token: string): unknown;
  complete_invite(
    rdv_mailbox_id_hex: string,
    pending_invite_blob_b64: string,
    accept_payload_b64: string,
  ): unknown;
  encrypt_message(
    session_id: string,
    session_blob_b64: string,
    plaintext: string,
  ): unknown;
  decrypt_message(
    session_id: string,
    session_blob_b64: string,
    wire_payload_b64: string,
  ): unknown;
  get_session_info(session_id: string, session_blob_b64: string): unknown;
}

let wasmInstance: WasmCryptoModule | null = null;
let loadPromise: Promise<WasmCryptoModule> | null = null;

function parseWasmJson<T>(raw: unknown): T {
  if (typeof raw === 'string') {
    return JSON.parse(raw) as T;
  }
  return raw as T;
}

function normalizeSafetyDigits(val: unknown): string {
  if (Array.isArray(val)) {
    return val.map((v) => String(v)).join('');
  }
  return typeof val === 'string' ? val : String(val ?? '');
}

function normalizeGlyphSeed(val: unknown): string {
  if (typeof val === 'number') {
    return (val >>> 0).toString(16).padStart(8, '0');
  }
  return typeof val === 'string' ? val : String(val ?? '');
}

/**
 * Allows tests to inject a deterministic mock WASM module.
 */
export function setWasmModuleForTesting(mod: WasmCryptoModule | null): void {
  wasmInstance = mod;
  loadPromise = null;
}

/**
 * Lazily loads and initializes the compiled Rust WASM crypto module.
 * All private keys and VaultKey live strictly inside WASM linear memory.
 */
export async function ensureWasmLoaded(): Promise<WasmCryptoModule> {
  if (wasmInstance) {
    return wasmInstance;
  }
  if (!loadPromise) {
    loadPromise = (async () => {
      const mod = await import('../wasm/crypto_wasm.js');
      if (typeof mod.default === 'function') {
        await mod.default();
      }
      wasmInstance = mod as unknown as WasmCryptoModule;
      return wasmInstance;
    })();
  }
  return loadPromise;
}

function getWasmOrThrow(): WasmCryptoModule {
  if (!wasmInstance) {
    throw new Error('WASM crypto module is not initialized.');
  }
  return wasmInstance;
}

export const wasmBridge = {
  async init(): Promise<void> {
    await ensureWasmLoaded();
  },

  async initOrUnlockVault(
    passphrase: string,
    saltB64?: string,
    identityBlobB64?: string,
  ): Promise<InitOrUnlockResult> {
    const mod = await ensureWasmLoaded();
    const raw = mod.init_or_unlock_vault(
      passphrase,
      saltB64 || undefined,
      identityBlobB64 || undefined,
    );
    return parseWasmJson<InitOrUnlockResult>(raw);
  },

  wrapVaultKeyWithPrf(
    prfSecret: Uint8Array,
    prfSalt: Uint8Array,
    credentialIdB64: string,
  ): string {
    return getWasmOrThrow().wrap_vault_key_with_prf(prfSecret, prfSalt, credentialIdB64);
  },

  async unlockVaultWithPrf(
    prfSecret: Uint8Array,
    prfSalt: Uint8Array,
    credentialIdB64: string,
    wrappedVaultKeyB64: string,
    identityBlobB64: string,
  ): Promise<{ identity_pub_hex: string }> {
    const mod = await ensureWasmLoaded();
    const raw = mod.unlock_vault_with_prf(
      prfSecret,
      prfSalt,
      credentialIdB64,
      wrappedVaultKeyB64,
      identityBlobB64,
    );
    return parseWasmJson<{ identity_pub_hex: string }>(raw);
  },

  lockVault(): void {
    if (wasmInstance) {
      wasmInstance.lock_vault();
    }
  },

  isVaultUnlocked(): boolean {
    if (!wasmInstance) return false;
    return wasmInstance.is_vault_unlocked();
  },

  encryptRecord(storeName: string, recordKey: string, plaintextJson: string): string {
    return getWasmOrThrow().vault_encrypt_record(storeName, recordKey, plaintextJson);
  },

  decryptRecord(storeName: string, recordKey: string, ciphertextB64: string): string {
    return getWasmOrThrow().vault_decrypt_record(storeName, recordKey, ciphertextB64);
  },

  createInvite(): CreateInviteResult {
    const raw = getWasmOrThrow().create_invite();
    return parseWasmJson<CreateInviteResult>(raw);
  },

  acceptInvite(inviteToken: string): AcceptInviteResult {
    const raw = getWasmOrThrow().accept_invite(inviteToken);
    const parsed = parseWasmJson<Record<string, unknown>>(raw);
    return {
      ...(parsed as unknown as AcceptInviteResult),
      safety_digits: normalizeSafetyDigits(parsed.safety_digits),
      glyph_seed: normalizeGlyphSeed(parsed.glyph_seed),
    };
  },

  completeInvite(
    rdvMailboxIdHex: string,
    pendingInviteBlobB64: string,
    acceptPayloadB64: string,
  ): CompleteInviteResult {
    const raw = getWasmOrThrow().complete_invite(
      rdvMailboxIdHex,
      pendingInviteBlobB64,
      acceptPayloadB64,
    );
    const parsed = parseWasmJson<Record<string, unknown>>(raw);
    return {
      ...(parsed as unknown as CompleteInviteResult),
      safety_digits: normalizeSafetyDigits(parsed.safety_digits),
      glyph_seed: normalizeGlyphSeed(parsed.glyph_seed),
    };
  },

  encryptMessage(
    sessionId: string,
    sessionBlobB64: string,
    plaintext: string,
  ): EncryptMessageResult {
    const raw = getWasmOrThrow().encrypt_message(sessionId, sessionBlobB64, plaintext);
    return parseWasmJson<EncryptMessageResult>(raw);
  },

  decryptMessage(
    sessionId: string,
    sessionBlobB64: string,
    wirePayloadB64: string,
  ): DecryptMessageResult {
    const raw = getWasmOrThrow().decrypt_message(sessionId, sessionBlobB64, wirePayloadB64);
    return parseWasmJson<DecryptMessageResult>(raw);
  },

  getSessionInfo(sessionId: string, sessionBlobB64: string): SessionInfoResult {
    const raw = getWasmOrThrow().get_session_info(sessionId, sessionBlobB64);
    const parsed = parseWasmJson<Record<string, unknown>>(raw);
    return {
      ...(parsed as unknown as SessionInfoResult),
      safety_digits: normalizeSafetyDigits(parsed.safety_digits),
      glyph_seed: normalizeGlyphSeed(parsed.glyph_seed),
    };
  },
};
